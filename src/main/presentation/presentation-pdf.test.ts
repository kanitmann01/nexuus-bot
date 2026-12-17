// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { composePresentationDeck, initialPresentationEdits } from '../../shared/presentation-deck'
import { renderPresentationPdf, writeNewPresentationPdf } from './presentation-pdf'

const spies = vi.hoisted(() => {
  const printToPDF = vi.fn()
  const loadURL = vi.fn()
  const destroy = vi.fn()
  const windows = vi.fn()
  const onBeforeRequest = vi.fn()
  const openWindow = vi.fn()
  const on = vi.fn()
  const permissionCheck = vi.fn()
  const permissionRequest = vi.fn()
  return {
    printToPDF,
    loadURL,
    destroy,
    windows,
    onBeforeRequest,
    openWindow,
    on,
    permissionCheck,
    permissionRequest,
  }
})
vi.mock('electron', () => ({
  BrowserWindow: class {
    readonly webContents = {
      printToPDF: spies.printToPDF,
      setWindowOpenHandler: spies.openWindow,
      on: spies.on,
    }
    readonly loadURL = spies.loadURL
    readonly destroy = spies.destroy
    readonly isDestroyed = () => false
    constructor(options: unknown) {
      spies.windows(options)
    }
  },
  session: {
    fromPartition: () => ({
      webRequest: { onBeforeRequest: spies.onBeforeRequest },
      setPermissionCheckHandler: spies.permissionCheck,
      setPermissionRequestHandler: spies.permissionRequest,
    }),
  },
}))

const deck = composePresentationDeck(
  {
    id: 'demo',
    brief: { title: 'Review', audience: 'Leadership', purpose: 'decision' },
    edits: initialPresentationEdits('Review', 'decision'),
    evidence: [
      {
        id: 'source-id-not-a-filepath',
        title: '<img src="https://example.invalid/">',
        fileName: 'sales.csv',
        locator: 'Record 1',
        details: { type: 'workbook', amount: '5000', close: null, stage: null, region: null },
        sample: false,
        excerpt: false,
      },
    ],
    capturedAt: Date.UTC(2026, 11, 10),
  },
  initialPresentationEdits('Review', 'decision'),
)
const pdf = Buffer.from('%PDF-1.4\n/Type /Page\n/Type /Page\n/Type /Page\n/Type /Page\n%%EOF\n')

beforeEach(() => {
  vi.clearAllMocks()
  spies.loadURL.mockResolvedValue(undefined)
  spies.printToPDF.mockResolvedValue(pdf)
})

it('renders the validated static document in a private scriptless window and denies external requests', async () => {
  expect(await renderPresentationPdf(deck)).toEqual(pdf)
  expect(spies.windows).toHaveBeenCalledWith(
    expect.objectContaining({
      show: false,
      skipTaskbar: true,
      webPreferences: expect.objectContaining({
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        javascript: false,
      }),
    }),
  )
  const url = spies.loadURL.mock.calls[0]?.[0] as string
  expect(url).toMatch(/^data:text\/html;charset=utf-8;base64,/u)
  const html = Buffer.from(url.split(',')[1] ?? '', 'base64').toString('utf8')
  expect(html).toContain('&lt;img src=&quot;https://example.invalid/&quot;&gt;')
  expect(html).not.toContain('<img ')
  expect(html).not.toContain('source-id-not-a-filepath')
  const intercept = spies.onBeforeRequest.mock.calls[0]?.[0]
  const respond = vi.fn()
  intercept({ url: 'https://example.invalid/' }, respond)
  intercept({ url }, respond)
  expect(respond.mock.calls).toEqual([[{ cancel: true }], [{ cancel: false }]])
  expect(spies.permissionCheck.mock.calls[0]?.[0]()).toBe(false)
  const allow = vi.fn()
  spies.permissionRequest.mock.calls[0]?.[0](undefined, undefined, allow)
  expect(allow).toHaveBeenCalledWith(false)
  expect(spies.openWindow.mock.calls[0]?.[0]()).toEqual({ action: 'deny' })
  const preventDefault = vi.fn()
  for (const [, handler] of spies.on.mock.calls) handler({ preventDefault })
  expect(preventDefault).toHaveBeenCalledTimes(2)
  expect(spies.printToPDF).toHaveBeenCalledWith(
    expect.objectContaining({
      preferCSSPageSize: true,
      printBackground: true,
      generateTaggedPDF: true,
    }),
  )
  expect(spies.destroy).toHaveBeenCalledOnce()
  expect(spies.onBeforeRequest).toHaveBeenLastCalledWith(null)
})

it('rejects malformed, extra-page or failed prints and always destroys the hidden window', async () => {
  spies.printToPDF.mockResolvedValueOnce(Buffer.from('broken'))
  await expect(renderPresentationPdf(deck)).rejects.toThrow('Unexpected presentation PDF')
  spies.printToPDF.mockResolvedValueOnce(Buffer.concat([pdf, Buffer.from('/Type /Page')]))
  await expect(renderPresentationPdf(deck)).rejects.toThrow('Unexpected presentation PDF')
  spies.loadURL.mockRejectedValueOnce(Error('did not load'))
  await expect(renderPresentationPdf(deck)).rejects.toThrow('did not load')
  expect(spies.destroy).toHaveBeenCalledTimes(3)
})

it('never overwrites a native-selected file and writes the supplied PDF bytes to a new destination', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexuus-review-pdf-'))
  try {
    const existing = join(dir, 'existing.pdf')
    const fresh = join(dir, 'new.pdf')
    writeFileSync(existing, 'original')
    await expect(writeNewPresentationPdf(existing, pdf)).rejects.toMatchObject({ code: 'EEXIST' })
    expect(readFileSync(existing, 'utf8')).toBe('original')
    await writeNewPresentationPdf(fresh, pdf)
    expect(readFileSync(fresh)).toEqual(pdf)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
