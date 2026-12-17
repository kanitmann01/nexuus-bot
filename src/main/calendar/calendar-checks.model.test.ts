import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { Breakdown, KeyCommitmentCheckTarget } from '../../shared/key-commitment'
import { openDatabase } from '../database/database'
import { clearCalendarPath, saveBreakdown, setCalendarPath } from './calendar-store'
import { cacheKeyFor, createKeyCommitmentService, readCommitmentEvents } from './commitment'

const now = new Date(2026, 11, 13, 9).getTime()
const initialMeeting = {
  id: 'synthetic-review',
  subject: 'Synthetic budget review',
  start: new Date(now + 3_600_000).toISOString(),
  end: new Date(now + 7_200_000).toISOString(),
}

const plan = (prep: string[], followups: string[], deadline = 'tomorrow'): Breakdown => ({
  subtasks: prep,
  followups: followups.map((text) => ({ text, deadline })),
  fallback: false,
})

const original = plan(['Draft agenda', 'Gather figures'], ['Send summary', 'Book review'])
const reordered = plan(['Gather figures', 'Draft agenda'], ['Book review', 'Send summary'])
const replaced = plan(['Record decision', 'Draft agenda'], ['Publish minutes', 'Send summary'])
const edited = plan(
  ['Draft a new agenda', 'Gather figures'],
  ['Send summary', 'Book review'],
  'Friday',
)
const duplicates = plan(['Draft agenda', 'Draft agenda'], ['Send summary', 'Send summary'])

const changes = [
  { label: 'identical plan', breakdown: original, carries: true, acceptsLate: true },
  { label: 'reordered plan', breakdown: reordered, carries: true, acceptsLate: false },
  { label: 'same-slot replacements', breakdown: replaced, carries: true, acceptsLate: false },
  { label: 'changed text or deadline', breakdown: edited, carries: false, acceptsLate: false },
  {
    label: 'renamed meeting and reordered plan',
    breakdown: reordered,
    subject: 'Renamed synthetic review',
    carries: true,
    acceptsLate: false,
  },
  {
    label: 'same UID at another start',
    breakdown: original,
    moved: true,
    carries: false,
    acceptsLate: false,
  },
  {
    label: 'different calendar file',
    breakdown: original,
    relink: 'different',
    carries: false,
    acceptsLate: false,
  },
  {
    label: 'same calendar file reconnected',
    breakdown: original,
    relink: 'same',
    carries: false,
    acceptsLate: false,
  },
  { label: 'ambiguous duplicate tasks', breakdown: duplicates, carries: false, acceptsLate: false },
] as const

type DisplayedCheck = {
  readonly idx: number
  readonly text: string
  readonly target?: KeyCommitmentCheckTarget | null
}

function makeFixture(directory: string, database: ReturnType<typeof openDatabase>) {
  const firstPath = join(directory, 'selected.json')
  const otherPath = join(directory, 'different.json')
  let providerCalls = 0
  const service = createKeyCommitmentService({
    database,
    model: {
      chat: async () => {
        providerCalls += 1
        throw new Error('Model calls are outside this check')
      },
    },
  })
  const snapshot = () => readCommitmentEvents({ database, now })
  const load = async () => service.read({ ...(await snapshot()), now, mode: 'cache-only' })
  const prepare = async (change: (typeof changes)[number]) => {
    const path = 'relink' in change && change.relink === 'different' ? otherPath : firstPath
    const subject = 'subject' in change ? change.subject : initialMeeting.subject
    const start = 'moved' in change ? new Date(now + 4_200_000).toISOString() : initialMeeting.start
    writeFileSync(path, JSON.stringify({ events: [{ ...initialMeeting, subject, start }] }))
    if ('relink' in change) clearCalendarPath(database)
    if (change === changes[0] || 'relink' in change) setCalendarPath(database, path)
    const [meeting] = (await snapshot()).events
    if (!meeting) throw new Error('Missing synthetic meeting')
    saveBreakdown(database, cacheKeyFor(meeting), change.breakdown)
  }
  const check = async (shown: DisplayedCheck) => {
    const current = { ...(await snapshot()), now, checked: true, isActionCurrent: () => true }
    if (shown.target) return service.toggleCheck({ ...current, ...shown.target }) !== null
    if ('target' in shown) return false
    const historical: {
      toggleCheck(input: typeof current & { eventId: string; idx: number }): boolean
    } = Object(service)
    return historical.toggleCheck({ ...current, eventId: initialMeeting.id, idx: shown.idx })
  }
  return {
    prepare,
    check,
    load,
    brief: async () => service.briefSection({ ...(await snapshot()), now })?.openItems,
    providerCalls: () => providerCalls,
  }
}

const paths = changes.flatMap((change) =>
  (['prep', 'follow-up'] as const).flatMap((item) =>
    (['before revision', 'after revision'] as const).map((click) => ({
      label: [item, click, change.label].join(' / '),
      item,
      change,
      click,
    })),
  ),
)

it.each(paths)('$label', async ({ item, change, click }) => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-calendar-checks-model-'))
  try {
    const database = openDatabase(directory)
    try {
      const fixture = makeFixture(directory, database)
      await fixture.prepare(changes[0])
      const displayed = await fixture.load()
      const shown = item === 'prep' ? displayed.subtaskChecks[0] : displayed.followupChecks[0]
      if (!shown) throw new Error('Missing displayed synthetic task')
      if (click === 'before revision') expect(await fixture.check(shown)).toBe(true)
      if (change !== changes[0]) await fixture.prepare(change)
      const accepted = click === 'after revision' ? await fixture.check(shown) : true
      const result = await fixture.load()
      const expectedChecked =
        change.carries && (click === 'before revision' || change.acceptsLate) ? [shown.text] : []
      const eligible = change.breakdown.subtasks.concat(
        change.breakdown.followups.map(({ text }) => text),
      )
      const expectedOpen = eligible.filter(
        (text) =>
          eligible.indexOf(text) === eligible.lastIndexOf(text) && !expectedChecked.includes(text),
      )
      expect({
        accepted,
        checked: [...result.subtaskChecks, ...result.followupChecks]
          .filter((row) => row.checked)
          .map((row) => row.text),
        open: await fixture.brief(),
      }).toEqual({
        accepted: click === 'before revision' || change.acceptsLate,
        checked: expectedChecked,
        open: expectedOpen.length ? expectedOpen : expectedChecked.length ? [] : undefined,
      })
      expect(fixture.providerCalls()).toBe(0)
    } finally {
      database.close()
    }
  } finally {
    rmSync(directory, { force: true, recursive: true })
  }
})
