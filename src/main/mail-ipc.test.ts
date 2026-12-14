// @vitest-environment node
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { MailStateView } from '../shared/mail'
import { handleMailRequest, type MailAction } from './ipc'
import { MailFolderError } from './mail/mail-core'
import type { MailService } from './mail/mail-service'
import type { NavigationTargets } from './security'

const navigationTargets: NavigationTargets = {
  appFileUrl: pathToFileURL('C:/app/out/renderer/index.html').toString(),
  devServerUrl: 'http://localhost:5173',
}
const senderUrl = navigationTargets.appFileUrl
const state: MailStateView = {
  status: {
    state: 'unconfigured',
    folder: null,
    checkedAt: null,
    messages: 0,
    unparsed: 0,
    filed: 0,
    lastError: '',
  },
  templateUrl: '',
  importUrl: 'https://make.powerautomate.com/import',
  signInUrl: 'https://make.powerautomate.com/',
  selfAddress: '',
  observedOutbound: false,
}

const fakeMail = (overrides: Partial<MailService> = {}): MailService => ({
  getState: () => state,
  setFolder: vi.fn(async () => state),
  poll: vi.fn(async () => state),
  markHandled: vi.fn(() => true),
  markThreadHandled: vi.fn(() => true),
  markThreadHandledRef: vi.fn(() => true),
  connect: vi.fn(async () => ({ opened: true, packagePath: null })),
  downloadFlow: vi.fn(async () => ({ saved: true, path: 'C:/Downloads/flow.zip' })),
  start: () => {},
  stop: () => {},
  ...overrides,
})

const request = (
  action: MailAction,
  options: {
    payload?: unknown
    senderUrl?: string | null
    mail?: MailService
    pickMailFolder?: () => Promise<string | null>
  } = {},
) =>
  handleMailRequest({
    senderUrl: options.senderUrl === undefined ? senderUrl : options.senderUrl,
    payload: options.payload,
    action,
    navigationTargets,
    mail: options.mail ?? fakeMail(),
    pickMailFolder: options.pickMailFolder ?? (async () => null),
  })

describe('handleMailRequest', () => {
  it('refuses a sender outside the app', async () => {
    const result = await request('get-state', { senderUrl: 'https://evil.test/' })
    expect(result).toMatchObject({ ok: false, error: { code: 'UNTRUSTED_SENDER' } })
  })

  it('returns the mail state for a trusted sender', async () => {
    expect(await request('get-state')).toEqual({ ok: true, data: state })
  })

  it('rejects a malformed folder payload', async () => {
    const mail = fakeMail()
    const result = await request('set-folder', { payload: { path: 42 }, mail })
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
    expect(mail.setFolder).not.toHaveBeenCalled()
  })

  it('picks a folder through the dialog and saves it', async () => {
    const mail = fakeMail()
    const result = await request('pick-folder', {
      payload: undefined,
      mail,
      pickMailFolder: async () => 'C:/mail',
    })
    expect(result).toEqual({ ok: true, data: state })
    expect(mail.setFolder).toHaveBeenCalledWith('C:/mail')
  })

  it('keeps the current state when the folder dialog is cancelled', async () => {
    const mail = fakeMail()
    expect(await request('pick-folder', { mail })).toEqual({ ok: true, data: state })
    expect(mail.setFolder).not.toHaveBeenCalled()
  })

  it('reports a missing inbox line instead of a false success', async () => {
    const mail = fakeMail({ markHandled: () => false })
    const result = await request('mark-handled', {
      payload: { itemId: 'mail-thread:x' },
      mail,
    })
    expect(result).toMatchObject({ ok: false, error: { code: 'MAIL_ITEM_NOT_FOUND' } })
  })

  it('maps a typed folder error onto the envelope code', async () => {
    const mail = fakeMail({
      setFolder: async () => {
        throw new MailFolderError('invalid_path', 'That mail folder path is not valid.')
      },
    })
    const result = await request('set-folder', { payload: { path: 'C:/x' }, mail })
    expect(result).toMatchObject({ ok: false, error: { code: 'MAIL_FOLDER_INVALID' } })
  })

  it('runs Connect and returns the revealed package path', async () => {
    const mail = fakeMail({
      connect: async () => ({ opened: true, packagePath: 'C:/Downloads/flow.zip' }),
    })
    expect(await request('connect', { mail })).toEqual({
      ok: true,
      data: { opened: true, packagePath: 'C:/Downloads/flow.zip' },
    })
  })
})
