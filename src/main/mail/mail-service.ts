import type { MailStateView, MailStatus } from '../../shared/mail'
import {
  POWER_AUTOMATE_HOSTS,
  POWER_AUTOMATE_IMPORT_URL,
  POWER_AUTOMATE_SIGN_IN_URL,
  POWER_AUTOMATE_TEMPLATE_URL,
} from '../../shared/mail'
import { getSetting, MAIL_DISCONNECTED_SETTING_KEY } from '../database/settings-repository'
import type { MailThreadRef } from './mail-card-handlers'
import { MailWatch, type MailWatchOptions } from './mail-watch'

/** How often a running app re-reads the folder. The flow writes every few minutes. */
export const MAIL_POLL_INTERVAL_MS = 15 * 60 * 1000

/** The setup page, in the order Connect opens them. A template wins once published. */
export const mailSetupUrls = (): readonly string[] => [
  ...new Set([
    POWER_AUTOMATE_SIGN_IN_URL,
    POWER_AUTOMATE_TEMPLATE_URL || POWER_AUTOMATE_IMPORT_URL,
  ]),
]

/** Only an allow-listed https page may ever reach the shell. */
export const isAllowedMailSetupUrl = (raw: string): boolean => {
  try {
    const url = new URL(raw)
    return (
      url.protocol === 'https:' &&
      POWER_AUTOMATE_HOSTS.some(
        (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
      )
    )
  } catch {
    return false
  }
}

/** What Connect did: the browser pages opened, and where the package landed. */
export interface MailConnectOutcome {
  readonly opened: boolean
  readonly packagePath: string | null
}

export interface MailServiceOptions extends MailWatchOptions {
  /** Opens one allow-listed page in the user's browser. */
  readonly openExternal: (url: string) => Promise<void>
  /** Writes the bundled flow package and reveals it; null when it cannot. */
  readonly prepareFlowPackage?: (() => Promise<string | null>) | undefined
  /** Starts the periodic re-read; off in tests and in short-lived processes. */
  readonly pollEvery?: boolean
}

export interface MailService {
  getState(): MailStateView
  setFolder(path: string | null): Promise<MailStateView>
  poll(): Promise<MailStateView>
  markHandled(itemId: string): boolean
  /** Marks a thread handled by name (the follow-up card effect); idempotent. */
  markThreadHandled(thread: string): boolean
  /** Marks the thread a follow-up card names, by thread key and/or its hash. */
  markThreadHandledRef(ref: MailThreadRef): boolean
  connect(): Promise<MailConnectOutcome>
  downloadFlow(): Promise<{ saved: boolean; path: string | null }>
  start(): void
  stop(): void
}

/**
 * The mail surface's main-process half: the folder watch, the Connect setup and
 * the periodic re-read. The renderer receives the user-chosen folder path in
 * the status view by design; beyond that it asks for a named operation and
 * gets a typed result.
 */
export const createMailService = (options: MailServiceOptions): MailService => {
  const watch = new MailWatch(options)
  let timer: ReturnType<typeof setInterval> | null = null

  const view = (status: MailStatus): MailStateView => {
    const gate = watch.followUpState()
    return {
      status,
      templateUrl: POWER_AUTOMATE_TEMPLATE_URL,
      importUrl: POWER_AUTOMATE_IMPORT_URL,
      signInUrl: POWER_AUTOMATE_SIGN_IN_URL,
      selfAddress: gate.selfAddress,
      observedOutbound: gate.observedOutbound,
      ...(getSetting(options.database, MAIL_DISCONNECTED_SETTING_KEY) === '1'
        ? { disconnected: true as const }
        : {}),
    }
  }

  const poll = async (): Promise<MailStateView> => view(await watch.poll())

  return {
    getState: () => view(watch.status()),
    setFolder: async (path) => view(await watch.setFolder(path)),
    poll,
    markHandled: (itemId) => watch.markHandled(itemId),
    markThreadHandled: (thread) => watch.markThreadHandled(thread),
    markThreadHandledRef: (ref) => watch.markThreadHandledRef(ref),
    downloadFlow: async () => {
      const path = options.prepareFlowPackage ? await options.prepareFlowPackage() : null
      return { saved: path !== null, path }
    },
    connect: async () => {
      const packagePath = options.prepareFlowPackage ? await options.prepareFlowPackage() : null
      for (const url of mailSetupUrls()) {
        if (!isAllowedMailSetupUrl(url)) return { opened: false, packagePath }
        await options.openExternal(url)
      }
      return { opened: true, packagePath }
    },
    start: () => {
      if (timer !== null || options.pollEvery === false) return
      void poll()
      timer = setInterval(() => {
        void poll()
      }, MAIL_POLL_INTERVAL_MS)
    },
    stop: () => {
      if (timer !== null) clearInterval(timer)
      timer = null
    },
  }
}
