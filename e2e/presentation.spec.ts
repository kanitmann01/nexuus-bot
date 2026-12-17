import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type ElectronApplication, expect, type Page, test } from '@playwright/test'
import { launch, startModelStub } from './ask-helpers'
import type { RendererGlobal } from './brief-fixtures'
import { enterDesk } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const go = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: 'Desk navigation' })
    .getByRole('button', { name, exact: true })
    .click()

const choose = (app: ElectronApplication, path: string) =>
  app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, path)

const saveAnswer = (app: ElectronApplication, path: string | null) =>
  app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async (...args: unknown[]) => {
      const settings = args.at(-1) as { title?: unknown } | undefined
      if (settings?.title !== 'Save reviewed presentation')
        throw new Error('Unexpected save dialog')
      return { canceled: file === null, filePath: file ?? '' }
    }
  }, path)

const countPdfPages = (path: string) => {
  const text = readFileSync(path, 'latin1')
  expect(text.startsWith('%PDF-')).toBe(true)
  expect(text).toContain('%%EOF')
  return text.match(/\/Type\s*\/Page\b/gu)?.length
}

const fixtureRows = [
  'Deal,Region,Stage,Amount,Close date,Private notes',
  'Kestrel & Harbor <review>,West,Decision review,15500.05,2030-01-20,NEVER_INCLUDE_PRIVATE_ROW_NOTE',
  'Unselected Finch pilot,East,Review,32000,2030-01-25,NEVER_INCLUDE_FINCH_NOTE',
  '',
].join('\n')

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructured fixtures.
test('review a sourced briefing and save a genuine local PDF without touching sources or provider', async ({}, info) => {
  const profile = makeUserDataDir()
  const stub = await startModelStub()
  const workbook = join(profile, 'pipeline.csv')
  const calendar = join(profile, 'schedule.json')
  const pdfPath = info.outputPath('kestrel-review.pdf')
  const replacePath = info.outputPath('stale-should-not-save.pdf')
  let app: ElectronApplication | undefined
  try {
    mkdirSync(info.outputDir, { recursive: true })
    const now = Date.now()
    writeFileSync(workbook, fixtureRows)
    const calendarBytes = JSON.stringify({
      generatedAt: new Date(now).toISOString(),
      events: [
        {
          id: 'internal-identifier-never-exported',
          subject: 'Kestrel rollout review',
          start: new Date(now + 60 * 60_000).toISOString(),
          end: new Date(now + 90 * 60_000).toISOString(),
          location: 'NEVER_INCLUDE_PRIVATE_LOCATION',
        },
        {
          id: 'other-event-never-exported',
          subject: 'Unselected Finch meeting',
          start: new Date(now + 100 * 60_000).toISOString(),
          end: new Date(now + 130 * 60_000).toISOString(),
        },
      ],
    })
    writeFileSync(calendar, calendarBytes)
    app = await launch(profile)
    const page = await app.firstWindow()
    await enterDesk(page)
    await go(page, 'Settings')
    const settings = page.getByRole('region', { name: 'Workbook' })
    await choose(app, workbook)
    await settings.getByRole('button', { name: 'Choose workbook file' }).click()
    for (const field of ['Deal', 'Region', 'Stage', 'Amount', 'Close date'])
      await settings.getByLabel(`${field} column`).selectOption(field)
    await settings.getByRole('button', { name: 'Save mapping' }).click()
    await expect(settings.getByText(/Mapping saved/)).toBeVisible()
    await go(page, 'Calendar')
    await choose(app, calendar)
    await page.getByRole('button', { name: 'Choose calendar file' }).click()
    await expect(page.getByRole('heading', { name: 'Kestrel rollout review' })).toBeVisible()

    // Configure only a disposable stub after leaving the AI-capable Desk and
    // Calendar surfaces. Presentation work should never contact it.
    await go(page, 'Agents')
    const ready = await page.evaluate(async (endpoint) => {
      const desk = (globalThis as RendererGlobal).desk
      if (!desk) return false
      const base = await desk.setSetting({ key: 'llm_base', value: endpoint })
      const key = await desk.setSecret('ai-provider-key', 'sk-fixture-presentation')
      return base.ok && key.ok
    }, stub.url)
    expect(ready).toBe(true)
    await page.getByRole('button', { name: 'Open Presentation Builder' }).click()
    await page.getByLabel('Presentation title').fill('Kestrel rollout: release review')
    await page.getByLabel('Audience').fill('Product and operations leads')
    await page.getByLabel('Purpose').selectOption('decision')
    await page.getByRole('checkbox', { name: 'Workbook', exact: true }).check()
    await page.getByRole('checkbox', { name: 'Calendar', exact: true }).check()
    await page.getByRole('button', { name: 'Find local evidence' }).click()
    await page.getByRole('checkbox', { name: 'Kestrel & Harbor <review>', exact: true }).check()
    await page.getByRole('checkbox', { name: 'Kestrel rollout review', exact: true }).check()
    await page.getByRole('button', { name: 'Build outline' }).click()
    const preview = page.frameLocator('iframe[title^="Slide"]')
    await expect(
      preview.getByRole('heading', { name: 'Kestrel rollout: release review' }),
    ).toBeVisible()
    const reviewed = page.getByRole('checkbox', { name: 'I reviewed this version and its sources' })
    const save = page.getByRole('button', { name: 'Save PDF locally' })
    await expect(save).toBeDisabled()
    await page.getByRole('button', { name: '2. Workbook evidence' }).click()
    await expect(preview.getByText('15500.05', { exact: true })).toBeVisible()
    await expect(preview.getByText('Unselected Finch pilot', { exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Source S1: Kestrel & Harbor <review>' }).press('Enter')
    await expect(page.getByRole('button', { name: '5. Source record' })).toBeFocused()
    await expect(page.getByRole('list', { name: 'Sources', exact: true })).toContainText(
      'pipeline.csv',
    )
    await expect(page.getByRole('list', { name: 'Sources', exact: true })).toContainText(
      'schedule.json',
    )

    await reviewed.check()
    await page
      .getByLabel('Opening context', { exact: false })
      .fill('Review the selected workbook record and the upcoming rollout meeting.')
    await page
      .getByLabel('Recommendation or next step')
      .fill('Decide whether to reserve the launch window at the rollout review.')
    await expect(reviewed).not.toBeChecked()
    await expect(save).toBeDisabled()
    await page.getByRole('button', { name: '1. Opening', exact: true }).click()
    await expect(
      preview.getByText('Decide whether to reserve the launch window at the rollout review.'),
    ).toBeVisible()

    for (const [width, height] of [
      [900, 600],
      [1280, 800],
      [1600, 1000],
    ] as const) {
      const win = await app.browserWindow(page)
      await win.evaluate((window, size) => window.setContentSize(size.width, size.height), {
        width,
        height,
      })
      await expect
        .poll(() =>
          page.evaluate(() => (globalThis as RendererGlobal & { innerWidth: number }).innerWidth),
        )
        .toBe(width)
      await page.getByRole('region', { name: 'Slide preview' }).scrollIntoViewIfNeeded()
      expect(
        await page.getByRole('main').evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1)
      await page.screenshot({ path: info.outputPath(`presentation-${width}x${height}.png`) })
    }

    await saveAnswer(app, null)
    await reviewed.check()
    await save.click()
    await expect(
      page.getByRole('status').filter({ hasText: 'Save cancelled. No file was written.' }),
    ).toBeVisible()
    expect(existsSync(pdfPath)).toBe(false)
    await saveAnswer(app, pdfPath)
    await save.click()
    await expect(
      page.getByRole('status').filter({ hasText: 'Saved kestrel-review.pdf' }),
    ).toBeVisible()
    expect(countPdfPages(pdfPath)).toBe(5)
    const annotations = readFileSync(pdfPath, 'latin1')
    expect(annotations).toContain('/Dest /source-1')
    expect(annotations).toContain('/Dest /source-2')
    expect(annotations).not.toContain('/URI')
    expect(readFileSync(workbook, 'utf8')).toBe(fixtureRows)
    expect(readFileSync(calendar, 'utf8')).toBe(calendarBytes)
    expect(stub.requestCount).toBe(0)

    // A changed file while the native dialog is open cannot save the old review.
    await app.evaluate(
      ({ dialog }, files) => {
        dialog.showSaveDialog = async () => {
          const fs = process.getBuiltinModule('node:fs') as typeof import('node:fs')
          fs.appendFileSync(files.workbook, '\n')
          return { canceled: false, filePath: files.destination }
        }
      },
      { workbook, destination: replacePath },
    )
    await reviewed.check()
    await save.click()
    await expect(
      page.getByRole('alert').filter({ hasText: 'The selected evidence changed or expired' }),
    ).toBeVisible()
    expect(existsSync(replacePath)).toBe(false)
    expect(stub.requestCount).toBe(0)

    const events = await page.evaluate(async () =>
      (globalThis as RendererGlobal).desk?.listActivity({ kind: 'File' }),
    )
    expect(events?.ok && events.data.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'export', target: 'Presentation PDF', status: 'ok' }),
        expect.objectContaining({
          action: 'export',
          target: 'Presentation PDF',
          status: 'cancelled',
        }),
      ]),
    )
    expect(JSON.stringify(events)).not.toContain('kestrel-review.pdf')
    await info.attach('Reviewed PDF', { path: pdfPath, contentType: 'application/pdf' })
  } finally {
    await app?.close().catch(() => {})
    await stub.close()
    removeUserDataDir(profile)
  }
})

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructured fixtures.
test('exports a visibly fictional example with four selected records and keeps the existing PDF', async ({}, info) => {
  const profile = makeUserDataDir()
  let app: ElectronApplication | undefined
  try {
    mkdirSync(info.outputDir, { recursive: true })
    app = await launch(profile)
    const page = await app.firstWindow()
    await enterDesk(page)
    await page.getByRole('button', { name: 'Try sample data' }).click()
    await expect(page.getByText('You are looking at sample data.', { exact: true })).toBeVisible()
    await go(page, 'Agents')
    await page.getByRole('button', { name: 'Open Presentation Builder' }).click()
    await page.getByLabel('Presentation title').fill('Sample briefing: prioritize the renewal')
    await page.getByLabel('Audience').fill('Renewals leadership')
    await page.getByLabel('Purpose').selectOption('working-session')
    await page.getByRole('checkbox', { name: 'Workbook', exact: true }).check()
    await page.getByRole('checkbox', { name: 'Calendar', exact: true }).check()
    await page.getByRole('button', { name: 'Find local evidence' }).click()
    for (const item of [
      'Northwind renewal',
      'Acme expansion',
      'Globex pilot',
      'Sample: Northwind renewal call',
    ])
      await page.getByRole('checkbox', { name: item, exact: true }).check()
    await page.getByRole('button', { name: 'Build outline' }).click()
    const preview = page.frameLocator('iframe[title^="Slide"]')
    await expect(preview.getByText('Contains sample data')).toBeVisible()
    await page
      .getByLabel('Opening context', { exact: false })
      .fill(
        'Fictional sales and calendar data. Compare three deals before the Northwind renewal call.',
      )
    await page
      .getByLabel('Recommendation or next step')
      .fill(
        'Prioritize the renewal discussion and decide who will follow up before moving to expansion or pilot work.',
      )
    const path = info.outputPath('Nexuus-Presentation-Sample.pdf')
    const save = page.getByRole('button', { name: 'Save PDF locally' })
    const reviewed = page.getByRole('checkbox', { name: 'I reviewed this version and its sources' })
    await saveAnswer(app, path)
    await reviewed.check()
    await save.click()
    await expect(
      page.getByRole('status').filter({ hasText: 'Saved Nexuus-Presentation-Sample.pdf' }),
    ).toBeVisible()
    const before = readFileSync(path)
    expect(countPdfPages(path)).toBe(5)
    for (const key of [1, 2, 3, 4])
      expect(before.toString('latin1')).toContain(`/Dest /source-${key}`)
    expect(before.toString('latin1')).not.toContain('/URI')
    await reviewed.check()
    await save.click()
    await expect(
      page.getByRole('alert').filter({ hasText: 'That file already exists' }),
    ).toBeVisible()
    expect(readFileSync(path)).toEqual(before)
    await info.attach('Fictional sample presentation', { path, contentType: 'application/pdf' })
  } finally {
    await app?.close().catch(() => {})
    removeUserDataDir(profile)
  }
})

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructured fixtures.
test('the PDF fits bounded long labels and complete numeric text in a full workbook briefing', async ({}, info) => {
  const profile = makeUserDataDir()
  let app: ElectronApplication | undefined
  try {
    mkdirSync(info.outputDir, { recursive: true })
    const file = join(profile, `${'W'.repeat(64)}.csv`)
    const title = 'W'.repeat(72)
    const amount = '12345678901234567890123456789.05'
    writeFileSync(
      file,
      [
        'Deal,Region,Stage,Amount,Close date',
        ...Array.from({ length: 4 }, (_, index) =>
          [
            `R${index + 1} ${'W'.repeat(74)}`,
            'W'.repeat(26),
            'W'.repeat(28),
            amount,
            'W'.repeat(26),
          ].join(','),
        ),
        '',
      ].join('\n'),
    )
    app = await launch(profile)
    const page = await app.firstWindow()
    await enterDesk(page)
    await go(page, 'Settings')
    const settings = page.getByRole('region', { name: 'Workbook' })
    await choose(app, file)
    await settings.getByRole('button', { name: 'Choose workbook file' }).click()
    for (const field of ['Deal', 'Region', 'Stage', 'Amount', 'Close date'])
      await settings.getByLabel(`${field} column`).selectOption(field)
    await settings.getByRole('button', { name: 'Save mapping' }).click()
    await expect(settings.getByText(/Mapping saved/)).toBeVisible()
    await go(page, 'Agents')
    await page.getByRole('button', { name: 'Open Presentation Builder' }).click()
    await page.getByLabel('Presentation title').fill(title)
    await page.getByLabel('Audience').fill('W'.repeat(52))
    await page.getByRole('checkbox', { name: 'Workbook', exact: true }).check()
    await page.getByRole('button', { name: 'Find local evidence' }).click()
    for (const index of [1, 2, 3, 4])
      await page.getByRole('checkbox', { name: new RegExp(`^R${index} `) }).check()
    await page.getByRole('button', { name: 'Build outline' }).click()
    await page.getByLabel('Opening context', { exact: false }).fill('W'.repeat(154))
    await page.getByLabel('Recommendation or next step').fill('W'.repeat(132))
    const path = info.outputPath('long-labels.pdf')
    await saveAnswer(app, path)
    await page.getByRole('checkbox', { name: 'I reviewed this version and its sources' }).check()
    await page.getByRole('button', { name: 'Save PDF locally' }).click()
    const saved = page.getByRole('status').filter({ hasText: 'Saved long-labels.pdf' })
    const failure = page.getByRole('alert').filter({ hasText: 'The slides could not be rendered.' })
    await expect(saved.or(failure)).toBeVisible()
    await expect(
      failure,
      'a bounded long briefing must not spill a footer onto another page',
    ).toHaveCount(0)
    await expect(saved).toBeVisible()
    expect(countPdfPages(path)).toBe(6)
    for (const index of [1, 2, 3, 4])
      expect(readFileSync(path, 'latin1')).toContain(`/Dest /source-${index}`)
  } finally {
    await app?.close().catch(() => {})
    removeUserDataDir(profile)
  }
})
