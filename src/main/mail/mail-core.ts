import { createHash } from 'node:crypto'
import { type Dirent, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

/**
 * Header-only mail parsing, ported from the legacy mail core.
 *
 * The message record has no body field on purpose: this module reads the
 * header block of an .eml file and never looks past the first blank line, so
 * no caller can carry a body into a card, a store or a prompt. The exported
 * file itself may contain a body - it is Outlook's copy, outside the app -
 * but nothing here reads it.
 */
export interface MailMessage {
  /** Message-ID, or a deterministic fallback when the file has none. */
  readonly id: string
  readonly inReplyTo: string
  readonly sender: string
  readonly to: string
  readonly cc: string
  readonly subject: string
  /** Epoch seconds from the Date header; 0 when absent or unparseable. */
  readonly dateTs: number
  /** The root subject, `Re:` stripped, filled by `withThreads`. */
  readonly thread: string
  readonly importance: string
}

export type MailFolderErrorCode =
  | 'invalid_path'
  | 'not_found'
  | 'not_a_directory'
  | 'permission_denied'
  | 'unreadable'

/** A folder failure the UI can name, instead of an OS error dump. */
export class MailFolderError extends Error {
  readonly code: MailFolderErrorCode

  constructor(code: MailFolderErrorCode, message: string) {
    super(message)
    this.name = 'MailFolderError'
    this.code = code
  }
}

/** Plain-language recovery text; the raw exception text never reaches a page. */
export const MAIL_FOLDER_MESSAGES: Record<MailFolderErrorCode, string> = {
  invalid_path: 'That mail folder path is not valid. Choose the folder in Settings.',
  not_found: "Nexuus can't find your mail folder. Choose the folder in Settings, then try again.",
  not_a_directory: 'The mail folder path points to a file, not a folder. Choose a folder.',
  permission_denied:
    "Nexuus can't open your mail folder. Check that this app has permission to read it.",
  unreadable:
    "Nexuus can't read your mail folder. Check that the folder is available and try again.",
}

/** Maps an errno from a folder operation onto one typed code. */
export const folderErrorCode = (error: unknown): MailFolderErrorCode => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOENT') return 'not_found'
  if (code === 'ENOTDIR') return 'not_a_directory'
  if (code === 'EACCES' || code === 'EPERM') return 'permission_denied'
  if (code === 'EINVAL') return 'invalid_path'
  return 'unreadable'
}

export const asMailFolderError = (error: unknown): MailFolderError =>
  error instanceof MailFolderError
    ? error
    : new MailFolderError(folderErrorCode(error), MAIL_FOLDER_MESSAGES[folderErrorCode(error)])

/**
 * Cleans one user-chosen folder string. An empty value means "not chosen";
 * a NUL byte can never be part of a path and is refused rather than passed on.
 */
export const normalizeMailFolder = (raw: string | null | undefined): string | null => {
  const text = (raw ?? '').trim()
  if (text.length === 0) return null
  if (text.includes('\u0000')) {
    throw new MailFolderError('invalid_path', MAIL_FOLDER_MESSAGES.invalid_path)
  }
  return text
}

const WHITESPACE = /\s+/g
const ENCODED_WORD = /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g

/** One header value as readable text: encoded words decoded, folding collapsed. */
export const decodeHeaderValue = (raw: string): string => {
  const withEncoded = raw.replace(
    ENCODED_WORD,
    (whole, charset: string, encoding: string, text: string) => {
      try {
        const bytes =
          encoding.toLowerCase() === 'b'
            ? Buffer.from(text, 'base64')
            : Buffer.from(
                text
                  .replace(/_/g, ' ')
                  .replace(/=([0-9a-f]{2})/gi, (_, hex: string) =>
                    String.fromCharCode(Number.parseInt(hex, 16)),
                  ),
                'latin1',
              )
        const decoder = new TextDecoder(charset.trim().toLowerCase())
        return decoder.decode(bytes)
      } catch {
        return whole
      }
    },
  )
  return withEncoded.replace(WHITESPACE, ' ').trim()
}

const decodeMailFile = (raw: Buffer): string => {
  if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) {
    return raw.subarray(2).toString('utf16le')
  }
  if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
    return raw.subarray(2).swap16().toString('utf16le')
  }
  return raw.toString('utf8').replace(/^\uFEFF/, '')
}

/**
 * The header block only: everything before the first blank line. A file with
 * no separator is not trusted to be headers all the way down - a body line
 * can look exactly like one - so it yields nothing and is counted unparsed.
 */
const headerBlock = (text: string): string | null => {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const end = normalized.indexOf('\n\n')
  return end < 0 ? null : normalized.slice(0, end)
}

const headerFields = (block: string): Map<string, string> => {
  const fields = new Map<string, string>()
  let current: { name: string; value: string } | null = null
  const commit = (): void => {
    if (current === null) return
    const key = current.name.toLowerCase()
    if (!fields.has(key)) fields.set(key, current.value)
  }
  for (const line of block.split('\n')) {
    if (/^[ \t]/.test(line) && current !== null) {
      current.value += ` ${line.trim()}`
      continue
    }
    commit()
    const colon = line.indexOf(':')
    if (colon <= 0) {
      current = null
      continue
    }
    current = { name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() }
  }
  commit()
  return fields
}

const fallbackMessageId = (relName: string, message: MailMessage): string => {
  const seed = [
    relName,
    message.sender,
    message.to,
    message.cc,
    message.subject,
    String(message.dateTs),
    message.inReplyTo,
  ].join('\u001f')
  const digest = createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 16)
  return `<local-${digest}@eml>`
}

/** Parses one .eml text into its named headers, discarding the body. */
export const parseEml = (text: string): MailMessage => {
  const block = headerBlock(text.replace(/^\uFEFF/, ''))
  const fields = block === null ? new Map<string, string>() : headerFields(block)
  const header = (name: string): string => {
    const value = fields.get(name)
    return value === undefined ? '' : decodeHeaderValue(value)
  }
  const rawDate = header('date')
  const parsedDate = rawDate ? Date.parse(rawDate) : Number.NaN
  return {
    id: header('message-id'),
    inReplyTo: header('in-reply-to'),
    sender: header('from'),
    to: header('to'),
    cc: header('cc'),
    subject: header('subject'),
    dateTs: Number.isFinite(parsedDate) ? parsedDate / 1000 : 0,
    thread: '',
    importance: header('importance') || header('x-priority'),
  }
}

const isMailFile = (name: string): boolean => name.toLowerCase().endsWith('.eml')

/** A directory left out of the walk, compared by real path, never by name. */
export interface MailFolderReadOptions {
  readonly excludeDirectory?: string | undefined
}

const realPath = (path: string): string => {
  try {
    return realpathSync.native(path)
  } catch {
    return resolve(path)
  }
}

const isSameDirectory = (left: string, right: string): boolean => {
  const a = realPath(left)
  const b = realPath(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** Every .eml under the folder, recursively, in a stable order. */
const mailFiles = (folder: string, excludeDirectory?: string): string[] => {
  const found: string[] = []
  // A mail folder that is the excluded directory itself has no mail in it.
  if (excludeDirectory !== undefined && isSameDirectory(folder, excludeDirectory)) return found
  const walk = (directory: string, root: boolean): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch (error) {
      // One unreadable subfolder must not abort the whole read; the root must.
      if (root) throw error
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.')) continue
        if (excludeDirectory !== undefined && isSameDirectory(path, excludeDirectory)) continue
        walk(path, false)
        continue
      }
      if (!entry.isFile()) continue
      if (entry.name === '.DS_Store' || entry.name.startsWith('._')) continue
      if (isMailFile(entry.name)) found.push(path)
    }
  }
  walk(folder, true)
  return found
}

export interface MailFolderRead {
  readonly messages: MailMessage[]
  /** Files that existed but could not be parsed into a message. */
  readonly unparsed: number
}

/**
 * Every .eml in the folder (including subfolders), headers only, date
 * ascending, plus how many files could not be parsed.
 *
 * One bad file is skipped and counted, never fatal. A missing, unreadable or
 * non-directory folder raises a typed `MailFolderError` so the caller can show
 * the recovery sentence instead of a stack trace.
 */
export const readMailFolderReported = (
  folder: string,
  options: MailFolderReadOptions = {},
): MailFolderRead => {
  let files: string[]
  try {
    if (!statSync(folder).isDirectory()) {
      throw new MailFolderError('not_a_directory', MAIL_FOLDER_MESSAGES.not_a_directory)
    }
    files = mailFiles(folder, options.excludeDirectory)
  } catch (error) {
    throw asMailFolderError(error)
  }

  const messages: MailMessage[] = []
  let unparsed = 0
  for (const path of files) {
    const relName = relative(folder, path).split('\\').join('/')
    try {
      const text = decodeMailFile(readFileSync(path))
      let message = parseEml(text)
      if (!(message.sender || message.to || message.subject || message.id || message.dateTs)) {
        unparsed += 1
        continue
      }
      if (!message.id) message = { ...message, id: fallbackMessageId(relName, message) }
      messages.push(message)
    } catch {
      unparsed += 1
    }
  }
  messages.sort((a, b) => a.dateTs - b.dateTs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { messages, unparsed }
}

/** The good messages only; see `readMailFolderReported` for the contract. */
export const readMailFolder = (folder: string): MailMessage[] =>
  readMailFolderReported(folder).messages

const REPLY_PREFIX = /^re:\s*/i

/**
 * The thread a message belongs to: walk In-Reply-To to its root and take that
 * message's subject with `Re:` stripped. A cycle terminates because no id is
 * visited twice; an orphan threads under its own subject.
 */
export const threadOf = (message: MailMessage, byId: ReadonlyMap<string, MailMessage>): string => {
  let current = message
  const seen = new Set<string>()
  while (current.inReplyTo && byId.has(current.inReplyTo) && !seen.has(current.id)) {
    seen.add(current.id)
    const parent = byId.get(current.inReplyTo)
    if (parent === undefined) break
    current = parent
  }
  let subject = current.subject
  while (REPLY_PREFIX.test(subject)) subject = subject.replace(REPLY_PREFIX, '')
  return subject.trim()
}

/** Fills every message's thread field, keeping the date-ascending order. */
export const withThreads = (messages: readonly MailMessage[]): MailMessage[] => {
  const byId = new Map(messages.map((message) => [message.id, message]))
  return messages
    .map((message) => ({ ...message, thread: threadOf(message, byId) }))
    .sort((a, b) => a.dateTs - b.dateTs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/** The newest message per thread, which is what one inbox line stands for. */
export const latestByThread = (messages: readonly MailMessage[]): Map<string, MailMessage> => {
  const latest = new Map<string, MailMessage>()
  for (const message of messages) {
    const current = latest.get(message.thread)
    if (current === undefined || message.dateTs > current.dateTs) {
      latest.set(message.thread, message)
    }
  }
  return latest
}
