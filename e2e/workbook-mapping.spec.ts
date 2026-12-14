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
import { enterDesk } from './onboarding'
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

    // Edit the amount on the same deal and close date, then re-read the desk.
    writeFileSync(salesPath, salesWorkbook(15500))
    await openPlace(window, 'Settings')
    await openPlace(window, 'Desk')

    await expect(root).toContainText('1 changed')
    await expect(root).toContainText('Acme')
    await expect(root).toContainText('15,500.00')
    await expect(root).toContainText('(+3,500.00)')
    await expect(window.getByRole('alert')).toHaveCount(0)
  } finally {
    await app?.close().catch(() => {})
    removeUserDataDir(userDataDir)
  }
})
