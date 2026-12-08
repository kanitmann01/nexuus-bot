// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AI_KEY_SECRET_NAME } from '../../shared/first-run'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { setSetting } from '../database/settings-repository'
import { type SecretCipher, setSecret } from '../secrets/secrets'
import {
  createSettingsModelClient,
  DEFAULT_MODEL_NAME,
  MODEL_BASE_URL_SETTING_KEY,
  MODEL_NAME_SETTING_KEY,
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
    ).toEqual({ baseUrl: 'https://llm.example/v1', model: 'corp-large', apiKey: 'sk-corp' })
  })

  it('defaults the model and leaves the endpoint unconfigured', () => {
    expect(resolveModelConfig(source({}))).toEqual({
      baseUrl: '',
      model: DEFAULT_MODEL_NAME,
      apiKey: null,
    })
  })

  it('trims saved values and treats a blank model as unset', () => {
    expect(
      resolveModelConfig(
        source({
          [MODEL_BASE_URL_SETTING_KEY]: '  https://llm.example/v1  ',
          [MODEL_NAME_SETTING_KEY]: '   ',
        }),
      ),
    ).toEqual({ baseUrl: 'https://llm.example/v1', model: DEFAULT_MODEL_NAME, apiKey: null })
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
