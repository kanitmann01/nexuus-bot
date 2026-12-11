import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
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
 * plain function: no Electron import, so a test can run it against temp dirs.
 */

/** The `mailto:` cap in encoded characters (the URL is pure ASCII, so chars equal bytes). */
export const MAILTO_MAX_CHARS = 2000
/** The drafts folder's name under the data folder. */
export const DRAFTS_DIRECTORY_NAME = 'drafts'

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

const CRLF = '\r\n'
const SLUG_MAX = 32
/** RFC 5322's hard line limit, excluding the CRLF. */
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

const subjectHeader = (subject: string): string =>
  printableAscii(subject) ? subject : encodeWords(subject).join(`${CRLF} `)

/** Hard-wraps one body line at the RFC limit, never splitting a line that fits. */
const wrapLine = (line: string): string[] => {
  const pieces: string[] = []
  let rest = line
  while (rest.length > HARD_LINE_MAX) {
    pieces.push(rest.slice(0, HARD_LINE_MAX))
    rest = rest.slice(HARD_LINE_MAX)
  }
  pieces.push(rest)
  return pieces
}

/**
 * The draft as RFC 5322 text: CRLF everywhere, ASCII headers, an 8bit UTF-8
 * body. No `From` and no `Message-ID`: the app has no account identity, and
 * the mail client assigns both. `X-Unsent: 1` marks it as a draft.
 */
export const renderEml = (input: MailDraftInput, now: Date): string => {
  const headers = [
    `Date: ${now.toUTCString()}`,
    `To: ${input.to}`,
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
 * address. Body newlines are CRLF before encoding, as RFC 6068 asks.
 */
export const buildMailto = (input: Pick<MailDraftInput, 'to' | 'subject' | 'body'>): string => {
  const address = extractAddress(input.to)
  if (address === null) return ''
  const body = input.body.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, '\r\n')
  return `mailto:${address}?subject=${encodeValue(input.subject)}&body=${encodeValue(body)}`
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
  let name = draftFileName(input.subject, now, random)
  let attempt = 1
  while (existsSync(join(draftsDirectory, name))) {
    const salt = attempt
    name = draftFileName(input.subject, now, () => `${salt}${random()}`)
    attempt += 1
  }
  const path = join(draftsDirectory, name)
  writeFileSync(path, renderEml(input, now), 'utf8')
  return { path, name }
}

/**
 * Saves the draft first, then tries to open the compose window. Nothing is
 * opened when the link is empty or over the cap, and a rejected open is a
 * non-hand-off, never an exception: the draft is already on disk either way.
 */
export const handOffDraft = async (options: {
  draftsDirectory: string
  input: MailDraftInput
  openExternal: (url: string) => Promise<void>
  now?: Date
  random?: () => string
}): Promise<DraftOutcome> => {
  const saved = saveDraft(
    options.draftsDirectory,
    options.input,
    options.now ?? new Date(),
    options.random,
  )
  const url = buildMailto(options.input)
  if (url.length === 0 || url.length > MAILTO_MAX_CHARS) return { ...saved, handedOff: false }
  try {
    await options.openExternal(url)
    return { ...saved, handedOff: true }
  } catch {
    return { ...saved, handedOff: false }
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
 * added back.
 */
export const resolveReplyTarget = (
  database: Pick<DatabaseHandle, 'orm'>,
  itemId: string,
  env: NodeJS.ProcessEnv = process.env,
): ReplyTarget | null => {
  const item = findInboxItem(database, itemId)
  if (item === null || !isMailThreadItemId(item.id)) return null
  const folder = getMailFolder(database, undefined, env)
  if (folder === null) return null
  let messages: MailMessage[]
  try {
    messages = withThreads(readMailFolderReported(folder).messages)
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
