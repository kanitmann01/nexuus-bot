import { AI_KEY_SECRET_NAME } from '../../shared/first-run'
import type { AiReadinessStatus } from '../../shared/ipc-contract'
import { isLoopbackUrl } from '../../shared/loopback'
import type { DatabaseHandle } from '../database/database'
import { getSetting } from '../database/settings-repository'
import { getSecret, type SecretCipher, SecretReadError } from '../secrets/secrets'
import { createModelCallLedger } from './model-call-ledger'
import {
  chatCompletionsUrl,
  createModelClient,
  DEFAULT_MODEL_TIMEOUT_MS,
  type ModelClient,
  type ModelConfig,
} from './model-client'

/**
 * Where the model client reads its connection from. The base URL and model
 * names mirror the legacy Python adapter (`llm_base`, `llm_model`). The key is
 * the same secret Arrival writes through `AI_KEY_SECRET_NAME`, kept in the
 * encrypted secret store and never in a plain `meta` value.
 */
export const MODEL_BASE_URL_SETTING_KEY = 'llm_base'
export const MODEL_NAME_SETTING_KEY = 'llm_model'
/** v0.1.2's master switch for calls to the AI; off means no endpoint is used. */
export const ENDPOINT_ENABLED_SETTING_KEY = 'endpoint_enabled'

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
export const resolveModelConfig = (source: ModelSettingsSource): ResolvedModelConfig => {
  const disabled = source.getSetting(ENDPOINT_ENABLED_SETTING_KEY) === '0'
  return {
    baseUrl: disabled ? '' : (source.getSetting(MODEL_BASE_URL_SETTING_KEY) ?? '').trim(),
    model: (source.getSetting(MODEL_NAME_SETTING_KEY) ?? '').trim() || DEFAULT_MODEL_NAME,
    apiKey: source.getSecret(AI_KEY_SECRET_NAME),
    disabled,
  }
}

/** Only the ORM is needed, so tests can pass a handle without a real file. */
export type ModelDatabase = Pick<DatabaseHandle, 'orm'>

/**
 * Whether a call could be made right now, without sending the key anywhere.
 * It follows the model client's own order: the master switch, a usable base
 * URL, then a key (not needed for a local server). Resolving the config reads
 * the stored key, so a key that exists but cannot be decrypted is its own
 * answer rather than a false `ready`.
 */
export const readModelReadiness = (source: ModelSettingsSource): AiReadinessStatus => {
  // The master switch is checked before the key is read: with calls off, a
  // broken key is not what blocks the user.
  if (source.getSetting(ENDPOINT_ENABLED_SETTING_KEY) === '0') return 'off'
  try {
    const config = resolveModelConfig(source)
    if (config.disabled) return 'off'
    if (!config.baseUrl) return 'no-endpoint'
    if (chatCompletionsUrl(config.baseUrl) === null) return 'invalid-endpoint'
    if (!config.apiKey?.trim() && !isLoopbackUrl(config.baseUrl)) return 'no-key'
    return 'ready'
  } catch (error) {
    return error instanceof SecretReadError ? 'unreadable-key' : 'unknown'
  }
}

export interface ModelClientOptions {
  readonly fetch?: typeof fetch
  readonly timeoutMs?: number
}

/**
 * The production model client: settings and the encrypted key are read from
 * the local database on every call, so saving a connection applies at once.
 */
export const createSettingsModelClient = (
  database: DatabaseHandle,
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
    ledger: createModelCallLedger(database),
  })
