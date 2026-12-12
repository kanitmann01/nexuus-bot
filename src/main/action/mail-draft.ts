import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { extractAddress } from '../../shared/action'
import { isMailThreadItemId } from '../../shared/mail'
import type { DatabaseHandle } from '../database/database'
import { findInboxItem } from '../database/inbox-repository'
import { getMailFolder } from '../database/settings-repository'
import {
  latestByThread,
  MailFolderError,
  type MailMessage,
  readMailFolderReported,
  withThreads,
} from '../mail/mail-core'

/**
 * Draft and hand off: the one module that writes a proposed mail action's
 * draft and builds the compose link. The app never sends mail. It saves one
 * `.eml` under the injected drafts directory (never the watched mail folder)
 * and asks the user's own mail client to compose it. Everything here is a
 * plain function with injected seams: no Electron import.
 */

/** The `mailto:` cap in encoded characters (the URL is pure ASCII, so chars equal bytes). */
export const MAILTO_MAX_CHARS = 2000
/** The drafts folder's name under the data folder. */
export const DRAFTS_DIRECTORY_NAME = 'drafts'
/** How long the compose hand-off may take before the outcome is `saved`. */
export const OPEN_EXTERNAL_TIMEOUT_MS = 10_000

export interface MailDraftInput {
  to: string
  subject: string
  body: string
  inReplyTo?: string | undefined
}

export interface DraftOutcome {
  readonly path: string
  readonly name: string
  readonly handedOff: boolean
}

/** What a reply is addressed to: the newest message of the thread. */
export interface ReplyTarget {
  readonly to: string
  readonly subject: string
  readonly inReplyTo: string | null
}

export type DraftExecutionOutcome = 'executed' | 'saved' | 'unavailable'

export interface DraftExecutionOptions {
  readonly draftsDirectory: string
  readonly input: MailDraftInput
  readonly openExternal: (url: string) => Promise<void>
  /** Whether this proposal already has a receipt; checked before anything is written. */
  readonly receiptExists: () => boolean
  /** Inserts the receipt; false when it already existed. */
  readonly recordReceipt: (itemId: string) => boolean
  /** Registers the saved path for Show draft, kept even when the receipt fails. */
  readonly registerPath: (path: string) => void
  readonly now: Date
  readonly random?: (() => string) | undefined
  readonly openTimeoutMs?: number | undefined
}

const CRLF = '\r\n'
const SLUG_MAX = 32
/** RFC 5322's hard line limit in octets, excluding the CRLF. */
const HARD_LINE_MAX = 998
/** Base64 text per encoded word: 45 bytes is 60 chars, and the word stays under 75. */
const WORD_BYTES = 45

/** A file-name-safe slug of the subject: ASCII letters, digits and single dashes. */
const asciiSlug = (value: string): string => {
  const slug = value
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/g, '')
  return slug || 'draft'
}

const stamp = (now: Date): string => now.toISOString().replace(/[:.]/g, '-')

const suffix = (random: () => string): string =>
  random()
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 4)
    .padEnd(4, '0')

/**
 * One draft's file name: a millisecond stamp first so the folder sorts by
 * time, a 4 character random suffix so two saves in the same millisecond do
 * not collide, then the subject slug. Every character is `[A-Za-z0-9._-]`.
 */
export const draftFileName = (stem: string, now: Date, random: () => string): string =>
  `${stamp(now)}-${suffix(random)}-${asciiSlug(stem)}.eml`

const printableAscii = (value: string): boolean => /^[\x20-\x7E]*$/.test(value)

/** Minimal RFC 2047: UTF-8 base64 words, folded, each independently decodable. */
const encodeWords = (text: string): string[] => {
  const words: string[] = []
  let current = ''
  let bytes = 0
  for (const point of text) {
    const size = Buffer.byteLength(point, 'utf8')
    if (bytes + size > WORD_BYTES && current) {
      words.push(current)
      current = ''
      bytes = 0
    }
    current += point
    bytes += size
  }
  if (current) words.push(current)
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word, 'utf8').toString('base64')}?=`)
}

/** A subject that merely looks encoded would be decoded by the mail client, not the card. */
const LOOKS_ENCODED = /=\?[^?]+\?[bBqQ]\?[^?]*\?=/

const subjectHeader = (subject: string): string =>
  printableAscii(subject) && !LOOKS_ENCODED.test(subject)
    ? subject
    : encodeWords(subject).join(`${CRLF} `)

/**
 * Hard-wraps one body line at the RFC limit in UTF-8 bytes, cutting only
 * between code points: a 998 byte line is left whole, a longer one is split
 * so no line exceeds 998 bytes and no character is ever split.
 */
const wrapLine = (line: string): string[] => {
  const pieces: string[] = []
  let current = ''
  let bytes = 0
  for (const point of line) {
    const size = Buffer.byteLength(point, 'utf8')
    if (bytes + size > HARD_LINE_MAX && current) {
      pieces.push(current)
      current = ''
      bytes = 0
    }
    current += point
    bytes += size
  }
  pieces.push(current)
  return pieces
}

const hasLineBreak = (value: string | undefined): boolean =>
  value !== undefined && (value.includes('\r') || value.includes('\n') || value.includes('\u0000'))

/**
 * The draft as RFC 5322 text: CRLF everywhere, ASCII headers, an 8bit UTF-8
 * body. `To:` carries the one bare address. No `From` and no `Message-ID`:
 * the app has no account identity, and the mail client assigns both.
 * `X-Unsent: 1` marks it as a draft. A header value with a line break is
 * refused rather than written.
 */
export const renderEml = (input: MailDraftInput, now: Date): string => {
  const address = extractAddress(input.to)
  if (address === null || hasLineBreak(input.to) || hasLineBreak(input.inReplyTo)) {
    throw new Error('The draft header is not valid.')
  }
  const headers = [
    `Date: ${now.toUTCString()}`,
    `To: ${address}`,
    `Subject: ${subjectHeader(input.subject)}`,
    ...(input.inReplyTo ? [`In-Reply-To: ${input.inReplyTo}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    'X-Unsent: 1',
  ]
  const body = input.body
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .flatMap(wrapLine)
    .join(CRLF)
  return `${headers.join(CRLF)}${CRLF}${CRLF}${body}${CRLF}`
}

/** Percent-encodes the five characters `encodeURIComponent` leaves raw but RFC 6068 wants encoded. */
const encodeValue = (value: string): string =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )

/**
 * The compose link, or an empty string when the recipient carries no usable
 * address. The one bare address is encoded like any other value, so the URL
 * stays pure ASCII; body newlines are CRLF before encoding, as RFC 6068 asks.
 */
export const buildMailto = (input: Pick<MailDraftInput, 'to' | 'subject' | 'body'>): string => {
  const address = extractAddress(input.to)
  if (address === null) return ''
  const body = input.body.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, '\r\n')
  return `mailto:${encodeValue(address)}?subject=${encodeValue(input.subject)}&body=${encodeValue(body)}`
}

const defaultRandom = (): string => Math.random().toString(36).slice(2)

/**
 * Writes one draft and returns its path and name. The directory is created on
 * demand; a name collision regenerates the random suffix (the attempt counter
 * keeps it changing even under an injected constant random) so no existing
 * draft is ever overwritten.
 */
export const saveDraft = (
  draftsDirectory: string,
  input: MailDraftInput,
  now: Date,
  random: () => string = defaultRandom,
): { path: string; name: string } => {
  mkdirSync(draftsDirectory, { recursive: true })
  const content = renderEml(input, now)
  let name = draftFileName(input.subject, now, random)
  let attempt = 1
  for (;;) {
    const path = join(draftsDirectory, name)
    try {
      // 'wx' is the atomic claim: an existing draft is never overwritten, even
      // when two saves race in the same millisecond.
      writeFileSync(path, content, { encoding: 'utf8', flag: 'wx' })
      return { path, name }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const salt = attempt
      name = draftFileName(input.subject, now, () => `${salt}${random()}`)
      attempt += 1
    }
  }
}

/** Settles with `work`, or rejects after `ms` if it has not settled. */
const withTimeout = (work: Promise<void>, ms: number): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The mail app did not answer.')), ms)
    work.then(
      () => {
        clearTimeout(timer)
        resolve()
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })

/**
 * The one production path for a send or reply approval: check the receipt,
 * save the draft, register its path, record the receipt, then try the compose
 * hand-off. The draft is on disk before anything can fail. `saved` means the
 * local effect happened but the mail app was not opened (link over the cap,
 * open rejected or timed out). A write failure rejects; nothing was written.
 *
 * Known limit: the timeout settles the outcome but cannot cancel the shell
 * call, so a very slow mail client can still open a compose window later.
 */
export const executeDraft = async (
  options: DraftExecutionOptions,
): Promise<DraftExecutionOutcome> => {
  if (options.receiptExists()) return 'unavailable'
  const saved = saveDraft(options.draftsDirectory, options.input, options.now, options.random)
  // Registered before the receipt: Show draft works even when the insert fails.
  options.registerPath(saved.path)
  if (!options.recordReceipt(saved.name)) return 'unavailable'
  let url: string
  try {
    url = buildMailto(options.input)
  } catch {
    // An unencodable value (a lone surrogate) must never throw after the save.
    return 'saved'
  }
  if (url.length === 0 || url.length > MAILTO_MAX_CHARS) return 'saved'
  try {
    await withTimeout(options.openExternal(url), options.openTimeoutMs ?? OPEN_EXTERNAL_TIMEOUT_MS)
    return 'executed'
  } catch {
    return 'saved'
  }
}

/** The thread key the mail watch stores as an inbox row's source. */
const threadKey = (thread: string): string => thread.trim() || '(no subject)'

/**
 * The recipient, subject and In-Reply-To of a reply to one inbox mail line.
 * Mail headers are never stored in SQLite, so the watched folder is read
 * again: the newest message of the row's thread supplies the sender and id.
 * Null when the item is gone, not a mail line, has no folder, or the thread
 * left the folder; `threadOf` already stripped any `Re:`, so one prefix is
 * added back. The drafts folder is left out of the walk, so a draft saved
 * under the data folder can never be read back as the thread's newest mail.
 *
 * Known limit: the mail watch's in-memory newest message is not exposed, so
 * this reads the folder. It runs when the proposal is published, before the
 * end event, never during approval.
 */
export const resolveReplyTarget = (
  database: Pick<DatabaseHandle, 'orm'>,
  itemId: string,
  env: NodeJS.ProcessEnv = process.env,
  excludeDirectory?: string,
): ReplyTarget | null => {
  const item = findInboxItem(database, itemId)
  if (item === null || !isMailThreadItemId(item.id)) return null
  const folder = getMailFolder(database, undefined, env)
  if (folder === null) return null
  let messages: MailMessage[]
  try {
    messages = withThreads(readMailFolderReported(folder, { excludeDirectory }).messages)
  } catch (error) {
    if (error instanceof MailFolderError) return null
    throw error
  }
  let message: MailMessage | undefined
  for (const [thread, newest] of latestByThread(messages)) {
    if (threadKey(thread) === item.source) message = newest
  }
  if (message === undefined) return null
  return { to: message.sender, subject: `Re: ${item.source}`, inReplyTo: message.id || null }
}
