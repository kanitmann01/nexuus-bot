// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  latestByThread,
  MailFolderError,
  normalizeMailFolder,
  parseEml,
  readMailFolderReported,
  withThreads,
} from './mail-core'

const directories: string[] = []
const folder = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-mail-core-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const SAMPLE = [
  'From: Priya Sharma <priya@example.com>',
  'To: kanit@example.com',
  'Cc: team@example.com',
  'Subject: =?utf-8?B?Q2Fmw6kgcGxhbg==?=',
  'Date: Wed, 11 Nov 2026 12:00:00 GMT',
  'Message-ID: <a-1@example.com>',
  'In-Reply-To: <root@example.com>',
  'Importance: High',
  '',
  'SECRET-BODY-TOKEN',
].join('\r\n')

describe('mail core: header-only parse', () => {
  it('reads the named headers and never the body', () => {
    const message = parseEml(SAMPLE)
    expect(message).toEqual({
      id: '<a-1@example.com>',
      inReplyTo: '<root@example.com>',
      sender: 'Priya Sharma <priya@example.com>',
      to: 'kanit@example.com',
      cc: 'team@example.com',
      subject: 'Café plan',
      dateTs: Date.parse('Wed, 11 Nov 2026 12:00:00 GMT') / 1000,
      thread: '',
      importance: 'High',
    })
    expect(JSON.stringify(message)).not.toContain('SECRET-BODY-TOKEN')
  })

  it('unfolds a wrapped header and keeps the first occurrence', () => {
    const message = parseEml(
      [
        'Subject: a long',
        ' subject line',
        'Subject: ignored',
        'From: a@example.com',
        '',
        'body',
      ].join('\n'),
    )
    expect(message.subject).toBe('a long subject line')
  })

  it('keeps an unparseable date as zero instead of guessing', () => {
    expect(parseEml('From: a@example.com\nDate: not a date\n\n').dateTs).toBe(0)
  })

  it('accepts a BOM, bare CR line endings and an X-Priority importance', () => {
    const message = parseEml('\uFEFFFrom: a@example.com\rX-Priority: 1\r\rbody')
    expect(message.sender).toBe('a@example.com')
    expect(message.importance).toBe('1')
  })
})

describe('mail core: folder', () => {
  it('reads nested .eml files, skips decoys and counts one bad file', () => {
    const directory = folder()
    mkdirSync(join(directory, 'sub'))
    writeFileSync(join(directory, 'one.eml'), 'From: a@example.com\nSubject: One\n\n')
    writeFileSync(join(directory, 'sub', 'two.eml'), 'From: b@example.com\nSubject: Two\n\n')
    writeFileSync(join(directory, 'notes.txt'), 'not mail')
    writeFileSync(join(directory, 'bad.eml'), 'garbage without a header')
    const read = readMailFolderReported(directory)
    expect(read.messages.map((message) => message.subject)).toEqual(['One', 'Two'])
    expect(read.unparsed).toBe(1)
    expect(read.messages.every((message) => message.id.startsWith('<local-'))).toBe(true)
  })

  it('names a missing folder with a typed error, not an OS dump', () => {
    try {
      readMailFolderReported(join(folder(), 'absent'))
      expect.unreachable('the read should fail')
    } catch (error) {
      expect(error).toBeInstanceOf(MailFolderError)
      expect((error as MailFolderError).code).toBe('not_found')
      expect((error as MailFolderError).message).toMatch(/can't find your mail folder/)
    }
  })

  it('refuses a path that names a file', () => {
    const directory = folder()
    const file = join(directory, 'file.eml')
    writeFileSync(file, 'From: a@example.com\n\n')
    expect(() => readMailFolderReported(file)).toThrow(/points to a file/)
  })
})

describe('mail core: threads', () => {
  it('walks In-Reply-To to the root subject and strips one Re:', () => {
    const root = { ...parseEml('Subject: Re: North contract\nMessage-ID: <r@x>\n\n') }
    const reply = parseEml('Subject: Re: North contract\nMessage-ID: <a@x>\nIn-Reply-To: <r@x>\n\n')
    const threaded = withThreads([root, reply])
    expect(threaded.map((message) => message.thread)).toEqual(['North contract', 'North contract'])
  })

  it('strips every Re: prefix from the thread name', () => {
    const message = parseEml('Subject: Re: Re: North contract\nMessage-ID: <1@x>\n\n')
    expect(withThreads([message])[0]?.thread).toBe('North contract')
  })

  it('never trusts a file without a header/body separator', () => {
    const directory = folder()
    writeFileSync(
      join(directory, 'no-separator.eml'),
      'Subject: North contract\n  From: evil@example.com\n',
    )
    const read = readMailFolderReported(directory)
    expect(read.messages).toEqual([])
    expect(read.unparsed).toBe(1)
  })

  it('stops a parent cycle and threads an orphan under its own subject', () => {
    const first = parseEml('Subject: A\nMessage-ID: <1@x>\nIn-Reply-To: <2@x>\n\n')
    const second = parseEml('Subject: B\nMessage-ID: <2@x>\nIn-Reply-To: <1@x>\n\n')
    const threaded = withThreads([first, second])
    expect(threaded.map((message) => message.thread)).toEqual(['A', 'B'])
  })

  it('keeps the newest message per thread', () => {
    const older = {
      ...parseEml('Subject: T\nMessage-ID: <1@x>\nDate: Wed, 11 Nov 2026 10:00:00 GMT\n\n'),
    }
    const newer = {
      ...parseEml('Subject: T\nMessage-ID: <2@x>\nDate: Wed, 11 Nov 2026 12:00:00 GMT\n\n'),
    }
    const latest = latestByThread(withThreads([older, newer]))
    expect(latest.get('T')?.id).toBe('<2@x>')
  })
})

describe('mail core: folder text', () => {
  it('treats blank as not chosen and refuses a NUL byte', () => {
    expect(normalizeMailFolder('   ')).toBeNull()
    expect(normalizeMailFolder(' C:/mail ')).toBe('C:/mail')
    expect(() => normalizeMailFolder('C:/a\u0000b')).toThrow(MailFolderError)
  })
})
