import type { DatabaseHandle } from '../database/database'
import { getSetting } from '../database/settings-repository'
import { getSecret, type SecretCipher } from '../secrets/secrets'
import {
  createModelClient,
  DEFAULT_MODEL_TIMEOUT_MS,
  type ModelClient,
  type ModelConfig,
} from './model-client'

/**
 * Where the model client reads its connection from. The names mirror the
 * legacy Python adapter (`llm_base`, `llm_model`, `llm_key`) so a ported
 * setting keeps its meaning. The key is a secret row (safeStorage ciphertext),
 * never a plain `meta` value.
 */
export const MODEL_BASE_URL_SETTING_KEY = 'llm_base'
export const MODEL_NAME_SETTING_KEY = 'llm_model'
export const MODEL_API_KEY_SECRET_NAME = 'llm_key'

/**
 * The legacy adapter's default model. The base URL has no default: an empty
 * base is the documented "no AI connection saved" state, so the app never
 * silently calls an endpoint the user did not choose.
 */
export const DEFAULT_MODEL_NAME = 'gpt-4o-mini'

/** The stores one config resolution needs; small enough to fake in tests. */
export interface ModelSettingsSource {
  getSetting(key: string): string | null
  getSecret(name: string): string | null
}

export type ResolvedModelConfig = ModelConfig

/** Reads the connection settings, resolving an empty model to the default. */
export const resolveModelConfig = (source: ModelSettingsSource): ResolvedModelConfig => ({
  baseUrl: (source.getSetting(MODEL_BASE_URL_SETTING_KEY) ?? '').trim(),
  model: (source.getSetting(MODEL_NAME_SETTING_KEY) ?? '').trim() || DEFAULT_MODEL_NAME,
  apiKey: source.getSecret(MODEL_API_KEY_SECRET_NAME),
})

/** Only the ORM is needed, so tests can pass a handle without a real file. */
export type ModelDatabase = Pick<DatabaseHandle, 'orm'>

export interface ModelClientOptions {
  readonly fetch?: typeof fetch
  readonly timeoutMs?: number
}

/**
 * The production model client: settings and the encrypted key are read from
 * the local database on every call, so saving a connection applies at once.
 */
export const createSettingsModelClient = (
  database: ModelDatabase,
  cipher: SecretCipher,
  options: ModelClientOptions = {},
): ModelClient =>
  createModelClient({
    readConfig: () =>
      resolveModelConfig({
        getSetting: (key) => getSetting(database, key),
        getSecret: (name) => getSecret(database, cipher, name),
      }),
    fetch: options.fetch ?? fetch,
    timeoutMs: options.timeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS,
  })
