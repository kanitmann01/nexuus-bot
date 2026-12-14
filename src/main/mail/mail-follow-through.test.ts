// @vitest-environment node
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createActivityRecorder, hashedThreadId } from '../activity/activity-store'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { listInboxItems } from '../database/inbox-repository'
import {
  MAIL_FOLDER_SETTING_KEY,
  MAIL_SELF_ADDRESS_SETTING_KEY,
  setSetting,
} from '../database/settings-repository'
import { createInboxCardsApi } from '../inbox/inbox-card-service'
import { createMailCardFiler, createMailCardHandlers } from './mail-card-handlers'
import {
  localDayKey,
  mailDigestDedupeKey,
  mailFollowUpDedupeKey,
  normalizeMailSelfAddress,
  senderAddress,
} from './mail-follow-through'
import { handled } from './mail-store'
import { MailWatch, mailThreadItemId } from './mail-watch'

const SENTINEL = 'SECRET-BODY-SENTINEL-281'
const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = new Date(2026, 10, 11, 12, 0, 0).getTime()

const directories: string[] = []
const handles: DatabaseHandle[] = []

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

interface EmlSpec {
  readonly from: string
  readonly subject: string
  readonly id: string
  readonly dateMs: number
  readonly inReplyTo?: string | undefined
}

const eml = (spec: EmlSpec): string =>
  [
    `From: ${spec.from}`,
    'To: someone@example.com',
    `Subject: ${spec.subject}`,
    `Message-ID: <${spec.id}>`,
    ...(spec.inReplyTo ? [`In-Reply-To: <${spec.inReplyTo}>`] : []),
    `Date: ${new Date(spec.dateMs).toUTCString()}`,
    '',
    SENTINEL,
    '',
  ].join('\n')

interface Desk {
  readonly database: DatabaseHandle
  readonly data: string
  readonly mail: string
  readonly now: { v: number }
  readonly sourcePath: { v: string }
  watch: MailWatch
  readonly cards: ReturnType<typeof createInboxCardsApi>
  write(name: string, text: string): void
  setSelf(address: string): void
  makeWatch(): MailWatch
  poll(): Promise<void>
}

const freshDesk = (): Desk => {
  const data = mkdtempSync(join(tmpdir(), 'nexuus-mail-follow-'))
  directories.push(data)
  const mail = join(data, 'mail')
  mkdirSync(mail, { recursive: true })
  const database = openDatabase(join(data, 'app'))
  handles.push(database)
  const now = { v: NOW }
  const sourcePath = { v: join(data, 'real-source') }
  setSetting(database, MAIL_FOLDER_SETTING_KEY, mail)
  const activity = createActivityRecorder({ database })
  let watchRef: MailWatch
  const handlers = createMailCardHandlers((thread) => watchRef.markThreadHandled(thread))
  const cards = createInboxCardsApi(database, {
    activity,
    handlers,
    now: () => new Date(now.v),
  })
  const filer = createMailCardFiler(cards)
  const desk: Desk = {
    database,
    data,
    mail,
    now,
    sourcePath,
    watch: undefined as unknown as MailWatch,
    cards,
    write: (name, text) => writeFileSync(join(mail, name), text, 'utf8'),
    setSelf: (address) => setSetting(database, MAIL_SELF_ADDRESS_SETTING_KEY, address),
    makeWatch: () => {
      watchRef = new MailWatch({
        database,
        dataDirectory: data,
        clock: () => now.v,
        folderFallback: null,
        env: {},
        activity,
        fileMailCards: filer,
        dataSourcePath: () => sourcePath.v,
      })
      desk.watch = watchRef
      return watchRef
    },
    poll: async () => {
      await desk.watch.poll()
    },
  }
  desk.makeWatch()
  return desk
}

type Row = Record<string, unknown>

const rowsOf = (database: DatabaseHandle, sql: string, ...args: unknown[]): Row[] =>
  database.sqlite.prepare(sql).all(...args) as Row[]

const cardRows = (database: DatabaseHandle, kind: string): Row[] =>
  rowsOf(database, 'SELECT * FROM inbox_cards WHERE kind = ? ORDER BY created_at, id', kind)

const handledActivity = (database: DatabaseHandle): Row[] =>
  rowsOf(database, "SELECT * FROM activity_events WHERE kind = 'Mail' AND action = 'handled'")

const writeActiveThreads = (desk: Desk): void => {
  desk.write(
    'a1.eml',
    eml({
      from: 'Priya <priya@example.com>',
      subject: 'Alpha thread',
      id: 'a1@x',
      dateMs: NOW - 2 * HOUR,
    }),
  )
  desk.write(
    'a2.eml',
    eml({
      from: 'Priya <priya@example.com>',
      subject: 'Re: Alpha thread',
      id: 'a2@x',
      dateMs: NOW - HOUR,
      inReplyTo: 'a1@x',
    }),
  )
  desk.write(
    'b1.eml',
    eml({
      from: 'Omar <omar@example.com>',
      subject: 'Beta thread',
      id: 'b1@x',
      dateMs: NOW - 3 * HOUR,
    }),
  )
  desk.write(
    'c1.eml',
    eml({
      from: 'Priya <priya@example.com>',
      subject: 'Old thread',
      id: 'c1@x',
      dateMs: NOW - 30 * HOUR,
    }),
  )
}

/** A desk whose waiting thread qualifies for a follow-up once the gate opens. */
const followUpDesk = (): Desk => {
  const desk = freshDesk()
  desk.write(
    'w1.eml',
    eml({
      from: 'Priya <priya@example.com>',
      subject: 'Waiting thread',
      id: 'w1@x',
      dateMs: NOW - 3 * DAY,
    }),
  )
  desk.write(
    's1.eml',
    eml({
      from: 'Jane <jane@example.com>',
      subject: 'Sent copy',
      id: 's1@x',
      dateMs: NOW - 5 * HOUR,
    }),
  )
  return desk
}

describe('mail follow-through pure helpers', () => {
  it('normalizes self addresses through angle brackets, trim and case', () => {
    expect(normalizeMailSelfAddress('  Jane Doe <JANE@Example.COM> ')).toBe('jane@example.com')
    expect(normalizeMailSelfAddress('JANE@example.com')).toBe('jane@example.com')
    expect(normalizeMailSelfAddress('')).toBe('')
    expect(senderAddress('Bob <Bob@X.io>')).toBe('bob@x.io')
    expect(senderAddress('plain@x.io')).toBe('plain@x.io')
  })

  it('hashes dedupe thread keys so no subject text rides in a key', () => {
    const digest = mailDigestDedupeKey('2026-11-11', ['Beta thread', 'Alpha thread'])
    expect(digest).toMatch(/^mail:digest:2026-11-11:[0-9a-f]{64}$/)
    expect(digest).not.toContain('Alpha')
    // Set order does not mint a second key.
    expect(mailDigestDedupeKey('2026-11-11', ['Alpha thread', 'Beta thread'])).toBe(digest)
    expect(mailDigestDedupeKey('2026-11-12', ['Alpha thread', 'Beta thread'])).not.toBe(digest)
    const followUp = mailFollowUpDedupeKey('Waiting thread')
    expect(followUp).toMatch(/^mail:followup:[0-9a-f]{64}$/)
    expect(followUp).not.toContain('Waiting')
  })

  it('names the local day of the injectable clock', () => {
    expect(localDayKey(NOW)).toBe('2026-11-11')
  })
})

describe('mail digest cards through MailWatch', () => {
  it('files exactly one bounded digest for the 24h set, snooze and repoll included, sentinel nowhere', async () => {
    const desk = freshDesk()
    writeActiveThreads(desk)
    await desk.poll()

    const digests = cardRows(desk.database, 'mail_digest')
    expect(digests).toHaveLength(1)
    const digest = digests[0] as Row
    expect(digest.title).toContain('2 threads')
    expect(digest.action_label).toBe('Got it')
    const body = String(digest.body)
    const lines = body.split('\n')
    expect(lines).toHaveLength(2)
    expect(lines.join('\n')).toContain('Alpha thread')
    expect(lines.join('\n')).toContain('2 messages')
    expect(lines.join('\n')).toContain('1h ago')
    expect(lines.join('\n')).toContain('Beta thread')
    expect(body).not.toContain('Old thread')
    expect(String(digest.dedupe_key)).toMatch(/^mail:digest:2026-11-11:[0-9a-f]{64}$/)

    desk.cards.snooze(String(digest.id), 'hour')
    await desk.poll()
    await desk.poll()
    expect(cardRows(desk.database, 'mail_digest')).toHaveLength(1)

    const serialized = JSON.stringify({
      cards: rowsOf(desk.database, 'SELECT * FROM inbox_cards'),
      inbox: listInboxItems(desk.database),
      activity: rowsOf(desk.database, 'SELECT * FROM activity_events'),
      status: existsSync(join(desk.data, 'mail-status.json'))
        ? readFileSync(join(desk.data, 'mail-status.json'), 'utf8')
        : '',
    })
    expect(serialized).not.toContain(SENTINEL)
    const activityOnly = JSON.stringify(rowsOf(desk.database, 'SELECT * FROM activity_events'))
    expect(activityOnly).not.toContain('Alpha thread')
    expect(activityOnly).not.toContain('priya@example.com')
    const statusText = readFileSync(join(desk.data, 'mail-status.json'), 'utf8')
    expect(statusText).not.toContain('Alpha thread')
  })

  it('dismiss suppresses the set for the day and a changed set files a new digest', async () => {
    const desk = freshDesk()
    writeActiveThreads(desk)
    await desk.poll()
    const [first] = cardRows(desk.database, 'mail_digest')
    expect(desk.cards.dismiss(String((first as Row).id)).outcome).toBe('decided')

    await desk.poll()
    expect(cardRows(desk.database, 'mail_digest')).toHaveLength(1)

    desk.write(
      'd1.eml',
      eml({
        from: 'Omar <omar@example.com>',
        subject: 'Delta thread',
        id: 'd1@x',
        dateMs: NOW - 10 * 60_000,
      }),
    )
    await desk.poll()
    const digests = cardRows(desk.database, 'mail_digest')
    expect(digests).toHaveLength(2)
    const waiting = desk.cards.list().waiting.filter((card) => card.kind === 'mail_digest')
    expect(waiting).toHaveLength(1)
    expect(waiting[0]?.title).toContain('3 threads')
    expect(waiting[0]?.body).toContain('Delta thread')

    await desk.poll()
    expect(cardRows(desk.database, 'mail_digest')).toHaveLength(2)
  })

  it('accepted digest suppresses the same set that day (no refile loop)', async () => {
    const desk = freshDesk()
    writeActiveThreads(desk)
    await desk.poll()
    const [first] = cardRows(desk.database, 'mail_digest') as Row[]
    expect(desk.cards.accept(String(first?.id)).outcome).toBe('decided')
    await desk.poll()
    await desk.poll()
    expect(cardRows(desk.database, 'mail_digest')).toHaveLength(1)
    expect(desk.cards.list().waiting.filter((card) => card.kind === 'mail_digest')).toHaveLength(0)
  })

  it('handled threads are excluded from the digest set', async () => {
    const desk = freshDesk()
    writeActiveThreads(desk)
    expect(desk.watch.markThreadHandled('Alpha thread')).toBe(true)
    await desk.poll()
    const digests = cardRows(desk.database, 'mail_digest')
    expect(digests).toHaveLength(1)
    const body = String((digests[0] as Row).body)
    expect(body).not.toContain('Alpha thread')
    expect(body).toContain('Beta thread')
    expect(String((digests[0] as Row).title)).toContain('1 thread ')
  })
})

describe('waiting-on-you follow-up cards through MailWatch', () => {
  it('stays off with no self address, then with self but no observed outbound, then files once', async () => {
    const desk = freshDesk()
    desk.write(
      'w1.eml',
      eml({
        from: 'Priya <priya@example.com>',
        subject: 'Waiting thread',
        id: 'w1@x',
        dateMs: NOW - 3 * DAY,
      }),
    )

    await desk.poll()
    expect(desk.watch.followUpState()).toEqual({ selfAddress: '', observedOutbound: false })
    expect(cardRows(desk.database, 'mail_follow_up')).toHaveLength(0)

    desk.setSelf('jane@example.com')
    await desk.poll()
    expect(desk.watch.followUpState().observedOutbound).toBe(false)
    expect(cardRows(desk.database, 'mail_follow_up')).toHaveLength(0)

    desk.write(
      's1.eml',
      eml({
        from: 'Jane <jane@example.com>',
        subject: 'Sent copy',
        id: 's1@x',
        dateMs: NOW - 5 * HOUR,
      }),
    )
    await desk.poll()
    expect(desk.watch.followUpState().observedOutbound).toBe(true)
    const followUps = cardRows(desk.database, 'mail_follow_up')
    expect(followUps).toHaveLength(1)
    expect(String((followUps[0] as Row).title)).toContain('Waiting thread')
    expect(String((followUps[0] as Row).body)).toContain('Priya')
    expect(String((followUps[0] as Row).dedupe_key)).toMatch(/^mail:followup:[0-9a-f]{64}$/)

    await desk.poll()
    expect(cardRows(desk.database, 'mail_follow_up')).toHaveLength(1)
  })

  it('normalizes the stored self address and spares threads whose latest message is the owner\u2019s', async () => {
    const desk = freshDesk()
    desk.setSelf('  Jane Doe <JANE@Example.COM> ')
    desk.write(
      'w1.eml',
      eml({
        from: 'Priya <priya@example.com>',
        subject: 'Waiting thread',
        id: 'w1@x',
        dateMs: NOW - 3 * DAY,
      }),
    )
    desk.write(
      'a1.eml',
      eml({
        from: 'Omar <omar@example.com>',
        subject: 'Answered thread',
        id: 'a1@x',
        dateMs: NOW - 3 * DAY,
      }),
    )
    desk.write(
      'a2.eml',
      eml({
        from: 'jane@example.com',
        subject: 'Re: Answered thread',
        id: 'a2@x',
        dateMs: NOW - DAY,
        inReplyTo: 'a1@x',
      }),
    )
    await desk.poll()
    const followUps = cardRows(desk.database, 'mail_follow_up')
    expect(followUps).toHaveLength(1)
    expect(String((followUps[0] as Row).title)).toContain('Waiting thread')
    expect(String((followUps[0] as Row).title)).not.toContain('Answered')
  })

  it('files nothing at exactly 2 days and files just past the boundary', async () => {
    const desk = freshDesk()
    desk.setSelf('jane@example.com')
    desk.write(
      's1.eml',
      eml({
        from: 'Jane <jane@example.com>',
        subject: 'Sent copy',
        id: 's1@x',
        dateMs: NOW - HOUR,
      }),
    )
    desk.write(
      'w1.eml',
      eml({
        from: 'Priya <priya@example.com>',
        subject: 'Waiting thread',
        id: 'w1@x',
        dateMs: NOW - 2 * DAY,
      }),
    )
    await desk.poll()
    expect(cardRows(desk.database, 'mail_follow_up')).toHaveLength(0)

    desk.now.v = NOW + 2_000
    await desk.poll()
    expect(cardRows(desk.database, 'mail_follow_up')).toHaveLength(1)
  })

  it('accept marks handled, retires the inbox line, records one hashed row, and survives restart', async () => {
    const desk = followUpDesk()
    desk.setSelf('jane@example.com')
    await desk.poll()
    const [followUp] = cardRows(desk.database, 'mail_follow_up') as Row[]
    expect(followUp).toBeDefined()
    expect(
      listInboxItems(desk.database).some((item) => item.id === mailThreadItemId('Waiting thread')),
    ).toBe(true)

    expect(desk.cards.accept(String(followUp?.id)).outcome).toBe('decided')
    expect(handled(desk.database).has('Waiting thread')).toBe(true)
    expect(
      listInboxItems(desk.database).some((item) => item.id === mailThreadItemId('Waiting thread')),
    ).toBe(false)
    const handledRows = handledActivity(desk.database)
    expect(handledRows).toHaveLength(1)
    expect(handledRows[0]?.target).toBe(hashedThreadId('Waiting thread'))
    expect(JSON.stringify(handledRows)).not.toContain('Waiting thread')

    await desk.poll()
    expect(cardRows(desk.database, 'mail_follow_up')).toHaveLength(1)

    // Restart: a fresh watch over the same store files nothing new.
    desk.makeWatch()
    await desk.poll()
    expect(cardRows(desk.database, 'mail_follow_up')).toHaveLength(1)
    expect(
      listInboxItems(desk.database).some((item) => item.id === mailThreadItemId('Waiting thread')),
    ).toBe(false)
    expect(handledActivity(desk.database)).toHaveLength(1)
    // The decision trail holds one Decision for the press, no subject anywhere.
    const decisions = rowsOf(desk.database, "SELECT * FROM activity_events WHERE kind = 'Decision'")
    expect(JSON.stringify(decisions)).not.toContain(SENTINEL)
    expect(JSON.stringify(rowsOf(desk.database, 'SELECT * FROM activity_events'))).not.toContain(
      SENTINEL,
    )
  })

  it('dismiss marks handled and retires the inbox line too', async () => {
    const desk = followUpDesk()
    desk.setSelf('jane@example.com')
    await desk.poll()
    const [followUp] = cardRows(desk.database, 'mail_follow_up') as Row[]
    expect(desk.cards.dismiss(String(followUp?.id)).outcome).toBe('decided')
    expect(handled(desk.database).has('Waiting thread')).toBe(true)
    expect(
      listInboxItems(desk.database).some((item) => item.id === mailThreadItemId('Waiting thread')),
    ).toBe(false)
    expect(handledActivity(desk.database)).toHaveLength(1)
    await desk.poll()
    expect(cardRows(desk.database, 'mail_follow_up')).toHaveLength(1)
  })

  it('any-status dedupe is the backstop when the handled marker write was missed', async () => {
    const desk = followUpDesk()
    desk.setSelf('jane@example.com')
    await desk.poll()
    const [followUp] = cardRows(desk.database, 'mail_follow_up') as Row[]
    expect(desk.cards.dismiss(String(followUp?.id)).outcome).toBe('decided')
    desk.database.sqlite
      .prepare('DELETE FROM mail_handled_threads WHERE thread = ?')
      .run('Waiting thread')
    expect(handled(desk.database).has('Waiting thread')).toBe(false)
    await desk.poll()
    expect(cardRows(desk.database, 'mail_follow_up')).toHaveLength(1)
  })

  it('a refused before-effect leaves the follow-up card waiting', async () => {
    const desk = freshDesk()
    const refusing = createInboxCardsApi(desk.database, {
      handlers: createMailCardHandlers(() => false),
      now: () => new Date(NOW),
    })
    const added = refusing.add({
      kind: 'mail_follow_up',
      origin: 'mail',
      title: 'Waiting on you: Waiting thread',
      body: 'Waiting thread',
      actionLabel: 'Handled',
      dedupeKey: mailFollowUpDedupeKey('Waiting thread'),
      meta: { thread: 'Waiting thread' },
    })
    expect(added.outcome).toBe('added')
    if (added.outcome !== 'added') throw new Error('expected the seed card to be added')
    const dismissed = refusing.dismiss(added.card.id)
    expect(dismissed.outcome).toBe('refused')
    expect(refusing.list().waiting.map((card) => card.id)).toContain(added.card.id)
    const accepted = refusing.accept(added.card.id)
    expect(accepted.outcome).toBe('refused')
    expect(refusing.list().waiting.map((card) => card.id)).toContain(added.card.id)
  })
})

describe('sample suppression', () => {
  it('files no digest or follow-up cards while the sample desk is the data source', async () => {
    const desk = followUpDesk()
    desk.setSelf('jane@example.com')
    writeActiveThreads(desk)
    const samplePath = join(desk.data, 'sample-source')
    desk.sourcePath.v = samplePath
    setSetting(desk.database, 'sample_data', '1')
    setSetting(desk.database, 'sample_source_path', samplePath)

    await desk.poll()
    expect(cardRows(desk.database, 'mail_digest')).toHaveLength(0)
    expect(cardRows(desk.database, 'mail_follow_up')).toHaveLength(0)
    // Ordinary mail lines still file; only the follow-through cards are held.
    expect(listInboxItems(desk.database).length).toBeGreaterThan(0)

    setSetting(desk.database, 'sample_data', '0')
    await desk.poll()
    expect(cardRows(desk.database, 'mail_digest')).toHaveLength(1)
    expect(cardRows(desk.database, 'mail_follow_up')).toHaveLength(1)
  })
})

describe('bundled flow package', () => {
  it('exports incoming and Sent Items flows into the same folder in the same format', () => {
    const pkg = join(process.cwd(), 'resources', 'power-automate', 'nexuus-email-flow', 'package')
    const flowsManifest = JSON.parse(
      readFileSync(join(pkg, 'Microsoft.Flow', 'flows', 'manifest.json'), 'utf8'),
    ) as { flowAssets: { assetPaths: string[] } }
    expect(flowsManifest.flowAssets.assetPaths).toHaveLength(2)

    const folderPaths: string[] = []
    const writeFolders: string[] = []
    for (const assetPath of flowsManifest.flowAssets.assetPaths) {
      const definition = JSON.parse(
        readFileSync(join(pkg, 'Microsoft.Flow', 'flows', assetPath, 'definition.json'), 'utf8'),
      ) as {
        properties: {
          definition: {
            triggers: Record<string, { inputs: { parameters: { folderPath: string } } }>
            actions: Record<string, { inputs: { parameters: { folderPath: string } } }>
          }
        }
      }
      const trigger = Object.values(definition.properties.definition.triggers)[0]
      folderPaths.push(trigger?.inputs.parameters.folderPath ?? '')
      const createFile = definition.properties.definition.actions.Create_file
      writeFolders.push(createFile?.inputs.parameters.folderPath ?? '')
    }
    expect(folderPaths.sort()).toEqual(['Inbox', 'SentItems'])
    expect(writeFolders).toEqual(['/Nexuus Mail', '/Nexuus Mail'])

    const zipPath = join(process.cwd(), 'resources', 'power-automate', 'nexuus-mail-flow.zip')
    expect(statSync(zipPath).size).toBeGreaterThan(0)

    const setup = readFileSync(
      join(process.cwd(), 'resources', 'power-automate', 'nexuus-email-flow', 'SETUP.md'),
      'utf8',
    )
    expect(setup).toContain('SentItems')
    expect(setup).toContain('both flows')
  })

  it('every bundled flow JSON parses', () => {
    const pkg = join(process.cwd(), 'resources', 'power-automate', 'nexuus-email-flow', 'package')
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
      )
    const jsonFiles = walk(pkg).filter((file) => file.endsWith('.json'))
    expect(jsonFiles.length).toBeGreaterThanOrEqual(8)
    for (const file of jsonFiles) {
      expect(() => JSON.parse(readFileSync(file, 'utf8')), file).not.toThrow()
    }
  })
})

describe('module hygiene', () => {
  it('new mail follow-through modules import no model code', () => {
    for (const file of ['mail-follow-through.ts', 'mail-card-handlers.ts']) {
      const text = readFileSync(join(__dirname, file), 'utf8')
      expect(/^\s*import[^\n]*\bmodel\b/m.test(text), file).toBe(false)
    }
  })
})
