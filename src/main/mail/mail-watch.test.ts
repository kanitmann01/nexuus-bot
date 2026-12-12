// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { listInboxItems } from '../database/inbox-repository'
import { getSetting, MAIL_FOLDER_SETTING_KEY, setSetting } from '../database/settings-repository'
import { handled } from './mail-store'
import { MailWatch, mailThreadItemId } from './mail-watch'

const directories: string[] = []
const handles: DatabaseHandle[] = []

const fresh = (): { database: DatabaseHandle; data: string; mail: string } => {
  const data = mkdtempSync(join(tmpdir(), 'nexuus-mail-watch-'))
  directories.push(data)
  const mail = join(data, 'mail')
  const database = openDatabase(join(data, 'app'))
  handles.push(database)
  return { database, data, mail }
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const eml = (
  subject: string,
  id: string,
  extra = '',
  date = 'Wed, 11 Nov 2026 12:00:00 GMT',
): string =>
  `From: Priya <priya@example.com>\nSubject: ${subject}\nMessage-ID: <${id}>\nDate: ${date}\n${extra}\nSECRET-BODY\n`

const watch = (database: DatabaseHandle, data: string, clock = 1_000): MailWatch =>
  new MailWatch({
    database,
    dataDirectory: data,
    clock: () => clock,
    folderFallback: null,
    env: {},
  })

const first = <T>(items: T[]): T => {
  const item = items[0]
  if (item === undefined) throw new Error('expected at least one item')
  return item
}

describe('mail watch', () => {
  it('never ingests the drafts folder when the mail folder is its parent', async () => {
    // pins: saved drafts under the data folder never come back as mail
    const { database, data } = fresh()
    const drafts = join(data, 'drafts')
    mkdirSync(drafts, { recursive: true })
    writeFileSync(join(drafts, 'draft.eml'), eml('A saved draft', 'd@x'))
    const watcher = new MailWatch({
      database,
      dataDirectory: data,
      clock: () => 1_000,
      folderFallback: null,
      env: {},
      excludeDirectory: drafts,
    })
    const status = await watcher.setFolder(data)
    expect(status.messages).toBe(0)
    expect(listInboxItems(database)).toEqual([])
  })

  it('reports unconfigured and files nothing without a folder', async () => {
    const { database, data } = fresh()
    const status = await watch(database, data).poll()
    expect(status.state).toBe('unconfigured')
    expect(listInboxItems(database)).toEqual([])
  })

  it('files one inbox line per thread and updates it in place', async () => {
    const { database, data, mail } = fresh()
    mkdirSync(mail, { recursive: true })
    writeFileSync(join(mail, 'a.eml'), eml('North contract', '1@x'))
    const watcher = await watch(database, data).setFolder(mail)
    expect(watcher.state).toBe('watching')
    expect(watcher.messages).toBe(1)
    expect(watcher.filed).toBe(1)

    const item = first(listInboxItems(database))
    expect(item).toMatchObject({
      id: mailThreadItemId('North contract'),
      title: 'North contract',
      source: 'North contract',
      read: false,
    })
    expect(item.body).toBe('Priya <priya@example.com> · 1 message')

    writeFileSync(
      join(mail, 'b.eml'),
      eml('Re: North contract', '2@x', 'In-Reply-To: <1@x>\n', 'Wed, 11 Nov 2026 13:00:00 GMT'),
    )
    const second = await watch(database, data).poll()
    expect(second.filed).toBe(1)
    const items = listInboxItems(database)
    expect(items).toHaveLength(1)
    expect(first(items).body).toBe('Priya <priya@example.com> · 2 messages')
    expect(first(items).receivedAt).toBe(Date.parse('Wed, 11 Nov 2026 13:00:00 GMT'))
  })

  it('never reopens a read line and skips handled threads', async () => {
    const { database, data, mail } = fresh()
    mkdirSync(mail, { recursive: true })
    writeFileSync(join(mail, 'a.eml'), eml('North contract', '1@x'))
    const watcher = watch(database, data)
    await watcher.setFolder(mail)
    const item = first(listInboxItems(database))
    database.sqlite.prepare('UPDATE inbox_items SET read = 1 WHERE id = ?').run(item.id)

    writeFileSync(
      join(mail, 'b.eml'),
      eml('North contract', '2@x', 'In-Reply-To: <1@x>\n', 'Wed, 11 Nov 2026 14:00:00 GMT'),
    )
    await watcher.poll()
    expect(first(listInboxItems(database)).read).toBe(true)

    expect(watcher.markHandled(item.id)).toBe(true)
    expect(handled(database).has('North contract')).toBe(true)
    expect(listInboxItems(database)).toEqual([])
    writeFileSync(
      join(mail, 'c.eml'),
      eml('North contract', '3@x', 'In-Reply-To: <1@x>\n', 'Wed, 11 Nov 2026 15:00:00 GMT'),
    )
    await watcher.poll()
    expect(listInboxItems(database)).toEqual([])
  })

  it('returns a typed error state for an unreadable folder and keeps it', async () => {
    const { database, data } = fresh()
    setSetting(database, MAIL_FOLDER_SETTING_KEY, join(data, 'absent'))
    const status = await watch(database, data).poll()
    expect(status.state).toBe('error')
    expect(status.lastError).toMatch(/can't find your mail folder/)
    expect(getSetting(database, MAIL_FOLDER_SETTING_KEY)).not.toBeNull()
  })

  it('shares one pass between concurrent callers', async () => {
    const { database, data, mail } = fresh()
    mkdirSync(mail, { recursive: true })
    writeFileSync(join(mail, 'a.eml'), eml('North contract', '1@x'))
    setSetting(database, MAIL_FOLDER_SETTING_KEY, mail)
    const watcher = watch(database, data)
    const first = watcher.poll()
    const second = watcher.poll()
    expect(first).toBe(second)
    await first
    expect(watcher.poll()).not.toBe(first)
  })

  it('prunes a mail line whose thread left the folder', async () => {
    const { database, data, mail } = fresh()
    mkdirSync(mail, { recursive: true })
    writeFileSync(join(mail, 'a.eml'), eml('North contract', '1@x'))
    writeFileSync(join(mail, 'b.eml'), eml('Other thread', '2@x'))
    const watcher = watch(database, data)
    await watcher.setFolder(mail)
    expect(listInboxItems(database)).toHaveLength(2)

    unlinkSync(join(mail, 'b.eml'))
    await watcher.poll()
    expect(listInboxItems(database).map((item) => item.title)).toEqual(['North contract'])
  })

  it('waits, rather than erroring, when the OneDrive default is not there yet', async () => {
    const { database, data } = fresh()
    const watcher = new MailWatch({
      database,
      dataDirectory: data,
      clock: () => 1_000,
      folderFallback: join(data, 'not-synced-yet'),
      env: {},
    })
    const status = await watcher.poll()
    expect(status.state).toBe('unconfigured')
    expect(status.lastError).toBe('')
  })

  it('reports a missing inbox item instead of pretending it handled one', async () => {
    const { database, data } = fresh()
    expect(watch(database, data).markHandled('mail-thread:gone')).toBe(false)
  })
})
