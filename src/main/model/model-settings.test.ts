// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AI_KEY_SECRET_NAME } from '../../shared/first-run'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { setSetting } from '../database/settings-repository'
import { type SecretCipher, SecretReadError, setSecret } from '../secrets/secrets'
import { list } from './model-call-ledger'
import { MISSING_KEY_MESSAGE, UNREADABLE_KEY_MESSAGE } from './model-client'
import {
  createSettingsModelClient,
  DEFAULT_MODEL_NAME,
  ENDPOINT_ENABLED_SETTING_KEY,
  MODEL_BASE_URL_SETTING_KEY,
  MODEL_NAME_SETTING_KEY,
  readModelReadiness,
  resolveModelConfig,
} from './model-settings'

const temporaryDirectories: string[] = []
const openHandles: DatabaseHandle[] = []

const freshDatabase = (): DatabaseHandle => {
  const directory = mkdtempSync(join(tmpdir(), 'nexuus-model-'))
  temporaryDirectories.push(directory)
  const handle = openDatabase(directory)
  openHandles.push(handle)
  return handle
}

afterEach(() => {
  for (const handle of openHandles.splice(0)) {
    handle.close()
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const XOR_KEY = 0x5a
const xor = (value: Buffer): Buffer => Buffer.from(value.map((byte) => byte ^ XOR_KEY))
const xorCipher: SecretCipher = {
  isEncryptionAvailable: () => true,
  encryptString: (value) => xor(Buffer.from(value, 'utf8')),
  decryptString: (value) => xor(value).toString('utf8'),
}

const source = (settings: Record<string, string>, secrets: Record<string, string> = {}) => ({
  getSetting: (key: string) => settings[key] ?? null,
  getSecret: (name: string) => secrets[name] ?? null,
})

describe('resolveModelConfig', () => {
  it('reads the endpoint, model and key from their stores', () => {
    expect(
      resolveModelConfig(
        source(
          {
            [MODEL_BASE_URL_SETTING_KEY]: 'https://llm.example/v1',
            [MODEL_NAME_SETTING_KEY]: 'corp-large',
          },
          { [AI_KEY_SECRET_NAME]: 'sk-corp' },
        ),
      ),
    ).toEqual({
      baseUrl: 'https://llm.example/v1',
      model: 'corp-large',
      apiKey: 'sk-corp',
      disabled: false,
    })
  })

  it('defaults the model and leaves the endpoint unconfigured', () => {
    expect(resolveModelConfig(source({}))).toEqual({
      baseUrl: '',
      model: DEFAULT_MODEL_NAME,
      apiKey: null,
      disabled: false,
    })
  })

  it('treats the master switch being off as no endpoint', () => {
    expect(
      resolveModelConfig(
        source({
          [ENDPOINT_ENABLED_SETTING_KEY]: '0',
          [MODEL_BASE_URL_SETTING_KEY]: 'https://x/v1',
        }),
      ).baseUrl,
    ).toBe('')
  })

  it('trims saved values and treats a blank model as unset', () => {
    expect(
      resolveModelConfig(
        source({
          [MODEL_BASE_URL_SETTING_KEY]: '  https://llm.example/v1  ',
          [MODEL_NAME_SETTING_KEY]: '   ',
        }),
      ),
    ).toEqual({
      baseUrl: 'https://llm.example/v1',
      model: DEFAULT_MODEL_NAME,
      apiKey: null,
      disabled: false,
    })
  })
})

describe('createSettingsModelClient', () => {
  it('reads the endpoint, model and key from the local database and secret store', async () => {
    const database = freshDatabase()
    setSetting(database, MODEL_BASE_URL_SETTING_KEY, 'https://corp.example/v1')
    setSetting(database, MODEL_NAME_SETTING_KEY, 'corp-large')
    // The same name Arrival writes when the user saves the key.
    setSecret(database, xorCipher, AI_KEY_SECRET_NAME, 'sk-corp')
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    const client = createSettingsModelClient(database, xorCipher, {
      fetch: fetchMock,
      timeoutMs: 1000,
    })
    const outcome = await client.chat({ prompt: 'Hello' })

    expect(outcome).toEqual({ ok: true, data: { text: 'ok', model: 'corp-large' } })
    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe('https://corp.example/v1/chat/completions')
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer sk-corp')
  })

  it('applies a saved endpoint to the next call without a restart', async () => {
    const database = freshDatabase()
    setSecret(database, xorCipher, AI_KEY_SECRET_NAME, 'sk-corp')
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    )
    const client = createSettingsModelClient(database, xorCipher, {
      fetch: fetchMock,
      timeoutMs: 1000,
    })

    setSetting(database, MODEL_BASE_URL_SETTING_KEY, 'https://first.example/v1')
    await client.chat({ prompt: 'One' })
    setSetting(database, MODEL_BASE_URL_SETTING_KEY, 'https://second.example/v1')
    await client.chat({ prompt: 'Two' })

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://first.example/v1/chat/completions',
      'https://second.example/v1/chat/completions',
    ])
  })

  it('stops the next call when the master switch is turned off', async () => {
    const database = freshDatabase()
    setSetting(database, MODEL_BASE_URL_SETTING_KEY, 'https://corp.example/v1')
    setSecret(database, xorCipher, AI_KEY_SECRET_NAME, 'sk-corp')
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    )
    const client = createSettingsModelClient(database, xorCipher, {
      fetch: fetchMock,
      timeoutMs: 1000,
    })

    expect((await client.chat({ prompt: 'One' })).ok).toBe(true)
    setSetting(database, ENDPOINT_ENABLED_SETTING_KEY, '0')
    expect(await client.chat({ prompt: 'Two' })).toEqual({
      ok: false,
      error: { kind: 'not-configured', message: 'AI calls are turned off in settings.' },
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reports an unreadable stored secret with its own message', async () => {
    const database = freshDatabase()
    setSecret(database, xorCipher, AI_KEY_SECRET_NAME, 'sk-corp')
    const cipher = {
      ...xorCipher,
      decryptString: () => {
        throw new Error('gone')
      },
    }
    const outcome = await createSettingsModelClient(database, cipher, {
      fetch: vi.fn<typeof fetch>(),
      timeoutMs: 1000,
    }).chat({ prompt: 'Hello' })
    expect(outcome).toEqual({
      ok: false,
      error: { kind: 'not-configured', message: UNREADABLE_KEY_MESSAGE },
    })
  })

  it('treats a keychain backend that throws as an unreadable secret', async () => {
    const database = freshDatabase()
    setSecret(database, xorCipher, AI_KEY_SECRET_NAME, 'sk-corp')
    const cipher = {
      ...xorCipher,
      isEncryptionAvailable: () => {
        throw new Error('keychain exploded')
      },
    }
    const outcome = await createSettingsModelClient(database, cipher, {
      fetch: vi.fn<typeof fetch>(),
      timeoutMs: 1000,
    }).chat({ prompt: 'Hello' })
    expect(outcome).toEqual({
      ok: false,
      error: { kind: 'not-configured', message: UNREADABLE_KEY_MESSAGE },
    })
  })

  it('asks for the key when a base URL is saved but no key is', async () => {
    const database = freshDatabase()
    setSetting(database, MODEL_BASE_URL_SETTING_KEY, 'https://corp.example/v1')
    const fetchMock = vi.fn<typeof fetch>()
    const outcome = await createSettingsModelClient(database, xorCipher, {
      fetch: fetchMock,
      timeoutMs: 1000,
    }).chat({ prompt: 'Hello' })
    expect(outcome).toEqual({
      ok: false,
      error: { kind: 'not-configured', message: MISSING_KEY_MESSAGE },
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('records a connection test in the ledger before the request leaves', async () => {
    const database = freshDatabase()
    setSetting(database, MODEL_BASE_URL_SETTING_KEY, 'https://corp.example/v1')
    setSecret(database, xorCipher, AI_KEY_SECRET_NAME, 'sk-corp')
    let rowsAtFetch: unknown[] = []
    const fetchMock = vi.fn<typeof fetch>(async () => {
      // A row that exists here was written before any egress happened.
      rowsAtFetch = list(database)
      return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const outcome = await createSettingsModelClient(database, xorCipher, {
      fetch: fetchMock,
      timeoutMs: 1000,
    }).chat({ prompt: 'Reply with OK.', purpose: 'model_chat' })

    expect(outcome).toEqual({ ok: true, data: { text: 'OK', model: DEFAULT_MODEL_NAME } })
    expect(rowsAtFetch).toMatchObject([
      { endpoint: 'https://corp.example', purpose: 'model_chat', outcome: 'in_progress' },
    ])
    expect(list(database)).toMatchObject([{ outcome: 'complete' }])
  })

  it('gives each transport cause its own next step, not the bare fetch message', async () => {
    const database = freshDatabase()
    setSetting(database, MODEL_BASE_URL_SETTING_KEY, 'https://corp.example/v1')
    setSecret(database, xorCipher, AI_KEY_SECRET_NAME, 'sk-corp')
    const messageFor = async (code: string): Promise<string | undefined> => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockRejectedValue(
          new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) }),
        )
      const outcome = await createSettingsModelClient(database, xorCipher, {
        fetch: fetchMock,
        timeoutMs: 1000,
      }).chat({ prompt: 'Hello' })
      return outcome.ok ? undefined : outcome.error.message
    }

    expect(await messageFor('ECONNREFUSED')).toBe(
      'The AI provider refused the connection; check the base URL and that the server is running.',
    )
    expect(await messageFor('ENOTFOUND')).toBe(
      'The AI provider host could not be found; check the base URL.',
    )
    // The negative control: a request that was sent and then reset is not unreachable.
    expect(await messageFor('ECONNRESET')).toBe(
      'The AI provider did not answer; check the network connection and try again.',
    )
  })
})

describe('the AI key secret name', () => {
  it('reads the key under the same name Arrival writes', async () => {
    const database = freshDatabase()
    setSetting(database, MODEL_BASE_URL_SETTING_KEY, 'https://corp.example/v1')
    // Arrival saves the key through window.desk.setSecret(AI_KEY_SECRET_NAME, ...).
    setSecret(database, xorCipher, AI_KEY_SECRET_NAME, 'sk-arrival')
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    const outcome = await createSettingsModelClient(database, xorCipher, {
      fetch: fetchMock,
      timeoutMs: 1000,
    }).chat({ prompt: 'Hello' })

    expect(outcome.ok).toBe(true)
    const init = fetchMock.mock.calls[0]?.[1]
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer sk-arrival')
  })
})

describe('readModelReadiness', () => {
  it('reports the first thing that would block a call, in the client order: key, then endpoint', () => {
    expect(readModelReadiness(source({}))).toBe('no-key')
    expect(readModelReadiness(source({ [ENDPOINT_ENABLED_SETTING_KEY]: '0' }))).toBe('off')
    expect(readModelReadiness(source({ [MODEL_BASE_URL_SETTING_KEY]: 'not a url' }))).toBe('no-key')
    expect(
      readModelReadiness(
        source({ [MODEL_BASE_URL_SETTING_KEY]: 'not a url' }, { [AI_KEY_SECRET_NAME]: 'sk-corp' }),
      ),
    ).toBe('invalid-endpoint')
    expect(
      readModelReadiness(source({ [MODEL_BASE_URL_SETTING_KEY]: 'https://llm.example/v1' })),
    ).toBe('no-key')
  })

  it('is ready with a hosted endpoint and a key, or a local endpoint alone', () => {
    expect(
      readModelReadiness(
        source(
          { [MODEL_BASE_URL_SETTING_KEY]: 'https://llm.example/v1' },
          { [AI_KEY_SECRET_NAME]: 'sk-corp' },
        ),
      ),
    ).toBe('ready')
    expect(
      readModelReadiness(source({ [MODEL_BASE_URL_SETTING_KEY]: 'http://127.0.0.1:11434/v1' })),
    ).toBe('ready')
  })

  // Pins W1: main reads the stored key even for a local endpoint, so an
  // unreadable key must never be reported as ready.
  it('reports a stored key that cannot be decrypted, local endpoint included', () => {
    for (const base of ['https://llm.example/v1', 'http://127.0.0.1:11434/v1']) {
      expect(
        readModelReadiness({
          getSetting: (key) => (key === MODEL_BASE_URL_SETTING_KEY ? base : null),
          getSecret: () => {
            throw new SecretReadError()
          },
        }),
      ).toBe('unreadable-key')
    }
  })
})
