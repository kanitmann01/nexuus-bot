import { inflateRawSync } from 'node:zlib'
import type { WorkbookRow } from '../../shared/workbook'
import { parseWorkbookRow, WorkbookParseError } from './workbook-row'

/*
 * A small .xlsx reader, ported from v0.1.2's standard-library excel reader.
 * It reads the first declared worksheet, cell values only, and keeps numeric
 * cell text exactly as the workbook stores it: money never becomes a float.
 */

const END_OF_CENTRAL_DIRECTORY = 0x06054b50
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50
const LOCAL_FILE_HEADER = 0x04034b50
const STORED = 0
const DEFLATED = 8

interface ZipEntry {
  readonly method: number
  readonly compressedSize: number
  readonly localOffset: number
}

const malformed = (record?: number): WorkbookParseError =>
  new WorkbookParseError('malformed_xlsx', record)

/** Reads a zip's central directory; only what an xlsx needs (no zip64, no encryption). */
const zipEntries = (buffer: Buffer): Map<string, ZipEntry> => {
  try {
    let end = -1
    const lowest = Math.max(0, buffer.length - 0xffff - 22)
    for (let at = buffer.length - 22; at >= lowest; at--) {
      if (buffer.readUInt32LE(at) === END_OF_CENTRAL_DIRECTORY) {
        end = at
        break
      }
    }
    if (end < 0) throw malformed()
    const count = buffer.readUInt16LE(end + 10)
    const offset = buffer.readUInt32LE(end + 16)
    const entries = new Map<string, ZipEntry>()
    let at = offset
    for (let index = 0; index < count; index++) {
      if (buffer.readUInt32LE(at) !== CENTRAL_DIRECTORY_ENTRY) throw malformed()
      const method = buffer.readUInt16LE(at + 10)
      const compressedSize = buffer.readUInt32LE(at + 20)
      const nameLength = buffer.readUInt16LE(at + 28)
      const extraLength = buffer.readUInt16LE(at + 30)
      const commentLength = buffer.readUInt16LE(at + 32)
      const localOffset = buffer.readUInt32LE(at + 42)
      const name = buffer.toString('utf8', at + 46, at + 46 + nameLength)
      entries.set(name, { method, compressedSize, localOffset })
      at += 46 + nameLength + extraLength + commentLength
    }
    return entries
  } catch (error) {
    if (error instanceof WorkbookParseError) throw error
    throw malformed()
  }
}

const entryData = (buffer: Buffer, entry: ZipEntry): Buffer => {
  try {
    const at = entry.localOffset
    if (buffer.readUInt32LE(at) !== LOCAL_FILE_HEADER) throw malformed()
    const nameLength = buffer.readUInt16LE(at + 26)
    const extraLength = buffer.readUInt16LE(at + 28)
    const start = at + 30 + nameLength + extraLength
    const data = buffer.subarray(start, start + entry.compressedSize)
    if (entry.method === STORED) return data
    if (entry.method === DEFLATED) return inflateRawSync(data)
    throw malformed()
  } catch (error) {
    if (error instanceof WorkbookParseError) throw error
    throw malformed()
  }
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

/** Decodes the five XML entities and numeric character references. */
const decodeXml = (text: string): string =>
  text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    return ENTITIES[body] ?? whole
  })

/** One attribute from an element's opening tag; names are matched exactly. */
const attribute = (tag: string, name: string): string | undefined => {
  const match = tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))
  return match?.[1]
}

/** The concatenated `<t>` runs of a shared-string item or an inline string. */
const textRuns = (xml: string): string =>
  [...xml.matchAll(/<(?:[\w]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w]+:)?t>/g)]
    .map((match) => decodeXml(match[1] ?? ''))
    .join('')

const sharedStrings = (xml: string): string[] =>
  [...xml.matchAll(/<(?:[\w]+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w]+:)?si>/g)].map((match) =>
    textRuns(match[1] ?? ''),
  )

/** 'A' -> 0, 'B' -> 1, 'AA' -> 26; 0 when the reference has no letters. */
const columnIndex = (reference: string): number => {
  const letters = reference.match(/^[A-Za-z]+/)?.[0] ?? ''
  let index = 0
  for (const letter of letters.toUpperCase()) index = index * 26 + (letter.charCodeAt(0) - 64)
  return index - 1
}

interface Cell {
  readonly column: number
  readonly value: string
}

/** One worksheet row's cells, keyed by column reference, as string values. */
const rowCells = (xml: string, shared: string[]): Cell[] => {
  const cells: Cell[] = []
  for (const match of xml.matchAll(/<(?:[\w]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w]+:)?c>)/g)) {
    const tag = match[1] ?? ''
    const inner = match[2] ?? ''
    const column = columnIndex(attribute(tag, 'r') ?? '')
    const kind = attribute(tag, 't')
    const valueText = inner.match(/<(?:[\w]+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w]+:)?v>/)?.[1]
    let value = ''
    if (kind === 'inlineStr') {
      value = textRuns(inner)
    } else if (valueText !== undefined) {
      if (kind === 's') {
        const index = Number.parseInt(valueText, 10)
        if (!Number.isInteger(index) || index < 0 || index >= shared.length) throw malformed()
        value = shared[index] ?? ''
      } else if (kind === 'b') {
        value = valueText.trim() === '1' ? 'TRUE' : 'FALSE'
      } else {
        value = decodeXml(valueText)
      }
    }
    cells.push({ column: Math.max(0, column), value })
  }
  return cells
}

interface SheetRows {
  /** The first non-blank row is the header; every later non-blank row follows in file order. */
  readonly rows: string[][]
}

const sheetRows = (xml: string, shared: string[]): SheetRows => {
  const rows: string[][] = []
  for (const match of xml.matchAll(
    /<(?:[\w]+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w]+:)?row>)/g,
  )) {
    const cells = rowCells(match[2] ?? '', shared)
    const width = cells.reduce((max, cell) => Math.max(max, cell.column + 1), 0)
    const row = Array<string>(width).fill('')
    for (const cell of cells) row[cell.column] = cell.value
    while (row.length > 0 && (row.at(-1) ?? '').trim() === '') row.pop()
    if (row.some((value) => value.trim() !== '')) rows.push(row)
  }
  return { rows }
}

/** The worksheet part to read: first declared tab, else first worksheet in archive order. */
const firstSheetPart = (entries: Map<string, ZipEntry>, part: (name: string) => string): string => {
  const worksheets = [...entries.keys()]
    .filter((name) => name.startsWith('xl/worksheets/') && name.endsWith('.xml'))
    .sort()
  if (worksheets.length === 0) throw malformed()
  const workbook = entries.has('xl/workbook.xml') ? part('xl/workbook.xml') : undefined
  const relationships = entries.has('xl/_rels/workbook.xml.rels')
    ? part('xl/_rels/workbook.xml.rels')
    : undefined
  if (workbook !== undefined && relationships !== undefined) {
    const targets = new Map<string, string>()
    for (const match of relationships.matchAll(/<(?:[\w]+:)?Relationship\b([^>]*)>/g)) {
      const tag = match[1] ?? ''
      const id = attribute(tag, 'Id')
      const target = attribute(tag, 'Target')
      if (id && target) targets.set(id, target)
    }
    for (const match of workbook.matchAll(/<(?:[\w]+:)?sheet\b([^>]*)>/g)) {
      const tag = match[1] ?? ''
      const id = tag.match(/\b(?:[\w]+:)?id="([^"]+)"/)?.[1]
      const target = id ? targets.get(id) : undefined
      if (!target) continue
      const name = target.startsWith('/') ? target.slice(1) : `xl/${target}`
      if (entries.has(name)) return name
    }
  }
  const first = worksheets[0]
  if (!first) throw malformed()
  return first
}

const REQUIRED = ['id', 'text', 'amount_cents', 'updated_at'] as const

/** Maps a sheet's header row to the four required columns, ignoring case and other columns. */
const headerColumns = (header: string[], record: number): Record<string, number> => {
  const normalized = header.map((cell) => cell.trim().toLowerCase())
  const columns: Record<string, number> = {}
  for (const name of REQUIRED) {
    const at = normalized.indexOf(name)
    if (at < 0) throw new WorkbookParseError('bad_header', record)
    columns[name] = at
  }
  return columns
}

/**
 * Reads the first worksheet of an .xlsx workbook as a table of string cells.
 * The first declared tab wins; blank rows are dropped and trailing empty
 * cells are trimmed. Numeric cells keep the exact text the workbook stores.
 */
export const readXlsxRows = (data: Buffer): string[][] => {
  try {
    const entries = zipEntries(data)
    const part = (name: string): string => {
      const entry = entries.get(name)
      if (!entry) throw malformed()
      return entryData(data, entry).toString('utf8')
    }
    const shared = entries.has('xl/sharedStrings.xml')
      ? sharedStrings(part('xl/sharedStrings.xml'))
      : []
    return sheetRows(part(firstSheetPart(entries, part)), shared).rows
  } catch (error) {
    if (error instanceof WorkbookParseError) throw error
    throw malformed()
  }
}

/**
 * Maps the first worksheet onto the workbook contract. Extra columns are
 * ignored and the four required columns may be in any order.
 */
export const parseWorkbookXlsx = (data: Buffer): WorkbookRow[] => {
  const rows = readXlsxRows(data)
  const header = rows[0]
  if (!header) throw new WorkbookParseError('bad_header')
  const columns = headerColumns(header, 1)
  const ids = new Set<string>()
  return rows.slice(1).map((row, index) => {
    const record = REQUIRED.map((name) => row[columns[name] ?? -1] ?? '')
    return parseWorkbookRow(record, ids, index + 2, 'malformed_xlsx')
  })
}
