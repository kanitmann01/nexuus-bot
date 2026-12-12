// @vitest-environment node
// Pins #260's draft writer: the mail field schemas, the .eml bytes, the
// mailto encoding and cap, and the reply target read from the watched folder.
// Every test name states the regression it guards.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  actionPayloadSchema,
  isWellFormed,
  MAIL_PREVIEW_MAX,
  MAX_MAIL_BODY,
  MAX_MAIL_SUBJECT,
  MAX_MAIL_TO,
  mailReplyResolvedSchema,
  mailThreadItemIdSchema,
  proposalTarget,
} from '../../shared/action'
import { createStoreReader } from '../ask/store-reads'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { inboxItems } from '../database/schema'
import { MAIL_FOLDER_SETTING_KEY, setSetting } from '../database/settings-repository'
import {
  buildMailto,
  type DraftExecutionOptions,
  draftFileName,
  executeDraft,
  MAILTO_MAX_CHARS,
  renderEml,
  resolveReplyTarget,
  saveDraft,
} from './mail-draft'

const THREAD_ID = 'mail-thread:North contract'
const NOW = new Date('2026-12-11T12:00:00.000Z')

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

/** The production draft path with every seam stubbed and observable. */
const runDraft = (
  input: { to: string; subject: string; body: string; inReplyTo?: string },
  overrides: Partial<DraftExecutionOptions> = {},
) => {
  const registered: string[] = []
  const receipts: string[] = []
  const options: DraftExecutionOptions = {
    draftsDirectory: join(tmp, 'drafts'),
    input,
    openExternal: async () => {},
    receiptExists: () => false,
    recordReceipt: (itemId) => {
      receipts.push(itemId)
      return true
    },
    registerPath: (path) => registered.push(path),
    now: NOW,
    random: () => 'aaaa',
    ...overrides,
  }
  return { outcome: executeDraft(options), registered, receipts }
}

describe('mail action schemas', () => {
  it('rejects a multi-line subject, a multi-line to and an over-cap body at the schema', () => {
    // pins: strictness and the three caps, so no header injection or huge payload parses
    expect(actionPayloadSchema.safeParse(send({ subject: 'one\ntwo' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ to: 'a@b.co\r\nBcc: x@y.co' })).success).toBe(false)
    expect(
      actionPayloadSchema.safeParse(send({ body: 'x'.repeat(MAX_MAIL_BODY + 1) })).success,
    ).toBe(false)
    expect(
      actionPayloadSchema.safeParse(send({ subject: 'x'.repeat(MAX_MAIL_SUBJECT + 1) })).success,
    ).toBe(false)
    expect(
      actionPayloadSchema.safeParse(send({ to: `${'x'.repeat(MAX_MAIL_TO)}@y.co` })).success,
    ).toBe(false)
    // Extra keys are not silently dropped.
    expect(actionPayloadSchema.safeParse({ ...send(), extra: true }).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send()).success).toBe(true)
    // The card preview is a real bound, not the body cap.
    expect(MAIL_PREVIEW_MAX).toBeLessThan(MAX_MAIL_BODY)
  })

  it('refuses a control character in a header, a lone surrogate, and controls in a body beyond LF and TAB', () => {
    // pins: no header control, no unencodable text, and a body keeps only its line breaks
    expect(actionPayloadSchema.safeParse(send({ subject: 'ok\u0001' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ to: 'a@b.co\u0007' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ subject: 'ok\u007f' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ body: 'a\u0000b' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ body: 'a\u0007b' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ body: 'one\ntwo\tthree' })).success).toBe(true)
    // A lone surrogate cannot be encoded, so it never becomes a proposal.
    expect(actionPayloadSchema.safeParse(send({ body: 'a\ud800b' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ subject: 'a\udc00b' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ to: 'a\ud800@b.co' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ body: 'a😀b' })).success).toBe(true)
  })

  it('refuses an address list, a non-ASCII address and a reserved character', () => {
    // pins: exactly one ASCII address, so card, confirm, file and link agree
    expect(
      actionPayloadSchema.safeParse(send({ to: 'Alice <a@b.co>, Eve <e@evil.co>' })).success,
    ).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ to: 'a@b.co; c@d.co' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ to: 'Alice <a@b.co> trailing' })).success).toBe(
      false,
    )
    expect(actionPayloadSchema.safeParse(send({ to: 'ü@example.com' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ to: 'a%b@example.com' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ to: 'a?b@example.com' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ to: 'a@example' })).success).toBe(false)
    // Local part dots: none leading, trailing or doubled.
    expect(actionPayloadSchema.safeParse(send({ to: '.a@example.com' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ to: 'a.@example.com' })).success).toBe(false)
    expect(actionPayloadSchema.safeParse(send({ to: 'a..b@example.com' })).success).toBe(false)
    // An apostrophe is legal and common; it is still encoded in the link.
    expect(actionPayloadSchema.safeParse(send({ to: "o'brien@example.com" })).success).toBe(true)
    expect(
      actionPayloadSchema.safeParse(send({ to: '"Doe, Jane" <jane@example.com>' })).success,
    ).toBe(true)
    expect(actionPayloadSchema.safeParse(send({ to: 'Priya <priya@example.com>' })).success).toBe(
      true,
    )
  })

  it('accepts a CRLF body as LF and refuses a lone CR', () => {
    // pins: a Windows line ending is mail, a stray carriage return is not
    const parsed = actionPayloadSchema.safeParse(send({ body: 'one\r\ntwo' }))
    expect(parsed.success).toBe(true)
    if (parsed.success && parsed.data.action === 'mail.send') {
      expect(parsed.data.params.body).toBe('one\ntwo')
    }
    expect(actionPayloadSchema.safeParse(send({ body: 'one\rtwo' })).success).toBe(false)
    // The cap counts the normalised body: 998 plus CRLF plus b is 1000 and
    // accepted, 999 plus CRLF plus b is 1001 and refused.
    expect(actionPayloadSchema.safeParse(send({ body: `${'a'.repeat(998)}\r\nb` })).success).toBe(
      true,
    )
    expect(actionPayloadSchema.safeParse(send({ body: `${'a'.repeat(999)}\r\nb` })).success).toBe(
      false,
    )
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

describe('well-formedness', () => {
  it('refuses a lone surrogate on a runtime without the native check', () => {
    // pins: the fallback scan pairs surrogates exactly like String.isWellFormed
    const high = String.fromCharCode(0xd800)
    const low = String.fromCharCode(0xdc00)
    const descriptor = Object.getOwnPropertyDescriptor(String.prototype, 'isWellFormed')
    Object.defineProperty(String.prototype, 'isWellFormed', {
      value: undefined,
      configurable: true,
    })
    try {
      expect(isWellFormed('a😀b')).toBe(true)
      expect(isWellFormed('plain')).toBe(true)
      expect(isWellFormed(`a${high}b`)).toBe(false)
      expect(isWellFormed(`a${low}b`)).toBe(false)
      expect(isWellFormed(high)).toBe(false)
    } finally {
      if (descriptor) Object.defineProperty(String.prototype, 'isWellFormed', descriptor)
      else Reflect.deleteProperty(String.prototype, 'isWellFormed')
    }
  })
})

describe('the .eml draft', () => {
  it('writes a CRLF, ASCII-header .eml with an 8bit UTF-8 body', () => {
    // pins: RFC 5322 shape, the bare To address, the draft marker, no From/Message-ID
    const rendered = renderEml(
      {
        to: 'Priya Sharma <priya@example.com>',
        subject: 'North contract',
        body: 'Line one\nLine two',
        inReplyTo: '<packaged-1@example.com>',
      },
      NOW,
    )
    const expected = [
      'Date: Fri, 11 Dec 2026 12:00:00 GMT',
      'To: priya@example.com',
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

  it('refuses to write a header value carrying a line break', () => {
    // pins: renderEml is safe even when called without the schema
    expect(() => renderEml({ to: 'a@b.co\r\nBcc: x@y.co', subject: 's', body: 'b' }, NOW)).toThrow()
    expect(() =>
      renderEml({ to: 'a@b.co', subject: 's', body: 'b', inReplyTo: '<id>\nX: y' }, NOW),
    ).toThrow()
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

  it('wraps a long body at 998 UTF-8 bytes without splitting a character', () => {
    // pins: the RFC hard limit is octets, and a split surrogate would write U+FFFD
    const bodyLines = (body: string): string[] =>
      renderEml({ to: 'a@b.co', subject: 's', body }, NOW)
        .split('\r\n\r\n')[1]
        ?.split('\r\n')
        .slice(0, -1) ?? []
    const cjk = bodyLines('漢'.repeat(1000))
    expect(cjk.length).toBeGreaterThan(1)
    for (const line of cjk) expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(998)
    expect(cjk.join('')).toBe('漢'.repeat(1000))
    const emoji = bodyLines('😀'.repeat(500))
    for (const line of emoji) expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(998)
    expect(emoji.join('')).toBe('😀'.repeat(500))
    expect(renderEml({ to: 'a@b.co', subject: 's', body: '😀'.repeat(500) }, NOW)).not.toContain(
      '\uFFFD',
    )
    // Exactly at the limit: one line, unchanged.
    expect(bodyLines('a'.repeat(998))).toEqual(['a'.repeat(998)])
  })
})

describe('the compose link', () => {
  it('encodes body newlines as CRLF and percent-encodes the characters RFC 6068 reserves', () => {
    // pins: a mailto is pure ASCII and its body keeps its structure
    const url = buildMailto({ to: 'a@b.co', subject: "Hi! (it's)", body: 'one\ntwo' })
    expect(url).toBe('mailto:a%40b.co?subject=Hi%21%20%28it%27s%29&body=one%0D%0Atwo')
    expect(url).toMatch(/^[\x20-\x7E]+$/)
    // The one bare address is used, encoded like any other value.
    expect(buildMailto({ to: 'Priya <p+tag@b.co>', subject: 's', body: 'b' })).toContain(
      'mailto:p%2Btag%40b.co?',
    )
    // An apostrophe is legal in the local part but still percent-encoded, ASCII only.
    const apostrophe = buildMailto({ to: "o'brien@example.com", subject: 's', body: 'b' })
    expect(apostrophe).toContain('mailto:o%27brien%40example.com?')
    expect(apostrophe).toMatch(/^[\x20-\x7E]+$/)
    expect(buildMailto({ to: 'not an address', subject: 's', body: 'b' })).toBe('')
  })
})

describe('the production draft path', () => {
  it('saves the draft and reports saved when the mailto exceeds the cap', async () => {
    // pins: the cap is checked after the save and before anything is opened
    const openExternal = vi.fn(async () => {})
    const { outcome, receipts } = runDraft(
      { to: 'a@b.co', subject: 'Long', body: 'ä'.repeat(MAX_MAIL_BODY) },
      { openExternal },
    )
    expect(
      buildMailto({ to: 'a@b.co', subject: 'Long', body: 'ä'.repeat(MAX_MAIL_BODY) }).length,
    ).toBeGreaterThan(MAILTO_MAX_CHARS)
    expect(await outcome).toBe('saved')
    expect(openExternal).not.toHaveBeenCalled()
    expect(receipts).toHaveLength(1)
  })

  it('saves the draft and reports saved when the mail app rejects the open', async () => {
    // pins: a refused open never becomes an exception and never loses the draft
    const { outcome } = runDraft(
      { to: 'a@b.co', subject: 'Hi', body: 'Body' },
      {
        openExternal: async () => {
          throw new Error('no handler')
        },
      },
    )
    expect(await outcome).toBe('saved')
  })

  it('reports saved when the open does not settle in time', async () => {
    // pins: a hung mail client is bounded, not waited on forever
    let release = (): void => {}
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    const { outcome } = runDraft(
      { to: 'a@b.co', subject: 'Hi', body: 'Body' },
      { openExternal: () => pending, openTimeoutMs: 20 },
    )
    expect(await outcome).toBe('saved')
    release()
  })

  it('rejects when the draft cannot be written and records no receipt', async () => {
    // pins: a failed write is INTERNAL at the caller, never a fake saved
    writeFileSync(join(tmp, 'blocker'), 'x')
    const { outcome, receipts } = runDraft(
      { to: 'a@b.co', subject: 'Hi', body: 'Body' },
      { draftsDirectory: join(tmp, 'blocker', 'drafts') },
    )
    await expect(outcome).rejects.toThrow()
    expect(receipts).toEqual([])
  })

  it('never throws after saving when the body cannot be encoded', async () => {
    // pins: a lone surrogate is caught after the draft exists, and the outcome is saved
    const { outcome, registered } = runDraft({ to: 'a@b.co', subject: 'Hi', body: 'a\ud800b' })
    expect(await outcome).toBe('saved')
    expect(existsSync(registered[0] as string)).toBe(true)
  })

  it('checks the receipt before writing anything', async () => {
    // pins: a replay leaves no stray file behind
    const { outcome, registered } = runDraft(
      { to: 'a@b.co', subject: 'Hi', body: 'Body' },
      { receiptExists: () => true },
    )
    expect(await outcome).toBe('unavailable')
    expect(registered).toEqual([])
    expect(existsSync(join(tmp, 'drafts'))).toBe(false)
  })

  it('registers the path before the receipt, so Show draft survives a failed insert', async () => {
    // pins: the draft is reachable even when the receipt insert reports a duplicate
    const { outcome, registered } = runDraft(
      { to: 'a@b.co', subject: 'Hi', body: 'Body' },
      { recordReceipt: () => false },
    )
    expect(await outcome).toBe('unavailable')
    expect(registered).toHaveLength(1)
    expect(existsSync(registered[0] as string)).toBe(true)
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
    expect(
      [first.name, second.name, later.name].every((name) => /^[A-Za-z0-9._-]+$/.test(name)),
    ).toBe(true)
    expect(draftFileName('Ünïcode subject!', frozen, () => 'zzzz')).toMatch(
      /-zzzz-Unicode-subject\.eml$/,
    )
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
  it('wires the drafts directory under the data folder', () => {
    // pins the wiring (the mail-watch test is the real guard against ingestion):
    // both the draft writer and the watcher read the same data-folder drafts path
    const root = resolve(__dirname, '../../..')
    const source = readFileSync(resolve(root, 'src/main/index.ts'), 'utf8')
    expect(source).toMatch(/directory: join\(appDataDir, DRAFTS_DIRECTORY_NAME\)/)
    expect(source).toMatch(/excludeDirectory: join\(appDataDir, DRAFTS_DIRECTORY_NAME\)/)
    expect(source).toMatch(/draftsDirectory: join\(appDataDir, DRAFTS_DIRECTORY_NAME\)/)
  })
})

describe('review round 1 edges', () => {
  it('opens a 2000 character mailto and refuses one of 2001', async () => {
    // pins: the cap is inclusive at 2000 and exclusive above it
    const openExternal = vi.fn(async () => {})
    const base = buildMailto({ to: 'a@b.co', subject: 's', body: '' }).length
    const exact = 'a'.repeat(2000 - base)
    expect(buildMailto({ to: 'a@b.co', subject: 's', body: exact }).length).toBe(2000)
    expect(
      await runDraft({ to: 'a@b.co', subject: 's', body: exact }, { openExternal }).outcome,
    ).toBe('executed')
    const over = `${exact}a`
    expect(buildMailto({ to: 'a@b.co', subject: 's', body: over }).length).toBe(2001)
    expect(
      await runDraft({ to: 'a@b.co', subject: 's', body: over }, { openExternal }).outcome,
    ).toBe('saved')
    expect(openExternal).toHaveBeenCalledTimes(1)
  })

  it('keeps a subject with path characters inside the injected drafts directory', () => {
    // pins: the slug removes separators, and nothing is ever written outside the directory
    const root = mkdtempSync(join(tmpdir(), 'nexuus-draft-escape-'))
    const drafts = join(root, 'data', 'drafts')
    const saved = saveDraft(
      drafts,
      { to: 'a@b.co', subject: '../../..\\escape', body: 'Body' },
      NOW,
      () => 'aaaa',
    )
    expect(dirname(saved.path)).toBe(drafts)
    expect(readdirSync(root)).toEqual(['data'])
    expect(readdirSync(join(root, 'data'))).toEqual(['drafts'])
    expect(readdirSync(drafts)).toEqual([saved.name])
    rmSync(root, { recursive: true, force: true })
  })

  it('cannot collide two decided targets with a separator inside a value', () => {
    // pins: JSON array encoding, not a join, is what makes a target unique
    const unitSeparator = String.fromCharCode(0x1f)
    const first = {
      action: 'mail.send',
      params: { to: 'a', subject: unitSeparator, body: 'b' },
    }
    const second = {
      action: 'mail.send',
      params: { to: 'a', subject: '', body: `${unitSeparator}b` },
    }
    // The old join gave both the same string.
    expect([first.params.to, first.params.subject, first.params.body].join(unitSeparator)).toBe(
      [second.params.to, second.params.subject, second.params.body].join(unitSeparator),
    )
    expect(proposalTarget(first as never)).not.toBe(proposalTarget(second as never))
  })

  it('allows a 204 character resolved subject and refuses 205', () => {
    // pins: 'Re: ' plus a 200 character thread subject is legal
    const base = { to: 'a@b.co', inReplyTo: null }
    expect(
      mailReplyResolvedSchema.safeParse({ ...base, subject: `Re: ${'x'.repeat(200)}` }).success,
    ).toBe(true)
    expect(
      mailReplyResolvedSchema.safeParse({ ...base, subject: `Re: ${'x'.repeat(201)}` }).success,
    ).toBe(false)
  })

  it('refuses a thread id or inReplyTo with a control character or a lone surrogate', () => {
    // pins: these are header values too, under the same rule
    const high = String.fromCharCode(0xd800)
    expect(mailThreadItemIdSchema.safeParse('mail-thread:a\tb').success).toBe(false)
    expect(mailThreadItemIdSchema.safeParse(`mail-thread:a${high}b`).success).toBe(false)
    expect(
      mailThreadItemIdSchema.safeParse(`mail-thread:a${String.fromCharCode(0x7f)}b`).success,
    ).toBe(false)
    const base = { to: 'a@b.co', subject: 'Re: x' }
    expect(mailReplyResolvedSchema.safeParse({ ...base, inReplyTo: 'a\u0001b' }).success).toBe(
      false,
    )
    expect(mailReplyResolvedSchema.safeParse({ ...base, inReplyTo: `<${high}>` }).success).toBe(
      false,
    )
    expect(
      mailReplyResolvedSchema.safeParse({ ...base, inReplyTo: '<ok@example.com>' }).success,
    ).toBe(true)
  })

  it('refuses to render a To header it cannot validate', () => {
    // pins: no unvalidated header is ever written
    expect(() => renderEml({ to: 'not an address', subject: 's', body: 'b' }, NOW)).toThrow()
    expect(() => renderEml({ to: 'a@b.co', subject: 's', body: 'b' }, NOW)).not.toThrow()
  })

  it('encodes a printable subject that only looks like an RFC 2047 word', () => {
    // pins: the mail client must not decode what the card shows as literal text
    const literal = '=?UTF-8?B?SGVsbG8=?='
    const rendered = renderEml({ to: 'a@b.co', subject: literal, body: 'b' }, NOW)
    const line = rendered.split('\r\n').find((value) => value.startsWith('Subject: ')) as string
    expect(line).not.toBe(`Subject: ${literal}`)
    const word = /=\?UTF-8\?B\?([^?]*)\?=/.exec(line)?.[1] as string
    expect(Buffer.from(word, 'base64').toString('utf8')).toBe(literal)
  })

  it('never overwrites an existing draft with the same name', () => {
    // pins: the 'wx' claim, not a check-then-write race
    const drafts = join(tmp, 'drafts')
    mkdirSync(drafts)
    const frozen = new Date('2026-12-11T12:00:00.000Z')
    const input = { to: 'a@b.co', subject: 'North contract', body: 'Body' }
    const existing = join(
      drafts,
      draftFileName(input.subject, frozen, () => 'aaaa'),
    )
    writeFileSync(existing, 'old draft')
    const saved = saveDraft(drafts, input, frozen, () => 'aaaa')
    expect(saved.path).not.toBe(existing)
    expect(readFileSync(existing, 'utf8')).toBe('old draft')
  })

  it('reads a reply target and a mail store without the drafts folder', async () => {
    // pins: a draft under the data folder never reads back as the thread's mail
    const dataFolder = mkdtempSync(join(tmpdir(), 'nexuus-data-folder-'))
    const drafts = join(dataFolder, 'drafts')
    writeFileSync(
      join(dataFolder, 'one.eml'),
      eml({
        from: 'Priya Sharma <priya@example.com>',
        subject: 'North contract',
        messageId: '<m1@example.com>',
        date: 'Wed, 11 Nov 2026 12:00:00 GMT',
      }),
    )
    saveDraft(drafts, { to: 'x@y.co', subject: 'A saved draft', body: 'Draft body' }, NOW)
    setSetting(db, MAIL_FOLDER_SETTING_KEY, dataFolder)
    db.orm
      .insert(inboxItems)
      .values({
        id: THREAD_ID,
        title: 'North contract',
        body: 'Priya · 1 message',
        source: 'North contract',
        receivedAt: new Date(1_800_000_000_000),
        read: false,
      })
      .run()
    expect(resolveReplyTarget(db, THREAD_ID, {}, drafts)?.to).toBe(
      'Priya Sharma <priya@example.com>',
    )
    const reader = createStoreReader({
      database: db,
      dataSourcePath: () => dataFolder,
      draftsDirectory: drafts,
      env: {},
    })
    const read = await reader({ store: 'mail' } as never)
    expect(read.text).toContain('North contract')
    expect(read.text).not.toContain('A saved draft')
    rmSync(dataFolder, { recursive: true, force: true })
  })
})
