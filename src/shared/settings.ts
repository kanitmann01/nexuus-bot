/**
 * The settings surface ported from v0.1.2's `settings.py`: every key it had,
 * with the same defaults and the same allowed choice values.
 *
 * Shared by the main-process store and the renderer so a control is never
 * described in two places. Secret keys keep their value in the encrypted
 * secret store, never in the plain settings table; the name here is the
 * secret-store key, not the setting's value.
 */

type SettingKind = 'boolean' | 'choice' | 'text' | 'secret'

export type SettingValue = boolean | number | string

/** Only a valid unpaused marker may enable reads; absent preserves the legacy default. */
export const isWorkbookPauseMarker = (raw: string | null): boolean =>
  raw !== null && raw !== '0' && !/^0:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(raw)

/** A choice's allowed values: the small numbers v0.1.2 offered, or the channel names. */
type SettingOption = number | string

export interface SettingDefinition {
  readonly key: string
  readonly kind: SettingKind
  readonly defaultValue: SettingValue
  /** Allowed values for a choice, in the order v0.1.2 offered them. */
  readonly options?: readonly SettingOption[]
  /** Secret-store name for a `secret` setting. */
  readonly secretName?: string
}

const toggle = (key: string, defaultValue: boolean): SettingDefinition => ({
  key,
  kind: 'boolean',
  defaultValue,
})

const choice = (
  key: string,
  defaultValue: SettingOption,
  options: readonly SettingOption[],
): SettingDefinition => ({ key, kind: 'choice', defaultValue, options })

const text = (key: string, defaultValue: string): SettingDefinition => ({
  key,
  kind: 'text',
  defaultValue,
})

const secret = (key: string, secretName: string): SettingDefinition => ({
  key,
  kind: 'secret',
  defaultValue: '',
  secretName,
})

/**
 * The whole surface, in the order v0.1.2's registry declared it: toggles,
 * then small choices, then typed text rows. `update_channel` is a choice here
 * because the alpha channel has only two values in this app; v0.1.2 stored it
 * as text with an empty default and the updater interpreted it.
 */
export const SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  toggle('excel_enabled', true),
  toggle('workbook_paused', false),
  toggle('calendar_enabled', true),
  toggle('endpoint_enabled', true),
  toggle('quiet_hours', true),
  toggle('mail_enabled', false),
  toggle('mail_feeder', false),
  toggle('calendar_feeder', false),
  toggle('sample_data', false),
  toggle('semantic_memory', true),
  toggle('suggest_headers_only', false),
  toggle('memory_capture', true),
  toggle('memory_auto_approve', false),
  toggle('memory_capture_assistant', true),
  toggle('memory_capture_research', true),
  toggle('memory_capture_workbook', true),
  toggle('memory_capture_agents', true),
  toggle('learn_topics', true),
  toggle('learn_profile', true),
  toggle('autonomy', true),
  toggle('recommendations', true),
  toggle('recommend_deadlines', true),
  toggle('recommend_meetings', true),
  toggle('recommend_model_rank', true),
  toggle('auto_update', false),
  toggle('auto_update_plugins', false),
  toggle('skills_auto_create', true),
  toggle('skills_auto_refine', true),
  toggle('skills_curator', true),
  toggle('plugins_auto_create', true),

  choice('daily_cap', 3, [3, 1, 0]),
  choice('plugin_instance_cap', 6, [6, 5, 4, 3, 2, 1]),
  choice('recommend_horizon_days', 30, [14, 7, 30]),
  choice('recommend_threshold', 7, [7, 5, 9]),
  choice('agent_loop_minutes', 60, [60, 30, 240, 0]),

  text('llm_base', ''),
  secret('llm_key', 'ai-provider-key'),
  text('llm_model', ''),
  text('embeddings_model', 'text-embedding-3-small'),
  text('mail_folder', ''),
  text('mail_self_address', ''),
  text('registry_path', ''),
  text('extra_allowed_hosts', ''),
  text('assistant_timeout_s', '60'),
  text('presentation_timeout_s', '120'),
  text('research_provider_url', ''),
  secret('research_provider_key', 'research-provider-key'),
  choice('update_channel', 'alpha', ['alpha', 'stable']),
]

const byKey = new Map(SETTING_DEFINITIONS.map((definition) => [definition.key, definition]))

/** One definition, or undefined for a key v0.1.2 never had. */
export const settingDefinition = (key: string): SettingDefinition | undefined => byKey.get(key)

/**
 * The keys this build actually reads. Settings shows only these, and
 * `settings:set` refuses anything else, so a stored parity value can never
 * look like a control that changes behaviour. The store still keeps and
 * round-trips the whole v0.1.2 surface.
 */
export const SETTINGS_IN_EFFECT: ReadonlySet<string> = new Set([
  'workbook_paused',
  'endpoint_enabled',
  'llm_base',
  'llm_model',
  'llm_key',
  'update_channel',
  'quiet_hours',
  'daily_cap',
  'memory_capture',
  'memory_capture_assistant',
  'mail_self_address',
  'agent_loop_minutes',
])
