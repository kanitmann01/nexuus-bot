// @vitest-environment node
// Pins #260's copy-and-paste hand off: the mail field schemas and caps, the
// reply schema, the header-only reply target, and the receipted prepare step.
// Every test name states the regression it guards.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
import { type DatabaseHandle, openDatabase } from '../database/database'
import { inboxItems } from '../database/schema'
import { MAIL_FOLDER_SETTING_KEY, setSetting } from '../database/settings-repository'
import { executeMailPrepare, resolveReplyTarget } from './mail-reply'

const THREAD_ID = 'mail-thread:North contract'
const PROPOSAL_ID = '00000000-0000-4000-8000-0000000000aa'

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

const seedThread = (read: boolean): void => {
  db.orm
    .insert(inboxItems)
    .values({
      id: THREAD_ID,
      title: 'North contract',
      body: 'Priya · 1 message',
      source: 'North contract',
      receivedAt: new Date(1_800_000_000_000),
      read,
    })
    .run()
}

const receipts = (): { proposal_id: string; item_id: string }[] =>
  db.sqlite.prepare('SELECT proposal_id, item_id FROM action_receipts').all() as {
    proposal_id: string
    item_id: string
  }[]

describe('mail action schemas', () => {
  it('keeps the field caps at 320, 200, 1000 and a 400 preview', () => {
    // pins: the caps the card and the fence share
    expect(MAX_MAIL_TO).toBe(320)
    expect(MAX_MAIL_SUBJECT).toBe(200)
    expect(MAX_MAIL_BODY).toBe(1000)
    expect(MAIL_PREVIEW_MAX).toBe(400)
    expect(MAIL_PREVIEW_MAX).toBeLessThan(MAX_MAIL_BODY)
  })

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
    // pins: exactly one ASCII address, so the card and the copied text agree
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
    // An apostrophe is legal and common.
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

  it('refuses an itemId without the mail-thread: prefix, an empty thread key, and one over 4096', () => {
    // pins: only a mail-owned line can be addressed, and the prefix alone is no id
    expect(mailThreadItemIdSchema.safeParse(THREAD_ID).success).toBe(true)
    expect(mailThreadItemIdSchema.safeParse('mail-thread:').success).toBe(false)
    expect(mailThreadItemIdSchema.safeParse('welcome').success).toBe(false)
    // Long enough to pass a length check: only the prefix itself can refuse it.
    expect(mailThreadItemIdSchema.safeParse('some-other-long-item-id-value').success).toBe(false)
    expect(mailThreadItemIdSchema.safeParse(`mail-thread:${'x'.repeat(4084)}`).success).toBe(true)
    expect(mailThreadItemIdSchema.safeParse(`mail-thread:${'x'.repeat(4085)}`).success).toBe(false)
    expect(
      actionPayloadSchema.safeParse({
        action: 'mail.file',
        params: { itemId: 'welcome' },
      }).success,
    ).toBe(false)
  })

  it('refuses a thread id with a control character or a lone surrogate', () => {
    // pins: the thread id is header-like text under the same rule
    const high = String.fromCharCode(0xd800)
    expect(mailThreadItemIdSchema.safeParse('mail-thread:a\tb').success).toBe(false)
    expect(mailThreadItemIdSchema.safeParse(`mail-thread:a${high}b`).success).toBe(false)
    expect(
      mailThreadItemIdSchema.safeParse(`mail-thread:a${String.fromCharCode(0x7f)}b`).success,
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

describe('the resolved reply schema', () => {
  it('allows a 204 character resolved subject and refuses 205', () => {
    // pins: 'Re: ' plus a 200 character thread subject is legal
    expect(
      mailReplyResolvedSchema.safeParse({ to: 'a@b.co', subject: `Re: ${'x'.repeat(200)}` })
        .success,
    ).toBe(true)
    expect(
      mailReplyResolvedSchema.safeParse({ to: 'a@b.co', subject: `Re: ${'x'.repeat(201)}` })
        .success,
    ).toBe(false)
  })

  it('is strict and carries no inReplyTo key', () => {
    // pins: the resolved target is only a recipient and a subject
    expect(
      mailReplyResolvedSchema.safeParse({
        to: 'a@b.co',
        subject: 'Re: x',
        inReplyTo: '<ok@example.com>',
      }).success,
    ).toBe(false)
    expect(
      mailReplyResolvedSchema.safeParse({ to: 'a@b.co', subject: 'Re: x', extra: true }).success,
    ).toBe(false)
    expect(mailReplyResolvedSchema.safeParse({ to: 'a@b.co', subject: 'Re: x' }).success).toBe(true)
  })
})

describe('proposal targets', () => {
  it('encodes a send as recipient, subject and body, a reply as thread and body, a file as the thread', () => {
    // pins: a dismissed target blocks only an identical one
    expect(
      proposalTarget({
        action: 'mail.send',
        params: { to: 'a@b.co', subject: 's', body: 'b' },
      }),
    ).toBe(JSON.stringify(['a@b.co', 's', 'b']))
    expect(proposalTarget({ action: 'mail.reply', params: { itemId: THREAD_ID, body: 'b' } })).toBe(
      JSON.stringify([THREAD_ID, 'b']),
    )
    expect(proposalTarget({ action: 'mail.file', params: { itemId: THREAD_ID } })).toBe(THREAD_ID)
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
})

describe('the reply target', () => {
  it('derives the Re: subject and recipient from the newest thread message, headers only', () => {
    // pins: the newest message of the thread wins, and Re: is added exactly once
    const folder = mkdtempSync(join(tmpdir(), 'nexuus-mail-folder-'))
    try {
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
      seedThread(false)
      const target = resolveReplyTarget(db, THREAD_ID, {})
      expect(target).toEqual({
        to: 'Dev Merchant <dev@example.com>',
        subject: 'Re: North contract',
      })
      expect(target).not.toHaveProperty('inReplyTo')
      // A missing item or a folder that cannot be read gives no target, never a throw.
      expect(resolveReplyTarget(db, 'mail-thread:Elsewhere', {})).toBeNull()
      setSetting(db, MAIL_FOLDER_SETTING_KEY, join(folder, 'missing'))
      expect(resolveReplyTarget(db, THREAD_ID, {})).toBeNull()
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('returns null for a non-mail inbox item', () => {
    // pins: only a mail thread line can be answered
    db.orm
      .insert(inboxItems)
      .values({
        id: 'welcome',
        title: 'Welcome',
        body: 'body',
        source: 'Nexuus',
        receivedAt: new Date(1_800_000_000_000),
        read: false,
      })
      .run()
    expect(resolveReplyTarget(db, 'welcome', {})).toBeNull()
  })
})

describe('executeMailPrepare', () => {
  it('records a send receipt under the literal mail.send item id and refuses a replay', () => {
    // pins: one receipt per proposal, and a second prepare is unavailable
    const receipt = {
      proposalId: PROPOSAL_ID,
      action: 'mail.send' as const,
      executedAt: new Date(1_800_000_000_000),
    }
    expect(executeMailPrepare(db, receipt)).toBe('executed')
    expect(receipts()).toEqual([{ proposal_id: PROPOSAL_ID, item_id: 'mail.send' }])
    expect(executeMailPrepare(db, receipt)).toBe('unavailable')
    expect(receipts()).toHaveLength(1)
  })

  it('prepares a reply to an already-read thread and records the thread id', () => {
    // pins: existence, not unread, is what a reply needs
    seedThread(true)
    expect(
      executeMailPrepare(db, {
        proposalId: PROPOSAL_ID,
        action: 'mail.reply',
        itemId: THREAD_ID,
        executedAt: new Date(),
      }),
    ).toBe('executed')
    expect(receipts()).toEqual([{ proposal_id: PROPOSAL_ID, item_id: THREAD_ID }])
  })

  it('prepares a reply to an unread thread', () => {
    seedThread(false)
    expect(
      executeMailPrepare(db, {
        proposalId: PROPOSAL_ID,
        action: 'mail.reply',
        itemId: THREAD_ID,
        executedAt: new Date(),
      }),
    ).toBe('executed')
    expect(receipts()).toEqual([{ proposal_id: PROPOSAL_ID, item_id: THREAD_ID }])
  })

  it('refuses a reply whose thread is gone and records no receipt', () => {
    // pins: a missing thread rolls the whole transaction back
    expect(
      executeMailPrepare(db, {
        proposalId: PROPOSAL_ID,
        action: 'mail.reply',
        itemId: THREAD_ID,
        executedAt: new Date(),
      }),
    ).toBe('unavailable')
    expect(receipts()).toEqual([])
  })

  it('refuses a reply addressed to a non-mail item and records no receipt', () => {
    // pins: the mail-thread prefix on the stored row is required too
    db.orm
      .insert(inboxItems)
      .values({
        id: 'welcome',
        title: 'Welcome',
        body: 'body',
        source: 'Nexuus',
        receivedAt: new Date(1_800_000_000_000),
        read: false,
      })
      .run()
    expect(
      executeMailPrepare(db, {
        proposalId: PROPOSAL_ID,
        action: 'mail.reply',
        itemId: 'welcome',
        executedAt: new Date(),
      }),
    ).toBe('unavailable')
    expect(receipts()).toEqual([])
  })

  it('refuses a replayed reply even after the first prepare succeeded', () => {
    seedThread(false)
    const receipt = {
      proposalId: PROPOSAL_ID,
      action: 'mail.reply' as const,
      itemId: THREAD_ID,
      executedAt: new Date(),
    }
    expect(executeMailPrepare(db, receipt)).toBe('executed')
    expect(executeMailPrepare(db, receipt)).toBe('unavailable')
    expect(receipts()).toHaveLength(1)
  })
})
