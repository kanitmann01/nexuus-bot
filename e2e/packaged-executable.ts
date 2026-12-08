import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Executables Electron ships next to the app binary that are not the app itself. */
const RUNTIME_HELPERS = new Set(['chrome-sandbox', 'chrome_crashpad_handler', 'elevate.exe'])

const isExecutableFile = (path: string): boolean => {
  const stats = statSync(path)
  if (!stats.isFile()) {
    return false
  }
  // Windows files report no execute bits, so the extension is the only signal there.
  return process.platform === 'win32' ? path.endsWith('.exe') : (stats.mode & 0o111) !== 0
}

const readProductName = (root: string): string => {
  const config = readFileSync(join(root, 'electron-builder.yml'), 'utf8')
  const productName = /^productName:\s*(.+)$/m.exec(config)?.[1]?.trim()
  if (!productName) {
    throw new Error('electron-builder.yml has no productName')
  }
  return productName
}

const firstEntry = (dir: string, matches: (name: string) => boolean): string | undefined =>
  readdirSync(dir).find(matches)

const macExecutablePath = (unpackedDir: string, productName: string): string => {
  const bundleName = firstEntry(unpackedDir, (name) => name.endsWith('.app'))
  if (!bundleName) {
    throw new Error(`No .app bundle in ${unpackedDir}`)
  }
  const macosDir = join(unpackedDir, bundleName, 'Contents', 'MacOS')
  const executable =
    readdirSync(macosDir).find((name) => name === productName) ?? readdirSync(macosDir)[0]
  if (!executable) {
    throw new Error(`No executable in ${macosDir}`)
  }
  return join(macosDir, executable)
}

/**
 * Locate the executable electron-builder wrote for `pnpm dist:dir`:
 * `dist/win-unpacked/Nexuus Bot.exe` on Windows,
 * `dist/linux-unpacked/<name>` on Linux, and
 * `dist/mac-<arch>/Nexuus Bot.app/Contents/MacOS/Nexuus Bot` on macOS.
 */
export const packagedExecutablePath = (root = process.cwd()): string => {
  const distDir = join(root, 'dist')
  const unpackedName = firstEntry(distDir, (name) =>
    process.platform === 'darwin' ? name.startsWith('mac') : name.endsWith('-unpacked'),
  )
  if (!unpackedName) {
    throw new Error(`No unpacked build in ${distDir}. Run "pnpm dist:dir" first.`)
  }

  const unpackedDir = join(distDir, unpackedName)
  const productName = readProductName(root)
  if (process.platform === 'darwin') {
    return macExecutablePath(unpackedDir, productName)
  }

  const executables = readdirSync(unpackedDir).filter(
    (name) => !RUNTIME_HELPERS.has(name) && isExecutableFile(join(unpackedDir, name)),
  )
  const preferredName =
    process.platform === 'win32'
      ? `${productName}.exe`
      : productName.toLowerCase().replaceAll(' ', '-')
  const executable = executables.find((name) => name === preferredName) ?? executables[0]
  if (!executable) {
    throw new Error(`No app executable in ${unpackedDir}`)
  }
  return join(unpackedDir, executable)
}

/** A throwaway Chromium profile so the smoke never reads or writes real app data. */
export const makeUserDataDir = (): string => mkdtempSync(join(tmpdir(), 'nexuus-smoke-'))

export const removeUserDataDir = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true })
}
