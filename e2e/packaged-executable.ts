import { readdirSync, readFileSync, statSync } from 'node:fs'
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

/**
 * Locate the executable electron-builder wrote for `pnpm dist:dir`, e.g.
 * `dist/win-unpacked/Nexuus Bot.exe` on Windows or `dist/linux-unpacked/<name>`.
 */
export const packagedExecutablePath = (root = process.cwd()): string => {
  const distDir = join(root, 'dist')
  const unpackedName = readdirSync(distDir).find((name) => name.endsWith('-unpacked'))
  if (!unpackedName) {
    throw new Error(`No unpacked build in ${distDir}. Run "pnpm dist:dir" first.`)
  }

  const unpackedDir = join(distDir, unpackedName)
  const executables = readdirSync(unpackedDir).filter(
    (name) => !RUNTIME_HELPERS.has(name) && isExecutableFile(join(unpackedDir, name)),
  )

  const productName = readProductName(root)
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
