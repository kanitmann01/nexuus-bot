import {
  type ElectronApplication,
  _electron as electron,
  type Locator,
  type Page,
} from '@playwright/test'
import type { DeskApi } from '../src/shared/desk-api'
import { packagedExecutablePath } from './packaged-executable'

export type RendererGlobal = typeof globalThis & { readonly desk?: DeskApi }

export const CSV_HEADER = 'id,text,amount_cents,updated_at'

/** v1: three rows. */
export const WORKBOOK_V1 = [
  CSV_HEADER,
  'inv-a,Keep row,1000,2026-03-01T00:00:00Z',
  'inv-b,Edit row,100,2026-03-01T00:00:00Z',
  'inv-c,Gone row,-4550,2026-03-01T00:00:00Z',
  '',
].join('\n')

/** v2: inv-b changed (+1.50), inv-c removed, inv-d added. */
export const WORKBOOK_V2 = [
  CSV_HEADER,
  'inv-a,Keep row,1000,2026-03-01T00:00:00Z',
  'inv-b,Edit row,250,2026-03-02T00:00:00Z',
  'inv-d,New row,1250,2026-03-02T00:00:00Z',
  '',
].join('\n')

/**
 * Launches the packaged app against one profile, so a relaunch reuses its data.
 * `NEXUUS_DATA_DIR` is blanked so a developer's override can never redirect the
 * database or workbook out of the disposable profile.
 */
export const launch = (
  userDataDir: string,
  env: Record<string, string> = {},
): Promise<ElectronApplication> =>
  electron.launch({
    executablePath: packagedExecutablePath(),
    args: [`--user-data-dir=${userDataDir}`],
    env: { ...(process.env as Record<string, string>), NEXUUS_DATA_DIR: '', ...env },
  })

export const briefRoot = (window: Page) => window.locator('[data-brief-state]')

export const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The unread count line, matched exactly so `2 unread` cannot be satisfied by `12 unread`. */
export const unreadLine = (root: Locator, count: number): Locator =>
  root.getByText(new RegExp(`^${count} unread$`))
