import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface UpdateFeedSources {
  /** Usually `process.env`; only `NEXUUS_UPDATE_FEED_URL` is read. */
  env: Record<string, string | undefined>
  isPackaged: boolean
  /** `process.resourcesPath`; holds the app-update.yml electron-builder wrote. */
  resourcesPath: string
  /** Reads app-update.yml; injectable so tests need no Electron or file system. */
  readFile?: (path: string) => string
}

/**
 * The top-level `url:` value of an app-update.yml, or undefined. The file is
 * machine-generated (two to four keys) so this stays deliberately lenient: an
 * unparsable or url-less file is "not configured", never an error.
 */
export const parseAppUpdateUrl = (source: string): string | undefined => {
  for (const line of source.split(/\r?\n/)) {
    const match = /^url:\s*(.+?)\s*$/.exec(line)
    if (!match?.[1]) continue
    const value = match[1].replace(/^(['"])(.*)\1$/, '$2').trim()
    if (value) return value
  }
  return undefined
}

/**
 * Precedence for the update feed: the environment override wins in any build
 * (tests and the real-install check rely on it), a packaged build otherwise
 * uses the URL baked into its own app-update.yml, and everything else is
 * unconfigured. electron-builder writes that file for installer targets
 * everywhere and for every Linux target, so a Linux `--dir` build is
 * configured while a Windows or macOS one is not. Validation (HTTPS, no
 * credentials) stays in the updater.
 */
export const resolveUpdateFeedUrl = (sources: UpdateFeedSources): string | undefined => {
  const override = sources.env.NEXUUS_UPDATE_FEED_URL?.trim()
  if (override) return override
  if (!sources.isPackaged) return undefined
  const readFile = sources.readFile ?? ((path: string) => readFileSync(path, 'utf8'))
  try {
    return parseAppUpdateUrl(readFile(join(sources.resourcesPath, 'app-update.yml')))
  } catch {
    return undefined
  }
}
