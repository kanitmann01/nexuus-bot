// Keeps unpacked (`--dir`) builds unconfigured on every platform.
// electron-builder writes a generated app-update.yml with the real feed for
// installer targets, and on Linux for every target, --dir included, so the
// manual cache-name-only file is restored after packaging.
import { copyFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const SOURCE = 'build/app-update.yml'

/** The app-update.yml of the unpacked build under root, or null when absent. */
export const dirAppUpdatePath = (root, platform = process.platform) => {
  if (!existsSync(root)) return null
  const entries = readdirSync(root)
  if (platform === 'darwin') {
    const bundle = entries.find((name) => name.startsWith('mac'))
    if (!bundle) return null
    const app = readdirSync(join(root, bundle)).find((name) => name.endsWith('.app'))
    if (!app) return null
    return join(root, bundle, app, 'Contents', 'Resources', 'app-update.yml')
  }
  const unpacked = entries.find((name) => name.endsWith('-unpacked'))
  if (!unpacked) return null
  return join(root, unpacked, 'resources', 'app-update.yml')
}

/** Restores the unconfigured app-update.yml; throws when the build output is missing. */
export const resetDirAppUpdate = (root = 'dist', platform = process.platform) => {
  const target = dirAppUpdatePath(root, platform)
  if (!target || !existsSync(target)) {
    throw new Error(
      `No unpacked app-update.yml under ${root} for ${platform}; run electron-builder --dir first`,
    )
  }
  copyFileSync(SOURCE, target)
  return target
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    console.log(`Restored the unconfigured ${resetDirAppUpdate(process.argv[2] ?? 'dist')}`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
