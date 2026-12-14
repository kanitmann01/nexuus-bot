// @vitest-environment node
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  copyWithRetries,
  isLockedFsError,
  isMissingFsError,
  SHADOW_COPY_ATTEMPTS,
  SHADOW_COPY_DELAY_MS,
  sweepShadowTempDir,
  withShadowCopy,
} from './workbook-shadow'

const directories: string[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-shadow-'))
  directories.push(dir)
  return dir
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const coded = (code: string): Error & { code: string } => Object.assign(new Error(code), { code })

describe('workbook shadow copy', () => {
  it('maps EPERM, EACCES and EBUSY to locked and ENOENT to missing', () => {
    expect(isLockedFsError(coded('EPERM'))).toBe(true)
    expect(isLockedFsError(coded('EACCES'))).toBe(true)
    expect(isLockedFsError(coded('EBUSY'))).toBe(true)
    expect(isLockedFsError(coded('ENOENT'))).toBe(false)
    expect(isMissingFsError(coded('ENOENT'))).toBe(true)
    expect(isMissingFsError(coded('EPERM'))).toBe(false)
  })

  it('retries a locked copy with 150ms spacing and then succeeds', async () => {
    const dir = temp()
    const source = join(dir, 'workbook.csv')
    const dest = join(dir, 'copy.csv')
    writeFileSync(source, 'live-bytes')
    const sleeps: number[] = []
    let calls = 0
    await copyWithRetries(source, dest, {
      sleep: async (ms) => {
        sleeps.push(ms)
      },
      copyFn: (from, to) => {
        calls += 1
        if (calls < 3) throw coded('EPERM')
        writeFileSync(to, readFileSync(from, 'utf8'))
      },
    })
    expect(calls).toBe(3)
    expect(sleeps).toEqual([SHADOW_COPY_DELAY_MS, SHADOW_COPY_DELAY_MS])
    expect(readFileSync(dest, 'utf8')).toBe('live-bytes')
  })

  it('gives up after the attempt budget on a permanently locked file', async () => {
    const dir = temp()
    let calls = 0
    await expect(
      copyWithRetries(join(dir, 'live.xlsx'), join(dir, 'copy.xlsx'), {
        sleep: async () => {},
        copyFn: () => {
          calls += 1
          throw coded('EBUSY')
        },
      }),
    ).rejects.toMatchObject({ code: 'EBUSY' })
    expect(calls).toBe(SHADOW_COPY_ATTEMPTS)
  })

  it('does not retry a non-lock copy error', async () => {
    const dir = temp()
    let calls = 0
    await expect(
      copyWithRetries(join(dir, 'live.csv'), join(dir, 'copy.csv'), {
        sleep: async () => {},
        copyFn: () => {
          calls += 1
          throw coded('ENOSPC')
        },
      }),
    ).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(calls).toBe(1)
  })

  it('sweeps only orphan shadow copies and tolerates a missing directory', () => {
    const dir = temp()
    const shadowDir = join(dir, 'shadow')
    mkdirSync(shadowDir, { recursive: true })
    writeFileSync(join(shadowDir, 'workbook-shadow-111'), 'a')
    writeFileSync(join(shadowDir, 'workbook-shadow-222'), 'b')
    writeFileSync(join(shadowDir, 'notes.txt'), 'keep')
    sweepShadowTempDir(shadowDir)
    expect(readdirSync(shadowDir)).toEqual(['notes.txt'])
    expect(() => sweepShadowTempDir(join(dir, 'does-not-exist'))).not.toThrow()
  })

  it('does not retry a missing file', async () => {
    const dir = temp()
    let calls = 0
    await expect(
      copyWithRetries(join(dir, 'absent.csv'), join(dir, 'copy.csv'), {
        sleep: async () => {},
        copyFn: () => {
          calls += 1
          throw coded('ENOENT')
        },
      }),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    expect(calls).toBe(1)
  })

  it('parses through the copy and deletes it afterwards', async () => {
    const dir = temp()
    const source = join(dir, 'workbook.csv')
    writeFileSync(source, 'live-bytes')
    const shadowDir = join(dir, 'shadow')
    let seenPath = ''
    const text = await withShadowCopy(source, shadowDir, async (copyPath) => {
      seenPath = copyPath
      expect(existsSync(copyPath)).toBe(true)
      return readFileSync(copyPath, 'utf8')
    })
    expect(text).toBe('live-bytes')
    expect(existsSync(seenPath)).toBe(false)
    // The live file is untouched.
    expect(readFileSync(source, 'utf8')).toBe('live-bytes')
  })

  it('deletes the shadow copy even when the read throws', async () => {
    const dir = temp()
    const source = join(dir, 'workbook.csv')
    writeFileSync(source, 'live-bytes')
    const shadowDir = join(dir, 'shadow')
    let seenPath = ''
    await expect(
      withShadowCopy(source, shadowDir, async (copyPath) => {
        seenPath = copyPath
        throw new Error('parse failed')
      }),
    ).rejects.toThrow('parse failed')
    expect(existsSync(seenPath)).toBe(false)
  })
})
