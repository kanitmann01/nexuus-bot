// @vitest-environment node
// RED tests for #41 "Approval card for proposed actions" - the injectable confirmation seam.
// Contract source: issue #41's newest (settled pre-build review) comment. It rejects a
// Playwright-undrivable native dialog: main injects a `dialog.showMessageBox`-shaped loader (the
// `data-source.ts:24-27` pattern) and a packaged E2E run may set NEXUUS_E2E_AUTO_CONFIRM, read once
// at startup from `process.env` only. The renderer can never set it.
//
// ASSUMED:
//   ./action-confirm exports createActionConfirm({ showMessageBox, env? }) ->
//     { confirm({ action, params }) -> Promise<boolean> }
//   `env` defaults to process.env and is captured at construction.
//   The ask service receives the confirm seam in createAskService({ ..., confirm }).
import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAskService } from '../ask/ask-service'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { inboxItems } from '../database/schema'

type MessageBoxOptions = {
  buttons?: string[]
  defaultId?: number
  cancelId?: number
  message?: string
  detail?: string
  [key: string]: unknown
}
type ShowMessageBox = (options: MessageBoxOptions) => Promise<{ response: number }>
type ConfirmOptions = { showMessageBox: ShowMessageBox; env?: Record<string, string | undefined> }
type Proposal = { action: string; params: { itemId: string } }
type ActionConfirm = { confirm(proposal: Proposal): Promise<boolean> }
type Service = {
  start(input: unknown): Promise<unknown>
  approve(
    input: unknown,
  ): Promise<{ ok: boolean; data?: { status: string }; error?: { code: string } }>
}

const modulePath = './action-confirm'
const create = async (): Promise<(options: ConfirmOptions) => ActionConfirm> =>
  (await import(/* @vite-ignore */ modulePath)).createActionConfirm

const APP_URL = pathToFileURL('/app/out/renderer/index.html').toString()
const navigationTargets = { appFileUrl: APP_URL, devServerUrl: undefined }
const root = resolve(__dirname, '../../..')
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')
const proposal: Proposal = { action: 'inbox.mark_read', params: { itemId: 'welcome' } }
const ENV = 'NEXUUS_E2E_AUTO_CONFIRM'

describe('main-owned native confirmation', () => {
  it('builds a modal Approve/Cancel dialog naming the action and the complete item id', async () => {
    // pins: the authoritative display names exactly what will execute, with full id
    const seen: MessageBoxOptions[] = []
    const showMessageBox = vi.fn(async (options: MessageBoxOptions) => {
      seen.push(options)
      return { response: options.buttons?.indexOf('Approve') ?? 0 }
    })
    const actionConfirm = (await create())({ showMessageBox })
    const itemId = 'a'.repeat(32)
    expect(await actionConfirm.confirm({ action: 'inbox.mark_read', params: { itemId } })).toBe(
      true,
    )
    const options = seen[0] as MessageBoxOptions
    expect(options.buttons).toEqual(expect.arrayContaining(['Approve', 'Cancel']))
    expect(options.buttons?.[options.defaultId ?? -1]).toBe('Cancel')
    expect(options.cancelId).toBe(options.defaultId)
    expect(options.message).toContain('Mark inbox item as read?')
    expect(options.detail).toContain(itemId)
    expect(JSON.stringify(options)).not.toContain('<script')
  })

  it('describes send, reply and file with Cancel still the default', async () => {
    // pins: every mail action names what will happen, and Cancel stays the default
    const seen: MessageBoxOptions[] = []
    const showMessageBox = vi.fn(async (options: MessageBoxOptions) => {
      seen.push(options)
      return { response: options.buttons?.indexOf('Approve') ?? 0 }
    })
    const actionConfirm = (await create())({ showMessageBox })
    const cases = [
      {
        action: 'mail.send',
        params: { to: 'Priya <priya@example.com>', subject: 'Plan', body: 'Line one\nLine two' },
      },
      {
        action: 'mail.reply',
        params: { itemId: 'mail-thread:North contract', body: 'Thanks.' },
        reply: { to: 'Dev Merchant <dev@example.com>', subject: 'Re: North contract' },
      },
      { action: 'mail.file', params: { itemId: 'mail-thread:North contract' } },
    ] as unknown as Proposal[]
    for (const action of cases) expect(await actionConfirm.confirm(action)).toBe(true)
    expect(seen[0]?.message).toBe('Open this email in your mail app?')
    expect(seen[0]?.detail).toBe('To: priya@example.com\nSubject: Plan\n\nLine one\nLine two')
    expect(seen[1]?.message).toBe('Open this reply in your mail app?')
    expect(seen[1]?.detail).toBe(
      'Reply to: Dev Merchant <dev@example.com>\nSubject: Re: North contract\n\nThanks.',
    )
    expect(seen[2]?.message).toBe('File this thread as handled?')
    expect(seen[2]?.detail).toBe(
      'Thread: North contract\nThe item leaves your inbox and will not come back.',
    )
    for (const options of seen) {
      expect(options.buttons?.[options.defaultId ?? -1]).toBe('Cancel')
      expect(options.cancelId).toBe(options.defaultId)
      expect(options.detail).not.toContain('{')
    }
  })

  it.each([
    ['Approve', true], // pins: only an explicit native Approve executes
    ['Cancel', false], // pins: cancel is a refusal
    ['__closed__', false], // pins: close/Escape/unknown response is a refusal
  ] as const)('response %s -> confirm %s', async (choice, expected) => {
    // pins: default/cancel/close can never be read as consent
    const showMessageBox = vi.fn(async (options: MessageBoxOptions) => ({
      response: choice === '__closed__' ? -1 : (options.buttons?.indexOf(choice) ?? -1),
    }))
    const actionConfirm = (await create())({ showMessageBox })
    expect(await actionConfirm.confirm(proposal)).toBe(expected)
  })

  it('reads the auto-confirm env once at construction and bypasses the dialog', async () => {
    // pins: a packaged E2E build can approve without native input, but the decision is fixed
    const env: Record<string, string | undefined> = { [ENV]: '1' }
    const showMessageBox = vi.fn(async () => ({ response: 0 }))
    const actionConfirm = (await create())({ showMessageBox, env })
    env[ENV] = ''
    expect(await actionConfirm.confirm(proposal)).toBe(true)
    expect(await actionConfirm.confirm(proposal)).toBe(true)
    expect(showMessageBox).not.toHaveBeenCalled()
  })

  it('defaults the env to process.env, so a packaged build can set it before startup', async () => {
    // pins: the seam is available in packaged builds, not gated on app.isPackaged
    const previous = process.env[ENV]
    process.env[ENV] = '1'
    try {
      const showMessageBox = vi.fn(async () => ({ response: 1 }))
      const actionConfirm = (await create())({ showMessageBox })
      expect(await actionConfirm.confirm(proposal)).toBe(true)
      expect(showMessageBox).not.toHaveBeenCalled()
    } finally {
      if (previous === undefined) delete process.env[ENV]
      else process.env[ENV] = previous
    }
  })

  it('is read from main only; renderer and preload never mention the env var', () => {
    // pins: a compromised renderer cannot set the E2E auto-confirm switch
    const mainSource = read('src/main/action/action-confirm.ts')
    expect(mainSource).toMatch(
      /process\.env\.NEXUUS_E2E_AUTO_CONFIRM|process\.env\[NEXUUS_E2E_AUTO_CONFIRM\]/,
    )
    expect(mainSource).not.toMatch(/isPackaged/)
    expect(read('src/preload/index.ts')).not.toContain(ENV)
    const rendererRoot = resolve(root, 'src/renderer')
    const rendererFiles = readdirSync(rendererRoot, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.(ts|tsx)$/.test(file))
      .map((file) => join(rendererRoot, file))
    for (const file of rendererFiles) {
      expect(readFileSync(file, 'utf8')).not.toContain(ENV)
    }
  })
})

describe('a throwing confirm seam', () => {
  let tmp: string
  let db: DatabaseHandle
  const sender = new EventEmitter() as EventEmitter & {
    send: ReturnType<typeof vi.fn>
    isDestroyed: () => boolean
  }
  sender.send = vi.fn()
  sender.isDestroyed = () => false

  beforeEach(() => {
    vi.useFakeTimers()
    tmp = mkdtempSync(join(tmpdir(), 'nexuus-confirm-'))
    db = openDatabase(tmp)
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
  })
  afterEach(() => {
    db.close()
    rmSync(tmp, { recursive: true, force: true })
    vi.useRealTimers()
  })

  it('leaves the item unread and never reports executed', async () => {
    // pins: a rejected bridge/dialog cannot be retried into an unconfirmed execution
    const text = `Answer\n\`\`\`nexuus-action\n${JSON.stringify({ action: 'inbox.mark_read', params: { itemId: 'welcome' } })}\n\`\`\`\n`
    const createService = createAskService as unknown as (options: unknown) => Service
    const service = createService({
      provider: {
        chat: vi.fn(),
        stream: async function* () {
          yield { type: 'text', text }
          yield { type: 'complete' }
        },
      },
      navigationTargets,
      database: db,
      confirm: async () => {
        throw new Error('dialog exploded')
      },
    })
    const requestId = '00000000-0000-4000-8000-000000000001'
    await service.start({
      sender,
      senderUrl: APP_URL,
      payload: { requestId, question: 'q' },
    })
    const sent = sender.send.mock.calls.find((call) => call[0] === 'action:proposed')?.[1] as
      | { proposalId: string; payloadHash: string }
      | undefined
    expect(sent).toBeDefined()
    const result = await service.approve({
      sender,
      senderUrl: APP_URL,
      payload: { proposalId: sent?.proposalId, payloadHash: sent?.payloadHash },
    })
    expect(result.ok).toBe(false)
    expect(result.data?.status).not.toBe('executed')
    const row = db.sqlite.prepare('SELECT read FROM inbox_items WHERE id = ?').get('welcome') as {
      read: number
    }
    expect(row.read).toBe(0)
  })
})
