// @vitest-environment node
// Pins #260's copy-and-paste hand off: mail schemas and caps, the strict reply
// schema, the header-only reply target, and the receipted prepare step.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  type ActionPayload,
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
import { type DatabaseHandle, openDatabase } from '../database/database'
import { inboxItems } from '../database/schema'
import { MAIL_FOLDER_SETTING_KEY, setSetting } from '../database/settings-repository'
import { executeMailPrepare, resolveReplyTarget } from './mail-reply'

const THREAD_ID = 'mail-thread:North contract'
const PROPOSAL_ID = '00000000-0000-4000-8000-0000000000aa'
const eml = (from: string, subject: string, messageId: string, date: string, inReplyTo?: string) =>
  [
    `From: ${from}`,
    'To: kanit@example.com',
    `Subject: ${subject}`,
    `Message-ID: ${messageId}`,
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`] : []),
    `Date: ${date}`,
    '',
    'A body that the app never reads.',
  ].join('\r\n')

let tmp: string
let db: DatabaseHandle
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'nexuus-mail-reply-'))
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
const seedItem = (id: string, source: string, read: boolean): void => {
  db.orm
    .insert(inboxItems)
    .values({
      id,
      title: source || '(no subject)',
      body: 'one message',
      source,
      receivedAt: new Date(1_800_000_000_000),
      read,
    })
    .run()
}
const seedThread = (read: boolean): void => seedItem(THREAD_ID, 'North contract', read)
const receipts = (): { proposal_id: string; item_id: string }[] =>
  db.sqlite.prepare('SELECT proposal_id, item_id FROM action_receipts').all() as {
    proposal_id: string
    item_id: string
  }[]
const prepare = (proposalId: string, action: 'mail.send' | 'mail.reply', itemId?: string) =>
  executeMailPrepare(db, {
    proposalId,
    action,
    ...(itemId === undefined ? {} : { itemId }),
    executedAt: new Date(1_800_000_000_000),
  })

describe('mail action schemas', () => {
  it('keeps the field caps at 320, 200, 1000 and a 400 preview', () => {
    expect([MAX_MAIL_TO, MAX_MAIL_SUBJECT, MAX_MAIL_BODY, MAIL_PREVIEW_MAX]).toEqual([
      320, 200, 1000, 400,
    ])
  })

  it('refuses multi-line, control, surrogate, over-cap and address-list fields at the schema', () => {
    const refusedSends = [
      send({ subject: 'one\ntwo' }),
      send({ to: 'a@b.co\r\nBcc: x@y.co' }),
      send({ body: 'x'.repeat(MAX_MAIL_BODY + 1) }),
      send({ subject: 'x'.repeat(MAX_MAIL_SUBJECT + 1) }),
      send({ to: `${'x'.repeat(MAX_MAIL_TO)}@y.co` }),
      { ...send(), extra: true },
      send({ subject: 'ok\u0001' }),
      send({ to: 'a@b.co\u0007' }),
      send({ subject: 'ok\u007f' }),
      send({ body: 'a\u0000b' }),
      send({ body: 'a\u0007b' }),
      send({ body: 'a\ud800b' }),
      send({ subject: 'a\udc00b' }),
      send({ to: 'a\ud800@b.co' }),
      send({ to: 'Alice <a@b.co>, Eve <e@evil.co>' }),
      send({ to: 'a@b.co; c@d.co' }),
      send({ to: 'Alice <a@b.co> trailing' }),
      send({ to: 'ü@example.com' }),
      send({ to: 'a%b@example.com' }),
      send({ to: 'a?b@example.com' }),
      send({ to: 'a@example' }),
      send({ to: '.a@example.com' }),
      send({ to: 'a.@example.com' }),
      send({ to: 'a..b@example.com' }),
      send({ body: 'one\rtwo' }),
      send({ body: `${'a'.repeat(999)}\r\nb` }),
    ]
    for (const payload of refusedSends) {
      expect(actionPayloadSchema.safeParse(payload).success, JSON.stringify(payload)).toBe(false)
    }
    const acceptedSends = [
      send(),
      send({ body: 'one\ntwo\tthree' }),
      send({ body: 'a😀b' }),
      send({ to: "o'brien@example.com" }),
      send({ to: '"Doe, Jane" <jane@example.com>' }),
      send({ to: 'Priya <priya@example.com>' }),
      // The cap counts the normalised body: 998 plus CRLF plus b is 1000.
      send({ body: `${'a'.repeat(998)}\r\nb` }),
    ]
    for (const payload of acceptedSends) {
      expect(actionPayloadSchema.safeParse(payload).success, JSON.stringify(payload)).toBe(true)
    }
  })

  it('accepts a CRLF body as LF', () => {
    const parsed = actionPayloadSchema.safeParse(send({ body: 'one\r\ntwo' }))
    expect(parsed.success).toBe(true)
    if (parsed.success && parsed.data.action === 'mail.send') {
      expect(parsed.data.params.body).toBe('one\ntwo')
    }
  })

  it('refuses an itemId without the mail-thread: prefix, an empty thread key, and one over 4096', () => {
    for (const id of ['mail-thread:', 'welcome', 'some-other-long-item-id-value']) {
      expect(mailThreadItemIdSchema.safeParse(id).success, id).toBe(false)
    }
    expect(mailThreadItemIdSchema.safeParse(THREAD_ID).success).toBe(true)
    expect(mailThreadItemIdSchema.safeParse(`mail-thread:${'x'.repeat(4084)}`).success).toBe(true)
    expect(mailThreadItemIdSchema.safeParse(`mail-thread:${'x'.repeat(4085)}`).success).toBe(false)
    expect(
      actionPayloadSchema.safeParse({ action: 'mail.file', params: { itemId: 'welcome' } }).success,
    ).toBe(false)
  })

  it('refuses a thread id with a control character or a lone surrogate', () => {
    const high = String.fromCharCode(0xd800)
    for (const id of ['mail-thread:a\tb', `mail-thread:a${high}b`, 'mail-thread:a\u007fb']) {
      expect(mailThreadItemIdSchema.safeParse(id).success, JSON.stringify(id)).toBe(false)
    }
  })

  it('refuses a lone surrogate on a runtime without the native check', () => {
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

describe('the resolved reply schema', () => {
  it('allows a 204 character resolved subject, refuses 205, and is strict with no inReplyTo key', () => {
    const cases: [unknown, boolean][] = [
      [{ to: 'a@b.co', subject: `Re: ${'x'.repeat(200)}` }, true],
      [{ to: 'a@b.co', subject: `Re: ${'x'.repeat(201)}` }, false],
      [{ to: 'a@b.co', subject: 'Re: x', inReplyTo: '<ok@example.com>' }, false],
      [{ to: 'a@b.co', subject: 'Re: x', extra: true }, false],
      [{ to: 'a@b.co', subject: 'Re: x' }, true],
    ]
    for (const [value, ok] of cases) {
      expect(mailReplyResolvedSchema.safeParse(value).success, JSON.stringify(value)).toBe(ok)
    }
  })
})

describe('proposal targets', () => {
  it('encodes a send as recipient, subject and body, a reply as thread and body, a file as the thread', () => {
    const cases: [ActionPayload, string][] = [
      [
        { action: 'mail.send', params: { to: 'a@b.co', subject: 's', body: 'b' } },
        JSON.stringify(['a@b.co', 's', 'b']),
      ],
      [
        { action: 'mail.reply', params: { itemId: THREAD_ID, body: 'b' } },
        JSON.stringify([THREAD_ID, 'b']),
      ],
      [{ action: 'mail.file', params: { itemId: THREAD_ID } }, THREAD_ID],
    ]
    for (const [payload, target] of cases) expect(proposalTarget(payload)).toBe(target)
  })

  it('cannot collide two decided targets with a separator inside a value', () => {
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
})

describe('the reply target', () => {
  it('derives the Re: subject and recipient from the newest thread message, headers only', () => {
    const folder = mkdtempSync(join(tmpdir(), 'nexuus-mail-folder-'))
    try {
      writeFileSync(
        join(folder, 'one.eml'),
        eml(
          'Priya Sharma <priya@example.com>',
          'North contract',
          '<m1@example.com>',
          'Wed, 11 Nov 2026 12:00:00 GMT',
        ),
      )
      writeFileSync(
        join(folder, 'two.eml'),
        eml(
          'Dev Merchant <dev@example.com>',
          'Re: North contract',
          '<m2@example.com>',
          'Thu, 12 Nov 2026 12:00:00 GMT',
          '<m1@example.com>',
        ),
      )
      setSetting(db, MAIL_FOLDER_SETTING_KEY, folder)
      seedThread(false)
      const target = resolveReplyTarget(db, THREAD_ID, {})
      expect(target).toEqual({
        to: 'Dev Merchant <dev@example.com>',
        subject: 'Re: North contract',
      })
      expect(target).not.toHaveProperty('inReplyTo')
      expect(resolveReplyTarget(db, 'mail-thread:Elsewhere', {})).toBeNull()
      setSetting(db, MAIL_FOLDER_SETTING_KEY, join(folder, 'missing'))
      expect(resolveReplyTarget(db, THREAD_ID, {})).toBeNull()
      // Only a mail thread line can be answered.
      seedItem('welcome', 'Nexuus', false)
      expect(resolveReplyTarget(db, 'welcome', {})).toBeNull()
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})

describe('executeMailPrepare', () => {
  it('records a send receipt under the literal mail.send item id and refuses a replay', () => {
    expect(prepare(PROPOSAL_ID, 'mail.send')).toBe('executed')
    expect(receipts()).toEqual([{ proposal_id: PROPOSAL_ID, item_id: 'mail.send' }])
    expect(prepare(PROPOSAL_ID, 'mail.send')).toBe('unavailable')
    expect(receipts()).toHaveLength(1)
  })

  it('prepares a reply to a thread whether it is already read or unread', () => {
    const ids = ['00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000b2']
    for (const [index, read] of [true, false].entries()) {
      db.sqlite.prepare('DELETE FROM inbox_items').run()
      seedThread(read)
      const proposalId = ids[index] as string
      expect(prepare(proposalId, 'mail.reply', THREAD_ID)).toBe('executed')
      expect(receipts().filter((row) => row.proposal_id === proposalId)).toEqual([
        { proposal_id: proposalId, item_id: THREAD_ID },
      ])
    }
  })

  it('refuses a reply whose thread is gone or not a mail line, and records no receipt', () => {
    expect(prepare(PROPOSAL_ID, 'mail.reply', THREAD_ID)).toBe('unavailable')
    seedItem('welcome', 'Nexuus', false)
    expect(prepare('00000000-0000-4000-8000-0000000000bb', 'mail.reply', 'welcome')).toBe(
      'unavailable',
    )
    expect(receipts()).toEqual([])
  })

  it('refuses a replayed reply even after the first prepare succeeded', () => {
    seedThread(false)
    expect(prepare(PROPOSAL_ID, 'mail.reply', THREAD_ID)).toBe('executed')
    expect(prepare(PROPOSAL_ID, 'mail.reply', THREAD_ID)).toBe('unavailable')
    expect(receipts()).toHaveLength(1)
  })
})
