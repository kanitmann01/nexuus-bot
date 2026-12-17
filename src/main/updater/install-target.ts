import { closeSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'

interface InstallTargetInput {
  readonly isPackaged: boolean
  readonly platform: NodeJS.Platform
  readonly resourcesPath: string
  readonly execPath: string
  readonly env: NodeJS.ProcessEnv
}

/** An application packaging capability, not proof of the publisher's signature. */
export const isInstallTargetSupported = (input: InstallTargetInput): boolean => {
  if (!input.isPackaged || !isAbsolute(input.resourcesPath) || !isAbsolute(input.execPath))
    return false
  const marker = (name: string, expected: string): boolean => {
    try {
      const path = join(input.resourcesPath, name)
      const info = lstatSync(path)
      return info.isFile() && info.size <= 32 && readFileSync(path, 'utf8').trim() === expected
    } catch {
      return false
    }
  }
  if (input.platform === 'win32')
    return !input.env.PORTABLE_EXECUTABLE_FILE && marker('nexuus-updater-target', 'nexuus-nsis-v1')
  if (input.platform !== 'linux') return false

  // electron-builder writes this only while making the native .deb package;
  // electron-updater uses the same marker to choose DebUpdater.
  if (marker('package-type', 'deb')) return true

  // An unpacked build can inherit APPIMAGE. Require both its runtime mount and
  // a regular AppImage v2 payload, rather than treating the env as authority.
  const image = input.env.APPIMAGE
  const appDir = input.env.APPDIR
  if (!image || !appDir || input.env.SNAP || !isAbsolute(image) || !isAbsolute(appDir)) return false
  try {
    const root = realpathSync(appDir)
    const inside = (path: string): boolean => {
      const child = relative(root, realpathSync(path))
      return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
    }
    if (!inside(input.execPath) || !inside(input.resourcesPath) || !lstatSync(image).isFile())
      return false
    const file = openSync(image, 'r')
    try {
      const magic = Buffer.alloc(11)
      return (
        readSync(file, magic, 0, magic.length, 0) === magic.length &&
        magic.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) &&
        magic.subarray(8).equals(Buffer.from([0x41, 0x49, 2]))
      )
    } finally {
      closeSync(file)
    }
  } catch {
    return false
  }
}
