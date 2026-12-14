import { crc32, deflateRawSync } from 'node:zlib'

/*
 * Test-only builders for real .xlsx bytes: a minimal zip writer plus the
 * workbook parts the reader looks for. No binary fixture is committed.
 */

interface ZipFile {
  readonly name: string
  readonly content: string | Buffer
  /** Store instead of deflate, to exercise both zip methods. */
  readonly stored?: boolean | undefined
}

/** A zip archive (deflate by default) of the given files. */
export const zipOf = (files: ZipFile[]): Buffer => {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8')
    const raw = Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content, 'utf8')
    const method = file.stored ? 0 : 8
    const data = method === 8 ? deflateRawSync(raw) : raw
    const checksum = crc32(raw)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)

    localParts.push(local, name, data)
    centralParts.push(central, name)
    offset += local.length + name.length + data.length
  }
  const directory = Buffer.concat(centralParts)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...localParts, directory, end])
}

export type CellValue =
  | string
  | number
  | boolean
  | null
  | { readonly numeric: string; readonly style?: number | undefined }

export interface SheetSpec {
  readonly name: string
  /** Archive part name under xl/; defaults to worksheets/sheetN.xml in declared order. */
  readonly part?: string
  readonly rows: CellValue[][]
}

export interface XlsxOptions {
  /** Inline strings instead of the shared string table. */
  readonly inlineStrings?: boolean
  /** Leave out xl/sharedStrings.xml entirely (only meaningful with inlineStrings). */
  readonly noSharedStrings?: boolean
  /** Store zip entries instead of deflating them. */
  readonly stored?: boolean | undefined
  /** Raw xl/styles.xml content, for number-format (percent/date) fixtures. */
  readonly stylesXml?: string | undefined
}

const escapeXml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')

const columnName = (index: number): string => {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  }
  return name
}

/** Real .xlsx bytes for the given sheets, with shared or inline strings. */
export const xlsxOf = (sheets: SheetSpec[], options: XlsxOptions = {}): Buffer => {
  const shared: string[] = []
  const sharedIndex = (text: string): number => {
    const at = shared.indexOf(text)
    if (at >= 0) return at
    shared.push(text)
    return shared.length - 1
  }

  const cellXml = (value: CellValue, reference: string): string => {
    if (value === null) return ''
    const at = ` r="${reference}"`
    if (typeof value === 'number') return `<c${at}><v>${value}</v></c>`
    if (typeof value === 'boolean') return `<c${at} t="b"><v>${value ? '1' : '0'}</v></c>`
    if (typeof value === 'object')
      return `<c${at}${value.style === undefined ? '' : ` s="${value.style}"`}><v>${value.numeric}</v></c>`
    if (options.inlineStrings)
      return `<c${at} t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`
    return `<c${at} t="s"><v>${sharedIndex(value)}</v></c>`
  }

  const files: ZipFile[] = []
  const sheetEntries: string[] = []
  const relEntries: string[] = []
  sheets.forEach((sheet, index) => {
    const part = sheet.part ?? `worksheets/sheet${index + 1}.xml`
    const rows = sheet.rows
      .map((row, rowIndex) => {
        const cells = row
          .map((value, column) => cellXml(value, `${columnName(column)}${rowIndex + 1}`))
          .join('')
        return `<row r="${rowIndex + 1}">${cells}</row>`
      })
      .join('')
    files.push({
      name: `xl/${part}`,
      content: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`,
      stored: options.stored,
    })
    sheetEntries.push(
      `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
    )
    relEntries.push(
      `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${part}"/>`,
    )
  })

  files.push({
    name: 'xl/workbook.xml',
    content: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetEntries.join('')}</sheets></workbook>`,
    stored: options.stored,
  })
  files.push({
    name: 'xl/_rels/workbook.xml.rels',
    content: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relEntries.join('')}</Relationships>`,
    stored: options.stored,
  })
  if (options.stylesXml !== undefined) {
    files.push({ name: 'xl/styles.xml', content: options.stylesXml, stored: options.stored })
  }
  if (!options.noSharedStrings) {
    files.push({
      name: 'xl/sharedStrings.xml',
      content: `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${shared.map((text) => `<si><t>${escapeXml(text)}</t></si>`).join('')}</sst>`,
      stored: options.stored,
    })
  }
  return zipOf(files)
}
