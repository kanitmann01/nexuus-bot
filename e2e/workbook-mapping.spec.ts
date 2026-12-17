// Item 269, proven in the packaged app: a real sales workbook with no id
// column is chosen by file name, previewed with percent and date cells
// formatted as the user sees them, mapped by role, and re-read after an edit
// so the changed amount shows as one changed row on the Desk brief.
//
// What is real: the packaged Electron app, the native open dialog call site
// (answered by overriding dialog.showOpenDialog in the main process, the same
// way e2e/calendar-connect.spec.ts does), the xlsx reader with styles.xml
// formatting, the persisted mapping, the snapshot store and the brief.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type ElectronApplication, expect, type Page, test } from '@playwright/test'
import { xlsxOf } from '../src/main/workbook/__fixtures__/xlsx-builder'
import { briefRoot, launch } from './brief-fixtures'
import { enterDesk, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const STYLES = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
  '<cellXfs count="3">',
  '<xf numFmtId="0"/>',
  '<xf numFmtId="9" applyNumberFormat="1"/>',
  '<xf numFmtId="14" applyNumberFormat="1"/>',
  '</cellXfs>',
  '</styleSheet>',
].join('')

const serialOf = (isoDate: string): string =>
  String(Math.round((Date.parse(isoDate) - Date.UTC(1899, 11, 30)) / 86_400_000))

const salesWorkbook = (acmeAmount: number): Buffer =>
  xlsxOf(
    [
      {
        name: 'Pipeline',
        rows: [
          ['Deal', 'Region', 'Stage', 'Amount', 'Close date', 'Win chance'],
          [
            'Acme',
            'EU',
            'Open',
            acmeAmount,
            { numeric: serialOf('2026-03-03'), style: 2 },
            { numeric: '0.45', style: 1 },
          ],
          [
            'Beta',
            'US',
            'Won',
            9000,
            { numeric: serialOf('2026-04-01'), style: 2 },
            { numeric: '0.9', style: 1 },
          ],
        ],
      },
      {
        name: 'Archive',
        rows: [
          ['Deal', 'Region', 'Stage', 'Amount', 'Close date', 'Win chance'],
          [
            'Acme',
            'EU',
            'Open',
            acmeAmount,
            { numeric: serialOf('2026-03-03'), style: 2 },
            { numeric: '0.45', style: 1 },
          ],
        ],
      },
    ],
    { stylesXml: STYLES },
  )

const answerWorkbookDialog = (app: ElectronApplication, filePath: string): Promise<void> =>
  app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, filePath)

const openPlace = async (window: Page, name: string): Promise<void> => {
  await window
    .getByRole('navigation', { name: 'Desk navigation' })
    .getByRole('button', { name })
    .click()
}

test('workbook mapping: choose, map, save and re-read a real sales workbook', async () => {
  const userDataDir = makeUserDataDir()
  const salesPath = join(userDataDir, 'sales.xlsx')
  let app: ElectronApplication | undefined
  try {
    writeFileSync(salesPath, salesWorkbook(12000))

    app = await launch(userDataDir)
    const window = await app.firstWindow()
    await enterDesk(window)

    // The renderer only ever sees the file name, never a full path.
    await openPlace(window, 'Settings')
    const card = window.getByRole('region', { name: 'Workbook' })
    await expect(card).toBeVisible()
    await expect(card.getByText('No workbook file is chosen.')).toBeVisible()

    await answerWorkbookDialog(app, salesPath)
    await card.getByRole('button', { name: 'Choose workbook file' }).click()

    await expect(card.getByText(/sales\.xlsx is chosen but not mapped yet/)).toBeVisible()
    // Percent and date cells read as the user sees them, not raw stored values.
    await expect(card.getByText('45%')).toBeVisible()
    await expect(card.getByText('2026-03-03')).toBeVisible()

    // The sheet picker offers the declared tabs; map the SECOND sheet.
    await card.getByLabel('Workbook sheet').selectOption('Archive')
    await expect(card.getByLabel('Workbook sheet')).toHaveValue('Archive')

    await card.getByLabel('Deal column').selectOption('Deal')
    await card.getByLabel('Region column').selectOption('Region')
    await card.getByLabel('Stage column').selectOption('Stage')
    await card.getByLabel('Amount column').selectOption('Amount')
    await card.getByLabel('Close date column').selectOption('Close date')
    await card.getByRole('button', { name: 'Save mapping' }).click()

    await expect(
      card.getByText('Mapping saved. The next read starts a fresh baseline.'),
    ).toBeVisible()
    await expect(card.getByText('Mapped to sales.xlsx · Archive.')).toBeVisible()

    // First desk read captures the baseline in mapped mode.
    await openPlace(window, 'Desk')
    const root = briefRoot(window)
    await expect(root).toHaveAttribute('data-brief-state', 'no-baseline')

    await openPlace(window, 'Settings')
    await card.getByRole('button', { name: 'Pause workbook' }).click()
    await expect(card.getByRole('button', { name: 'Resume workbook' })).toBeVisible()
    await openPlace(window, 'Desk')
    await expect(
      window
        .getByRole('region', { name: 'Source freshness' })
        .locator('[data-source-row="workbook"]'),
    ).toHaveAttribute('data-source-state', 'paused')

    await expect(root).toHaveAttribute('data-brief-state', 'paused')
    await expect(root.getByRole('button', { name: 'Choose folder' })).toHaveCount(0)
    await expect(root.locator('[data-source-row="workbook"] button')).toBeDisabled()
    await expect(root.locator('[data-source-row="workbook"]')).not.toContainText('Never read')
    await expect(window.locator('[data-readiness-detail]')).toContainText(
      'Workbook reading is paused.',
    )

    // Edits while paused must not advance the baseline, even across restart.
    writeFileSync(salesPath, salesWorkbook(15500))
    await app.close()
    app = await launch(userDataDir)
    const reopened = await app.firstWindow()
    await passLocalProfileGate(reopened)
    await reopened.getByRole('button', { name: 'Workbook settings', exact: true }).click()
    const reopenedCard = reopened.getByRole('region', { name: 'Workbook' })
    await expect(
      reopenedCard.getByText('Reading is paused. Your mapping and history are kept.'),
    ).toBeVisible()
    await expect(reopenedCard.getByText('15,500.00')).toHaveCount(0)
    await expect(reopenedCard.getByRole('button', { name: 'Resume workbook' })).toBeFocused()
    await reopenedCard.getByRole('button', { name: 'Resume workbook' }).click()
    await expect(reopenedCard.getByText('Mapped to sales.xlsx · Archive.')).toBeVisible()
    await openPlace(reopened, 'Desk')
    const updated = briefRoot(reopened)
    await expect(updated).toContainText('1 changed')
    await expect(updated).toContainText('Acme')
    await expect(updated).toContainText('15,500.00')
    await expect(updated).toContainText('(+3,500.00)')
    await expect(reopened.getByRole('alert')).toHaveCount(0)
  } finally {
    await app?.close().catch(() => {})
    removeUserDataDir(userDataDir)
  }
})

test('wide CSV: keep a non-suggested amount across Settings and refresh its file immediately', async () => {
  const userDataDir = makeUserDataDir()
  const csv = join(userDataDir, 'pipeline-wide.csv')
  const input = (revenue: number, notesOnly: boolean) =>
    [
      'Deal,Region,Stage,Amount,Close date,F,G,H,I,J,K,L,Net revenue,Notes',
      ['Cascade', 'EU', 'Open', 10, '2026-03-03', '', '', '', '', '', '', '', revenue, ''].join(
        ',',
      ),
      ...(notesOnly ? [',,,,,,,,,,,,,New note without any mapped cells'] : []),
      '',
    ].join('\n')
  let app: ElectronApplication | undefined
  try {
    writeFileSync(csv, input(12000, false))
    app = await launch(userDataDir)
    const window = await app.firstWindow()
    await enterDesk(window)
    await openPlace(window, 'Settings')
    const card = window.getByRole('region', { name: 'Workbook' })
    await answerWorkbookDialog(app, csv)
    await card.getByRole('button', { name: 'Choose workbook file' }).click()
    await expect(card.getByText(/preview shows the first 12 columns/)).toBeVisible()
    await expect(card.getByRole('button', { name: 'Assign column Net revenue' })).toHaveCount(0)
    await card.getByLabel('Deal column').selectOption('Deal')
    await card.getByLabel('Region column').selectOption('Region')
    await card.getByLabel('Stage column').selectOption('Stage')
    await card.getByLabel('Amount column').selectOption('Net revenue')
    await card.getByLabel('Close date column').selectOption('Close date')
    await card.getByRole('button', { name: 'Save mapping' }).click()
    await expect(card.getByText(/Mapping saved/)).toBeVisible()
    await openPlace(window, 'Desk')
    const root = briefRoot(window)
    await expect(root).toHaveAttribute('data-brief-state', 'no-baseline')
    const fresh = window.locator('[data-source-row="workbook"]')
    await expect(fresh).toHaveAttribute('data-source-state', 'fresh')
    await expect(fresh).toContainText('pipeline-wide.csv')
    await openPlace(window, 'Settings')
    await expect(card.getByLabel('Amount column')).toHaveValue('Net revenue')
    await card.getByRole('button', { name: 'Save mapping' }).click()
    await expect(card.getByText(/baseline is unchanged/)).toBeVisible()
    writeFileSync(csv, input(15500, true))
    await openPlace(window, 'Desk')
    await expect(root).toContainText('1 changed')
    await expect(root).toContainText('Cascade')
    await expect(root).toContainText('15,500.00')
    await expect(root).toContainText('(+3,500.00)')
    await expect(root).not.toContainText('1 added')
    await expect(window.getByRole('alert')).toHaveCount(0)
  } finally {
    await app?.close().catch(() => {})
    removeUserDataDir(userDataDir)
  }
})
