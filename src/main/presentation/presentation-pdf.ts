import { open, stat, unlink } from 'node:fs/promises'
import { BrowserWindow, session } from 'electron'
import type { PresentationDeck } from '../../shared/presentation-deck'
import { presentationDocument } from '../../shared/presentation-document'

const PRINT_TIMEOUT_MS = 15_000
const PDF_SIZE_LIMIT = 12 * 1024 * 1024
const MAX_PDF_PAGES = 7

/**
 * Check the output Chromium actually produced before letting the owner save
 * it. Its page dictionaries are uncompressed; no embedded file data is loaded.
 */
const checkedPdf = (pdf: Buffer, expected: number): Buffer => {
  const pages = pdf.toString('latin1').match(/\/Type\s*\/Page\b/gu)?.length
  if (
    pdf.length > PDF_SIZE_LIMIT ||
    expected > MAX_PDF_PAGES ||
    !pdf.subarray(0, 5).equals(Buffer.from('%PDF-')) ||
    pages !== expected
  )
    throw new Error('Unexpected presentation PDF.')
  return pdf
}

/** Isolated, scriptless print with no files, preload, profile cookies or network. */
export const renderPresentationPdf = async (deck: PresentationDeck): Promise<Buffer> => {
  const url = `data:text/html;charset=utf-8;base64,${Buffer.from(presentationDocument(deck)).toString('base64')}`
  const isolated = session.fromPartition('nexuus-presentation-print', { cache: false })
  isolated.webRequest.onBeforeRequest((request, respond) =>
    respond({ cancel: request.url !== url }),
  )
  isolated.setPermissionCheckHandler(() => false)
  isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  const printWindow = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    width: 1280,
    height: 720,
    webPreferences: {
      session: isolated,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      devTools: false,
      backgroundThrottling: false,
    },
  })
  const contents = printWindow.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-frame-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event) => event.preventDefault())

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('Presentation rendering timed out.')),
      PRINT_TIMEOUT_MS,
    )
  })
  const render = async (): Promise<Buffer> => {
    await printWindow.loadURL(url)
    const pdf = await contents.printToPDF({
      preferCSSPageSize: true,
      printBackground: true,
      margins: { left: 0, right: 0, top: 0, bottom: 0 },
      generateTaggedPDF: true,
    })
    return checkedPdf(pdf, deck.slides.length)
  }
  try {
    return await Promise.race([render(), timeout])
  } finally {
    clearTimeout(timer)
    if (!printWindow.isDestroyed()) printWindow.destroy()
    // Do not leave a request handler holding the data URL after the print.
    isolated.webRequest.onBeforeRequest(null)
  }
}

/** A native-selected new file only. No overwrite, temporary HTML/PDF or path echo. */
export const writeNewPresentationPdf = async (path: string, pdf: Buffer): Promise<void> => {
  const file = await open(path, 'wx', 0o600)
  try {
    await file.writeFile(pdf)
    await file.sync()
    await file.close()
  } catch (error) {
    // Remove a partial output only when the filename still names our descriptor.
    try {
      const created = await file.stat({ bigint: true })
      const current = await stat(path, { bigint: true })
      if (created.ino !== 0n && created.ino === current.ino && created.dev === current.dev)
        await unlink(path)
    } catch {
      // Preserve the original write error and never remove an unverified target.
    } finally {
      await file.close().catch(() => {})
    }
    throw error
  }
}
