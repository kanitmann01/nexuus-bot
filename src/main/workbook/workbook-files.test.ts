// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { workbookPath } from './workbook-files'

const directories: string[] = []
const freshDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-workbook-path-'))
  directories.push(directory)
  return directory
}
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('workbookPath', () => {
  it('names the CSV when the folder is empty', () => {
    const directory = freshDirectory()

    expect(workbookPath(directory)).toBe(join(directory, 'workbook.csv'))
  })

  it('names the xlsx when it is the only workbook', () => {
    const directory = freshDirectory()
    writeFileSync(join(directory, 'workbook.xlsx'), 'x')

    expect(workbookPath(directory)).toBe(join(directory, 'workbook.xlsx'))
  })

  it('keeps CSV precedence when both files exist', () => {
    const directory = freshDirectory()
    writeFileSync(join(directory, 'workbook.csv'), 'x')
    writeFileSync(join(directory, 'workbook.xlsx'), 'x')

    expect(workbookPath(directory)).toBe(join(directory, 'workbook.csv'))
  })

  it('does not treat a directory named workbook.csv as a workbook', () => {
    const directory = freshDirectory()
    mkdirSync(join(directory, 'workbook.csv'))
    writeFileSync(join(directory, 'workbook.xlsx'), 'x')

    expect(workbookPath(directory)).toBe(join(directory, 'workbook.xlsx'))
  })
})
