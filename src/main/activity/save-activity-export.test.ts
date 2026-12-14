// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSaveActivityExport } from './save-activity-export'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const tempPath = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-save-activity-'))
  directories.push(directory)
  return join(directory, 'activity-trail.csv')
}

// pins: a chosen path receives exactly the CSV main built
it('writes the CSV to the chosen path', async () => {
  const path = tempPath()
  const save = createSaveActivityExport({
    showSaveDialog: async () => ({ canceled: false, filePath: path }),
    writeFile: (target, contents) => writeFileSync(target, contents, 'utf8'),
    defaultPath: path,
  })
  await expect(save('a,b\r\n')).resolves.toEqual({ saved: true, path })
  expect(readFileSync(path, 'utf8')).toBe('a,b\r\n')
})

// pins: a cancelled dialog writes nothing and reports no save
it('reports a cancelled dialog without writing', async () => {
  let written = false
  const save = createSaveActivityExport({
    showSaveDialog: async () => ({ canceled: true }),
    writeFile: () => {
      written = true
    },
    defaultPath: tempPath(),
  })
  await expect(save('a,b\r\n')).resolves.toEqual({ saved: false })
  expect(written).toBe(false)
})

// pins: a write failure propagates so the handler can answer a typed error
it('propagates a write failure', async () => {
  const save = createSaveActivityExport({
    showSaveDialog: async () => ({ canceled: false, filePath: tempPath() }),
    writeFile: () => {
      throw new Error('disk full')
    },
    defaultPath: tempPath(),
  })
  await expect(save('a,b\r\n')).rejects.toThrow('disk full')
})

describe('saveActivityExport seam', () => {
  it('is the seam the handler uses (shape check)', () => {
    expect(typeof createSaveActivityExport).toBe('function')
  })
})
