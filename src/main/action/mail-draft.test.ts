// @vitest-environment node
// Pins #260's draft writer: the mail field schemas, the .eml bytes, the
// mailto encoding and cap, and the reply target read from the watched folder.
// Every test name states the regression it guards.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  actionPayloadSchema,
  MAIL_PREVIEW_MAX,
  MAX_MAIL_BODY,
  MAX_MAIL_SUBJECT,
  MAX_MAIL_TO,
  mailThreadItemIdSchema,
} from '../../shared/action'
import { openDatabase, type DatabaseHandle } from '../database/database'
import { inboxItems } from '../database/schema'
import { MAIL_FOLDER_SETTING_KEY, setSetting } from '../database/settings-repository'
import {
  buildMailto,
  draftFileName,
  handOffDraft,
  MAILTO_MAX_CHARS,
  renderEml,
  resolveReplyTarget,
  saveDraft,
} from './mail-draft'

const THREAD_ID = 'mail-thread:North contract'

const eml = (fields: {
  from: string
  subject: string
  messageId: string
  date: string
  inReplyTo?: string
}): string =>
  [
    `From: ${fields.from}`,
    'To: kanit@example.com',
    `Subject: ${fields.subject}`,
    `Message-ID: ${fields.messageId}`,
    ...(fields.inReplyTo ? [`In-Reply-To: ${fields.inReplyTo}`] : []),
    `Date: ${fields.date}`,
    '',
    'A body that the app never reads.',
  ].join('\r\n')

let tmp: string
let db: DatabaseHandle

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'nexuus-mail-draft-'))
  db = openDatabase(tmp)
})
afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

const send = (params: Partial<Record<'to' | 'subject' | 'body', string>> = {}) => ({
  action: 'mail.send',
  params: { to: 'priya@example.com', subject: 'Hello', body: 'Body', ...params },
})

describe('mail action schemas', () => {
  it('rejects a multi-line subject, a multi-line to and an over-cap body at the schema', () => {
    // pins: strictness and the three caps, so no header injection or huge payload parses
    expect(actionPayloadSchema.safeParse(send({ subject: 'one\ntwo' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ to: 'a@b.co\r\nBcc: x@y.co' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ body: 'x'.repeat(MAX_MAIL_BODY + 1) })).success).toBe(
      false,
    )
    expect(actionPayloadSchema.safeParse(send({ subject: 'x'.repeat(MAX_MAIL_SUBJECT + 1) })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ to: `${'x'.repeat(MAX_MAIL_TO)}@y.co` })).success).toBe(false)
    // Extra keys are not silently dropped.
    expect(
      actionPayloadSchema.safeParse({ ...send(), extra: true }).success,
    ).toBe(false)
    expect(actionPayloadSchema.safeParse(send()).success).toBe(true)
    // The card preview is a real bound, not the body cap.
    expect(MAIL_PREVIEW_MAX).toBeLessThan(MAX_MAIL_BODY)
  })

  it('refuses an itemId without the mail-thread: prefix and an empty thread key', () => {
    // pins: only a mail-owned line can be addressed, and the prefix alone is no id
    expect(mailThreadItemIdSchema.safeParse(THREAD_ID).success).toBe(true)
    expect(mailThreadItemIdSchema.safeParse('mail-thread:').success).toBe(false)
    expect(mailThreadItemIdSchema.safeParse('welcome').success).toBe(false)
    // Long enough to pass a length check: only the prefix itself can refuse it.
    expect(mailThreadItemIdSchema.safeParse('some-other-long-item-id-value').success).toBe(false)
    expect(
      actionPayloadSchema.safeParse({
        action: 'mail.file',
        params: { itemId: 'welcome' },
      }).success,
    ).toBe(false)
  })
})

describe('the .eml draft', () => {
  it('writes a CRLF, ASCII-header .eml with an 8bit UTF-8 body', () => {
    // pins: RFC 5322 shape, the draft marker, and no From/Message-ID the app cannot know
    const now = new Date('2026-12-11T12:00:00.000Z')
    const rendered = renderEml(
      {
        to: 'Priya Sharma <priya@example.com>',
        subject: 'North contract',
        body: 'Line one\nLine two',
        inReplyTo: '<packaged-1@example.com>',
      },
      now,
    )
    const expected = [
      'Date: Fri, 11 Dec 2026 12:00:00 GMT',
      'To: Priya Sharma <priya@example.com>',
      'Subject: North contract',
      'In-Reply-To: <packaged-1@example.com>',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      'X-Unsent: 1',
      '',
      'Line one',
      'Line two',
      '',
    ].join('\r\n')
    expect(rendered).toBe(expected)
    expect(rendered.replace(/\r\n/g, '')).not.toContain('\n')
    expect(rendered).not.toMatch(/^From:/m)
    expect(rendered).not.toMatch(/^Message-ID:/m)
  })

  it('encodes a non-ASCII subject as RFC 2047 UTF-8 words and keeps the body readable', () => {
    // pins: a non-ASCII subject stays a valid header, and the body is not encoded
    const subject = `Grüße ${'ä'.repeat(60)}`
    const rendered = renderEml({ to: 'a@b.co', subject, body: 'Grüße im Text' }, new Date(0))
    const words = rendered.match(/=\?UTF-8\?B\?[^?]*\?=/g) ?? []
    expect(words.length).toBeGreaterThan(1)
    for (const word of words) expect(word.length).toBeLessThanOrEqual(75)
    const decoded = words
      .map((word) => Buffer.from(word.slice('=?UTF-8?B?'.length, -2), 'base64').toString('utf8'))
      .join('')
    expect(decoded).toBe(subject)
    // Folded with CRLF plus one space, never a bare LF.
    expect(rendered).toContain('?=\r\n =?UTF-8?B?')
    expect(rendered).toContain('\r\n\r\nGrüße im Text\r\n')
  })
})

describe('the compose link', () => {
  it('encodes body newlines as CRLF and percent-encodes the characters RFC 6068 reserves', () => {
    // pins: a mailto is pure ASCII and its body keeps its structure
    const url = buildMailto({ to: 'a@b.co', subject: "Hi! (it's)", body: 'one\ntwo' })
    expect(url).toBe('mailto:a@b.co?subject=Hi%21%20%28it%27s%29&body=one%0D%0Atwo')
    expect(url).toMatch(/^[\x20-\x7E]+$/)
  })

  it('refuses a recipient without a valid address and still saves the draft', async () => {
    // pins: invalid addressing is refused at the schema, and execution is defence in depth
    expect(actionPayloadSchema.safeParse(send({ to: 'not an address' })).success).toBe(false)
    expect(buildMailto({ to: 'not an address', subject: 's', body: 'b' })).toBe('')
    const drafts = join(tmp, 'drafts')
    const openExternal = vi.fn(async () => {})
    const outcome = await handOffDraft({
      draftsDirectory: drafts,
      input: { to: 'not an address', subject: 's', body: 'b' },
      openExternal,
    })
    expect(outcome.handedOff).toBe(false)
    expect(existsSync(outcome.path)).toBe(true)
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('saves the draft but reports not handed off when the mailto exceeds 2000 characters', async () => {
    // pins: the cap is checked before anything is opened
    const drafts = join(tmp, 'drafts')
    const openExternal = vi.fn(async () => {})
    const outcome = await handOffDraft({
      draftsDirectory: drafts,
      input: { to: 'a@b.co', subject: 'Long', body: 'ä'.repeat(MAX_MAIL_BODY) },
      openExternal,
    })
    expect(buildMailto({ to: 'a@b.co', subject: 'Long', body: 'ä'.repeat(MAX_MAIL_BODY) }).length).toBeGreaterThan(MAILTO_MAX_CHARS)
    expect(outcome.handedOff).toBe(false)
    expect(existsSync(outcome.path)).toBe(true)
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('saves the draft but reports not handed off when openExternal rejects', async () => {
    // pins: a refused open never becomes an exception and never loses the draft
    const drafts = join(tmp, 'drafts')
    const outcome = await handOffDraft({
      draftsDirectory: drafts,
      input: { to: 'a@b.co', subject: 'Hi', body: 'Body' },
      openExternal: async () => {
        throw new Error('no handler')
      },
    })
    expect(outcome.handedOff).toBe(false)
    expect(existsSync(outcome.path)).toBe(true)
  })
})

describe('draft names', () => {
  it('names drafts so they sort by time and never collide within a millisecond', () => {
    // pins: time order survives, and two same-millisecond saves never overwrite each other
    const drafts = join(tmp, 'drafts')
    const frozen = new Date('2026-12-11T12:00:00.123Z')
    const input = { to: 'a@b.co', subject: 'North contract', body: 'Body' }
    const first = saveDraft(drafts, input, frozen, () => 'aaaa')
    const second = saveDraft(drafts, input, frozen, () => 'aaaa')
    const later = saveDraft(drafts, input, new Date(frozen.getTime() + 1), () => 'aaaa')
    expect(second.name).not.toBe(first.name)
    expect(later.name > first.name).toBe(true)
    expect(readdirSync(drafts)).toHaveLength(3)
    expect([first.name, second.name, later.name].every((name) => /^[A-Za-z0-9._-]+$/.test(name))).toBe(true)
    expect(draftFileName('Ünïcode subject!', frozen, () => 'zzzz')).toMatch(/-zzzz-Unicode-subject\.eml$/)
  })
})

describe('the reply target', () => {
  it('derives the Re: subject, recipient and In-Reply-To from the newest thread message', () => {
    // pins: the newest message of the thread wins, and Re: is added exactly once
    const folder = mkdtempSync(join(tmpdir(), 'nexuus-mail-folder-'))
    writeFileSync(
      join(folder, 'one.eml'),
      eml({
        from: 'Priya Sharma <priya@example.com>',
        subject: 'North contract',
        messageId: '<m1@example.com>',
        date: 'Wed, 11 Nov 2026 12:00:00 GMT',
      }),
    )
    writeFileSync(
      join(folder, 'two.eml'),
      eml({
        from: 'Dev Merchant <dev@example.com>',
        subject: 'Re: North contract',
        messageId: '<m2@example.com>',
        inReplyTo: '<m1@example.com>',
        date: 'Thu, 12 Nov 2026 12:00:00 GMT',
      }),
    )
    setSetting(db, MAIL_FOLDER_SETTING_KEY, folder)
    db.orm
      .insert(inboxItems)
      .values({
        id: THREAD_ID,
        title: 'North contract',
        body: 'Priya · 2 messages',
        source: 'North contract',
        receivedAt: new Date(1_800_000_000_000),
        read: false,
      })
      .run()
    expect(resolveReplyTarget(db, THREAD_ID, {})).toEqual({
      to: 'Dev Merchant <dev@example.com>',
      subject: 'Re: North contract',
      inReplyTo: '<m2@example.com>',
    })
    // A missing item or a folder that cannot be read gives no target, never a throw.
    expect(resolveReplyTarget(db, 'mail-thread:Elsewhere', {})).toBeNull()
    setSetting(db, MAIL_FOLDER_SETTING_KEY, join(folder, 'missing'))
    expect(resolveReplyTarget(db, THREAD_ID, {})).toBeNull()
  })
})

describe('draft location', () => {
  it('keeps drafts out of the watched mail folder', () => {
    // pins: drafts go under the data folder, never into the folder the watch reads
    const mailFolder = mkdtempSync(join(tmpdir(), 'nexuus-mail-watched-'))
    const drafts = join(tmp, 'data', 'drafts')
    const saved = saveDraft(drafts, { to: 'a@b.co', subject: 'Hi', body: 'Body' }, new Date(0))
    expect(existsSync(saved.path)).toBe(true)
    expect(readdirSync(mailFolder)).toEqual([])
    const root = resolve(__dirname, '../../..')
    const source = readFileSync(resolve(root, 'src/main/index.ts'), 'utf8')
    expect(source).toMatch(/directory: join\(appDataDir, 'drafts'\)/)
  })
})
