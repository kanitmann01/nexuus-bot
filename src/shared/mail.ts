/**
 * Mail surface constants shared by the main process and the renderer.
 *
 * The app never talks to Outlook. A Power Automate flow that the user owns
 * writes exported messages into a folder, and the app only reads that folder.
 * Every setup link below is an exact page so the surface can feel like the
 * agent is setting itself up instead of pointing at a manual.
 */

/** Where the Connect action sends the user: Power Automate's own sign-in. */
export const POWER_AUTOMATE_SIGN_IN_URL = 'https://make.powerautomate.com/'

/** Where the flow setup action sends the user: the package import page. */
export const POWER_AUTOMATE_IMPORT_URL = 'https://make.powerautomate.com/import'

/**
 * A published template URL, when one exists. Empty means this build ships the
 * bundled flow package instead; the constant is kept so publishing a template
 * later is a one-line change.
 */
export const POWER_AUTOMATE_TEMPLATE_URL = ''

/** Hosts the mail setup links may open. Nothing else is ever handed to the shell. */
export const POWER_AUTOMATE_HOSTS = [
  'make.powerautomate.com',
  'powerautomate.microsoft.com',
] as const

/** The inbox id prefix the mail watch owns, shared so both sides agree. */
export const MAIL_THREAD_ITEM_PREFIX = 'mail-thread:'

/** Whether an inbox line came from the mail watch (and has a handled action). */
export const isMailThreadItemId = (itemId: string): boolean =>
  itemId.startsWith(MAIL_THREAD_ITEM_PREFIX)

/** The mail states a user can see, one plain-language story each. */
export const MAIL_STATES = ['unconfigured', 'watching', 'error'] as const

export type MailState = (typeof MAIL_STATES)[number]

/** One mail check's outcome, as persisted beside the database. */
export interface MailStatus {
  readonly state: MailState
  readonly folder: string | null
  readonly checkedAt: number | null
  /** Messages read from the folder in the last pass. */
  readonly messages: number
  /** Files that existed but could not be parsed. */
  readonly unparsed: number
  /** Inbox lines created or refreshed by the last pass. */
  readonly filed: number
  readonly lastError: string
}

/** What the Mail card and the Inbox need to render the surface. */
export interface MailStateView {
  readonly status: MailStatus
  readonly templateUrl: string
  readonly importUrl: string
  readonly signInUrl: string
}

export const emptyMailStatus = (): MailStatus => ({
  state: 'unconfigured',
  folder: null,
  checkedAt: null,
  messages: 0,
  unparsed: 0,
  filed: 0,
  lastError: '',
})
