// @vitest-environment node
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { AppInfo, InboxItem } from '../shared/ipc-contract'
import type { ModelErrorKind } from '../shared/model'
import type { DataSourceApi } from './data-source'
import {
  guardIpcHandler,
  guardIpcHandlerAsync,
  handleCheckDataSource,
  handleDeleteSecret,
  handleGetDataSource,
  handleGetSecret,
  handleGetVersion,
  handleHasSecret,
  handleListInbox,
  handleModelChat,
  handlePickDataSource,
  handleSetDataSource,
  handleSetSecret,
} from './ipc'
import type { ModelClient } from './model/model-client'
import { SecretReadError, SecretStorageUnavailableError, type SecretStore } from './secrets/secrets'
import type { NavigationTargets } from './security'

const appFileUrl = pathToFileURL('C:/app/out/renderer/index.html').toString()
const devServerUrl = 'http://localhost:5173'

const navigationTargets: NavigationTargets = { appFileUrl, devServerUrl }

const appInfo: AppInfo = {
  version: '1.2.3',
  electron: '45.6.1',
  chrome: '140.0.0.0',
  node: '24.0.0',
  platform: 'win32',
}

const request = (overrides: {
  senderUrl?: string | null
  payload?: unknown
}): ReturnType<typeof handleGetVersion> =>
  handleGetVersion({
    senderUrl: overrides.senderUrl === undefined ? appFileUrl : overrides.senderUrl,
    payload: overrides.payload,
    appInfo,
    navigationTargets,
  })

describe('handleGetVersion', () => {
  it('returns the app info for the trusted app file sender', () => {
    expect(request({})).toEqual({ ok: true, data: appInfo })
  })

  it('returns the app info for a page on the dev server origin', () => {
    expect(request({ senderUrl: `${devServerUrl}/src/index.html` })).toEqual({
      ok: true,
      data: appInfo,
    })
  })

  it('rejects a foreign sender before looking at the payload', () => {
    expect(request({ senderUrl: 'https://evil.example/', payload: { injected: true } })).toEqual({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
    })
  })

  it('rejects a request without a sender frame', () => {
    const result = request({ senderUrl: null })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('UNTRUSTED_SENDER')
    }
  })

  it('rejects a payload that does not match the zod schema', () => {
    const result = request({ payload: { unexpected: true } })

    expect(result).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
  })

  it('keeps the typed code and message through the guarded handler', () => {
    const result = guardIpcHandler(() => request({ payload: { unexpected: true } }))

    expect(result).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
  })

  it('turns an unexpected exception into an INTERNAL envelope without leaking it', () => {
    const secret = 'C:/private/path.ts:42 at handleGetVersion'
    const result = guardIpcHandler<AppInfo>(() => {
      throw new Error(secret)
    })

    expect(result).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
    expect(JSON.stringify(result)).not.toContain(secret)
  })
})

const inboxItems: InboxItem[] = [
  {
    id: 'welcome',
    title: 'Welcome to Nexuus',
    body: 'Your desk is local.',
    source: 'Nexuus',
    receivedAt: 1_767_000_000_000,
    read: false,
  },
]

const inboxRequest = (overrides: {
  senderUrl?: string | null
  payload?: unknown
  listInbox?: () => InboxItem[]
}): ReturnType<typeof handleListInbox> =>
  handleListInbox({
    senderUrl: overrides.senderUrl === undefined ? appFileUrl : overrides.senderUrl,
    payload: overrides.payload,
    navigationTargets,
    listInbox: overrides.listInbox ?? (() => inboxItems),
  })

describe('handleListInbox', () => {
  it('returns the inbox rows for the trusted app file sender', () => {
    expect(inboxRequest({})).toEqual({ ok: true, data: inboxItems })
  })

  it('returns the inbox rows for a page on the dev server origin', () => {
    expect(inboxRequest({ senderUrl: `${devServerUrl}/src/index.html` })).toEqual({
      ok: true,
      data: inboxItems,
    })
  })

  it('rejects a foreign sender without reading the store', () => {
    let reads = 0
    const result = inboxRequest({
      senderUrl: 'https://evil.example/',
      payload: { injected: true },
      listInbox: () => {
        reads += 1
        return inboxItems
      },
    })

    expect(result).toEqual({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
    })
    expect(reads).toBe(0)
  })

  it('rejects a request without a sender frame', () => {
    const result = inboxRequest({ senderUrl: null })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('UNTRUSTED_SENDER')
    }
  })

  it('rejects a payload that is not void', () => {
    expect(inboxRequest({ payload: { unexpected: true } })).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
  })

  it('turns a store failure into an INTERNAL envelope without leaking it', () => {
    const secret = 'C:/private/nexuus.db: inbox read failed'
    const result = guardIpcHandler(() =>
      inboxRequest({
        listInbox: () => {
          throw new Error(secret)
        },
      }),
    )

    expect(result).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
    expect(JSON.stringify(result)).not.toContain(secret)
  })
})

const makeSecretStore = (overrides: Partial<SecretStore> = {}): SecretStore => ({
  set: () => undefined,
  get: () => null,
  has: () => false,
  delete: () => false,
  ...overrides,
})

const secretInput = (overrides: {
  senderUrl?: string | null
  payload?: unknown
  secrets?: SecretStore
}): Parameters<typeof handleSetSecret>[0] => ({
  senderUrl: overrides.senderUrl === undefined ? appFileUrl : overrides.senderUrl,
  payload: overrides.payload,
  navigationTargets,
  secrets: overrides.secrets ?? makeSecretStore(),
})

describe('secret IPC handlers', () => {
  it('sets a secret for the trusted app file sender', () => {
    const calls: [string, string][] = []
    const result = handleSetSecret(
      secretInput({
        payload: { name: 'openai', value: 'sk-first' },
        secrets: makeSecretStore({
          set: (name, value) => {
            calls.push([name, value])
          },
        }),
      }),
    )

    expect(result).toEqual({ ok: true, data: { name: 'openai' } })
    expect(calls).toEqual([['openai', 'sk-first']])
  })

  it('gets a secret and reports a missing name as null', () => {
    const secrets = makeSecretStore({ get: (name) => (name === 'openai' ? 'sk-first' : null) })

    expect(handleGetSecret(secretInput({ payload: { name: 'openai' }, secrets }))).toEqual({
      ok: true,
      data: { name: 'openai', value: 'sk-first' },
    })
    expect(handleGetSecret(secretInput({ payload: { name: 'missing' }, secrets }))).toEqual({
      ok: true,
      data: { name: 'missing', value: null },
    })
  })

  it('reports whether a secret exists without returning its value', () => {
    const secrets = makeSecretStore({ has: (name) => name === 'openai' })

    expect(handleHasSecret(secretInput({ payload: { name: 'openai' }, secrets }))).toEqual({
      ok: true,
      data: { name: 'openai', exists: true },
    })
    expect(handleHasSecret(secretInput({ payload: { name: 'missing' }, secrets }))).toEqual({
      ok: true,
      data: { name: 'missing', exists: false },
    })
  })

  it('deletes a secret and reports whether it existed', () => {
    const secrets = makeSecretStore({ delete: (name) => name === 'openai' })

    expect(handleDeleteSecret(secretInput({ payload: { name: 'openai' }, secrets }))).toEqual({
      ok: true,
      data: { name: 'openai', deleted: true },
    })
    expect(handleDeleteSecret(secretInput({ payload: { name: 'missing' }, secrets }))).toEqual({
      ok: true,
      data: { name: 'missing', deleted: false },
    })
  })

  it('rejects a foreign sender without touching the secret store', () => {
    let calls = 0
    const secrets = makeSecretStore({
      set: () => {
        calls += 1
      },
      get: () => {
        calls += 1
        return null
      },
      has: () => {
        calls += 1
        return false
      },
      delete: () => {
        calls += 1
        return false
      },
    })
    const payload = { name: 'openai', value: 'sk-first' }

    expect(
      handleSetSecret(secretInput({ senderUrl: 'https://evil.example/', payload, secrets })),
    ).toEqual({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
    })
    expect(
      handleGetSecret(secretInput({ senderUrl: 'https://evil.example/', payload, secrets })),
    ).toEqual({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
    })
    expect(
      handleHasSecret(secretInput({ senderUrl: 'https://evil.example/', payload, secrets })),
    ).toEqual({ ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } })
    expect(
      handleDeleteSecret(secretInput({ senderUrl: 'https://evil.example/', payload, secrets })),
    ).toEqual({ ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } })
    expect(calls).toBe(0)
  })

  it('rejects invalid payloads before encrypting anything', () => {
    let calls = 0
    const secrets = makeSecretStore({
      set: () => {
        calls += 1
      },
    })

    expect(
      handleSetSecret(secretInput({ payload: { name: '', value: 'sk-first' }, secrets })),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
    expect(
      handleSetSecret(secretInput({ payload: { name: '   ', value: 'sk-first' }, secrets })),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
    expect(handleGetSecret(secretInput({ payload: { name: 42 }, secrets }))).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
    expect(handleHasSecret(secretInput({ payload: { name: 42 }, secrets }))).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
    expect(handleDeleteSecret(secretInput({ payload: null, secrets }))).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
    expect(calls).toBe(0)
  })

  it('reports unavailable encryption instead of falling back to plaintext', () => {
    const secrets = makeSecretStore({
      set: () => {
        throw new SecretStorageUnavailableError()
      },
      get: () => {
        throw new SecretStorageUnavailableError()
      },
    })
    const expected = {
      ok: false,
      error: {
        code: 'INTERNAL',
        message: 'Secret storage is unavailable on this machine.',
      },
    }

    expect(
      handleSetSecret(secretInput({ payload: { name: 'openai', value: 'sk-first' }, secrets })),
    ).toEqual(expected)
    expect(handleGetSecret(secretInput({ payload: { name: 'openai' }, secrets }))).toEqual(expected)
  })

  it('maps an unreadable stored secret to its own INTERNAL message', () => {
    const secrets = makeSecretStore({
      get: () => {
        throw new SecretReadError()
      },
    })

    expect(handleGetSecret(secretInput({ payload: { name: 'openai' }, secrets }))).toEqual({
      ok: false,
      error: {
        code: 'INTERNAL',
        message: 'The saved secret could not be read from secure storage.',
      },
    })
  })

  it('turns an unexpected secret store failure into an INTERNAL envelope without leaking it', () => {
    const leak = 'C:/private/nexuus.db: decrypt failed'
    const result = guardIpcHandler(() =>
      handleSetSecret(
        secretInput({
          payload: { name: 'openai', value: 'sk-first' },
          secrets: makeSecretStore({
            set: () => {
              throw new Error(leak)
            },
          }),
        }),
      ),
    )

    expect(result).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
    expect(JSON.stringify(result)).not.toContain(leak)
  })
})

const defaultDataSourcePath = 'C:/nexuus-data'

const makeDataSource = (overrides: Partial<DataSourceApi> = {}): DataSourceApi => ({
  get: () => ({ path: defaultDataSourcePath, isDefault: true }),
  set: (path) => ({ path: path ?? defaultDataSourcePath }),
  pick: async () => null,
  check: async () => ({ status: 'missing' }),
  ...overrides,
})

const dataSourceInput = (overrides: {
  senderUrl?: string | null
  payload?: unknown
  dataSource?: DataSourceApi
}): Parameters<typeof handleGetDataSource>[0] => ({
  senderUrl: overrides.senderUrl === undefined ? appFileUrl : overrides.senderUrl,
  payload: overrides.payload,
  navigationTargets,
  dataSource: overrides.dataSource ?? makeDataSource(),
})

describe('data source IPC handlers', () => {
  it('returns the current source for the trusted sender', () => {
    expect(handleGetDataSource(dataSourceInput({}))).toEqual({
      ok: true,
      data: { path: defaultDataSourcePath, isDefault: true },
    })
  })

  it('stores a chosen folder and the default', () => {
    const stored: (string | null)[] = []
    const dataSource = makeDataSource({
      set: (path) => {
        stored.push(path)
        return { path: path ?? defaultDataSourcePath }
      },
    })

    expect(
      handleSetDataSource(dataSourceInput({ payload: { path: 'D:/work/notes' }, dataSource })),
    ).toEqual({ ok: true, data: { path: 'D:/work/notes' } })
    expect(handleSetDataSource(dataSourceInput({ payload: { path: null }, dataSource }))).toEqual({
      ok: true,
      data: { path: defaultDataSourcePath },
    })
    expect(stored).toEqual(['D:/work/notes', null])
  })

  it('returns the picked folder and null when cancelled', async () => {
    expect(
      await handlePickDataSource(
        dataSourceInput({ dataSource: makeDataSource({ pick: async () => 'D:/picked' }) }),
      ),
    ).toEqual({ ok: true, data: { path: 'D:/picked' } })

    expect(await handlePickDataSource(dataSourceInput({}))).toEqual({
      ok: true,
      data: { path: null },
    })
  })

  it('rejects a foreign sender without touching the data source', () => {
    let calls = 0
    const dataSource = makeDataSource({
      get: () => {
        calls += 1
        return { path: defaultDataSourcePath, isDefault: true }
      },
      set: (path) => {
        calls += 1
        return { path: path ?? defaultDataSourcePath }
      },
    })

    expect(
      handleGetDataSource(dataSourceInput({ senderUrl: 'https://evil.example/', dataSource })),
    ).toEqual({ ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } })
    expect(
      handleSetDataSource(
        dataSourceInput({
          senderUrl: 'https://evil.example/',
          payload: { path: 'D:/x' },
          dataSource,
        }),
      ),
    ).toEqual({ ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } })
    expect(calls).toBe(0)
  })

  it('rejects invalid payloads before touching the data source', () => {
    const expected = {
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    }

    expect(handleGetDataSource(dataSourceInput({ payload: { unexpected: true } }))).toEqual(
      expected,
    )
    expect(handleSetDataSource(dataSourceInput({ payload: { path: '' } }))).toEqual(expected)
    expect(handleSetDataSource(dataSourceInput({ payload: { path: 42 } }))).toEqual(expected)
  })

  it('checks the named folder, or the default when path is null', async () => {
    const checked: (string | null)[] = []
    const dataSource = makeDataSource({
      check: async (path) => {
        checked.push(path)
        return path === null ? { status: 'missing' } : { status: 'found' }
      },
    })

    expect(
      await handleCheckDataSource(
        dataSourceInput({ payload: { path: 'D:/work/notes' }, dataSource }),
      ),
    ).toEqual({ ok: true, data: { status: 'found' } })
    expect(
      await handleCheckDataSource(dataSourceInput({ payload: { path: null }, dataSource })),
    ).toEqual({ ok: true, data: { status: 'missing' } })
    expect(checked).toEqual(['D:/work/notes', null])
  })

  it('refuses an untrusted check without inspecting a folder', async () => {
    let calls = 0
    const dataSource = makeDataSource({
      check: async () => {
        calls += 1
        return { status: 'found' }
      },
    })

    expect(
      await handleCheckDataSource(
        dataSourceInput({
          senderUrl: 'https://evil.example/',
          payload: { path: 'D:/x' },
          dataSource,
        }),
      ),
    ).toEqual({ ok: false, error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) } })
    expect(
      await handleCheckDataSource(dataSourceInput({ payload: { path: 42 }, dataSource })),
    ).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
    expect(calls).toBe(0)
  })

  it('turns a picker failure into an INTERNAL envelope without leaking it', async () => {
    const leak = 'C:/private/nexuus.db: dialog failed'
    const result = await guardIpcHandlerAsync(() =>
      handlePickDataSource(
        dataSourceInput({
          dataSource: makeDataSource({
            pick: async () => {
              throw new Error(leak)
            },
          }),
        }),
      ),
    )

    expect(result).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
    expect(JSON.stringify(result)).not.toContain(leak)
  })
})

const makeModel = (overrides: Partial<ModelClient> = {}): ModelClient => ({
  chat: async () => ({ ok: true, data: { text: 'hello', model: 'gpt-4o-mini' } }),
  ...overrides,
})

const modelInput = (overrides: {
  senderUrl?: string | null
  payload?: unknown
  model?: ModelClient
}): Parameters<typeof handleModelChat>[0] => ({
  senderUrl: overrides.senderUrl === undefined ? appFileUrl : overrides.senderUrl,
  payload: overrides.payload,
  navigationTargets,
  model: overrides.model ?? makeModel(),
})

describe('handleModelChat', () => {
  it('returns the reply for the trusted sender', async () => {
    const prompts: string[] = []
    const model = makeModel({
      chat: async (request) => {
        prompts.push(request.prompt)
        return { ok: true, data: { text: 'hi', model: 'corp-large' } }
      },
    })

    expect(await handleModelChat(modelInput({ payload: { prompt: 'Hello' }, model }))).toEqual({
      ok: true,
      data: { text: 'hi', model: 'corp-large' },
    })
    expect(prompts).toEqual(['Hello'])
  })

  it('rejects a foreign sender without calling the model', async () => {
    let calls = 0
    const model = makeModel({
      chat: async () => {
        calls += 1
        return { ok: true, data: { text: 'hi', model: 'm' } }
      },
    })

    expect(
      await handleModelChat(
        modelInput({ senderUrl: 'https://evil.example/', payload: { prompt: 'x' }, model }),
      ),
    ).toEqual({
      ok: false,
      error: { code: 'UNTRUSTED_SENDER', message: expect.any(String) },
    })
    expect(calls).toBe(0)
  })

  it('rejects an invalid payload before calling the model', async () => {
    let calls = 0
    const model = makeModel({
      chat: async () => {
        calls += 1
        return { ok: true, data: { text: 'hi', model: 'm' } }
      },
    })

    expect(await handleModelChat(modelInput({ payload: { prompt: '   ' }, model }))).toEqual({
      ok: false,
      error: { code: 'INVALID_PAYLOAD', message: 'The request payload is not valid.' },
    })
    expect(calls).toBe(0)
  })

  const errorCases: readonly [ModelErrorKind, string, 'base-url' | 'model' | 'key' | undefined][] =
    [
      ['not-configured', 'MODEL_NOT_CONFIGURED', undefined],
      ['timeout', 'MODEL_TIMEOUT', undefined],
      ['unauthorized', 'MODEL_UNAUTHORIZED', 'key'],
      ['rate-limited', 'MODEL_RATE_LIMITED', undefined],
      ['invalid-response', 'MODEL_INVALID_RESPONSE', undefined],
      ['network', 'MODEL_NETWORK', undefined],
      ['provider-error', 'MODEL_PROVIDER_ERROR', undefined],
    ]

  for (const [kind, code, field] of errorCases) {
    it(`maps a model ${kind} error to ${code}`, async () => {
      const model = makeModel({
        chat: async () => ({ ok: false, error: { kind, message: 'The call failed.' } }),
      })

      expect(await handleModelChat(modelInput({ payload: { prompt: 'Hello' }, model }))).toEqual({
        ok: false,
        error: { code, message: 'The call failed.', ...(field ? { field } : {}) },
      })
    })
  }

  it.each([
    ['model', 'The AI provider does not recognise the model "no-such-model" (HTTP 404).'],
    ['base-url', 'The AI provider answered HTTP 404; the base URL is likely not the API base.'],
  ] as const)(
    'carries the %s field from the classifier to the IPC error',
    async (field, message) => {
      const model = makeModel({
        chat: async () => ({ ok: false, error: { kind: 'invalid-response', message, field } }),
      })

      expect(await handleModelChat(modelInput({ payload: { prompt: 'Hello' }, model }))).toEqual({
        ok: false,
        error: { code: 'MODEL_INVALID_RESPONSE', message, field },
      })
    },
  )

  it('turns an unexpected model failure into an INTERNAL envelope without leaking it', async () => {
    const leak = 'C:/private/model.ts:42 at chat'
    const result = await guardIpcHandlerAsync(() =>
      handleModelChat(
        modelInput({
          payload: { prompt: 'Hello' },
          model: makeModel({
            chat: async () => {
              throw new Error(leak)
            },
          }),
        }),
      ),
    )

    expect(result).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: 'The app could not complete the request.' },
    })
    expect(JSON.stringify(result)).not.toContain(leak)
  })
})
