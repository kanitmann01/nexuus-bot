// @vitest-environment node
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { xlsxOf } from './__fixtures__/xlsx-builder'
import { checkWorkbookFolder } from './workbook-check'
import { MAX_WORKBOOK_BYTES } from './workbook-files'

const HEADER = ['id', 'text', 'amount_cents', 'updated_at']
const TS = '2026-03-01T09:00:00Z'
const CSV = `${HEADER.join(',')}\n1,hello,100,${TS}\n`

const directories: string[] = []
const freshDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-workbook-check-'))
  directories.push(directory)
  return directory
}
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('checkWorkbookFolder', () => {
  it('reports missing when the folder has no workbook, or does not exist', async () => {
    const directory = freshDirectory()

    expect(await checkWorkbookFolder(directory)).toEqual({ status: 'missing' })
    expect(await checkWorkbookFolder(join(directory, 'not-there'))).toEqual({ status: 'missing' })
  })

  it('reports found for a readable CSV workbook', async () => {
    const directory = freshDirectory()
    writeFileSync(join(directory, 'workbook.csv'), CSV)

    expect(await checkWorkbookFolder(directory)).toEqual({ status: 'found' })
  })

  it('only reads: the workbook is unchanged and no snapshot file is written', async () => {
    const directory = freshDirectory()
    const path = join(directory, 'workbook.csv')
    writeFileSync(path, CSV)

    expect(await checkWorkbookFolder(directory)).toEqual({ status: 'found' })

    expect(readFileSync(path, 'utf8')).toBe(CSV)
    expect(readdirSync(directory)).toEqual(['workbook.csv'])
  })

  it('reports found for a readable XLSX workbook', async () => {
    const directory = freshDirectory()
    writeFileSync(
      join(directory, 'workbook.xlsx'),
      xlsxOf([{ name: 'Sheet1', rows: [HEADER, ['a', 'one', '100', TS]] }]),
    )

    expect(await checkWorkbookFolder(directory)).toEqual({ status: 'found' })
  })

  it('reports oversized without reading the file', async () => {
    const directory = freshDirectory()
    const path = join(directory, 'workbook.csv')
    writeFileSync(path, '')
    truncateSync(path, MAX_WORKBOOK_BYTES + 1)

    expect(await checkWorkbookFolder(directory)).toEqual({
      status: 'invalid',
      reason: 'oversized',
    })
  })

  it('reports a workbook the reader refuses as malformed', async () => {
    const directory = freshDirectory()
    writeFileSync(join(directory, 'workbook.csv'), 'wrong,header\n1,2\n')

    expect(await checkWorkbookFolder(directory)).toEqual({
      status: 'invalid',
      reason: 'malformed',
    })
  })

  it('reports a malformed XLSX as invalid rather than throwing', async () => {
    const directory = freshDirectory()
    writeFileSync(join(directory, 'workbook.xlsx'), 'not a zip')

    expect(await checkWorkbookFolder(directory)).toEqual({
      status: 'invalid',
      reason: 'malformed',
    })
  })
})
