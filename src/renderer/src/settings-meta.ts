/**
 * Renderer metadata for the v0.1.2 settings surface: which card a key belongs
 * to, its plain-words label and its one-sentence hint. The keys themselves come
 * from the shared registry, so a key missing here still renders (in "Other"),
 * never disappears.
 */

export interface SettingsGroup {
  readonly title: string
  readonly keys: readonly string[]
}

/** `update_channel` is deliberately absent: the Updates panel owns that control. */
export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  {
    title: 'Sources and notifications',
    keys: [
      'excel_enabled',
      'calendar_enabled',
      'mail_enabled',
      'mail_folder',
      'mail_self_address',
      'mail_feeder',
      'calendar_feeder',
      'quiet_hours',
      'daily_cap',
      'sample_data',
    ],
  },
  {
    title: 'Your AI',
    keys: [
      'endpoint_enabled',
      'llm_base',
      'llm_model',
      'llm_key',
      'semantic_memory',
      'embeddings_model',
      'assistant_timeout_s',
      'presentation_timeout_s',
      'research_provider_url',
      'research_provider_key',
    ],
  },
  {
    title: 'Memory and learning',
    keys: [
      'memory_capture',
      'memory_auto_approve',
      'memory_capture_assistant',
      'memory_capture_research',
      'memory_capture_workbook',
      'memory_capture_agents',
      'learn_topics',
      'learn_profile',
    ],
  },
  {
    title: 'Decisions and the agent loop',
    keys: [
      'autonomy',
      'agent_loop_minutes',
      'recommendations',
      'recommend_deadlines',
      'recommend_meetings',
      'recommend_model_rank',
      'recommend_horizon_days',
      'recommend_threshold',
    ],
  },
  {
    title: 'Skills and plugins',
    keys: [
      'skills_auto_create',
      'skills_auto_refine',
      'skills_curator',
      'plugins_auto_create',
      'plugin_instance_cap',
      'suggest_headers_only',
    ],
  },
  // Not "Updates": the Updates panel already owns that region name, and two
  // regions with one accessible name are ambiguous to a screen reader.
  { title: 'Update behaviour', keys: ['auto_update', 'auto_update_plugins'] },
  { title: 'Advanced', keys: ['registry_path', 'extra_allowed_hosts'] },
]

/**
 * The keys this build actually reads. Everything else is stored for parity and
 * is marked as such in the UI, so a toggle never promises behaviour that is not
 * wired yet. `update_channel` is read by the updater (and shown in Updates).
 */
export const SETTINGS_IN_EFFECT: ReadonlySet<string> = new Set([
  'endpoint_enabled',
  'llm_base',
  'llm_model',
  'llm_key',
  'update_channel',
])

/**
 * A row that only means something while its parent is on. The child is drawn
 * under the parent and disabled when the parent is off.
 */
export const SETTING_PARENTS: Readonly<Record<string, string>> = {
  llm_base: 'endpoint_enabled',
  llm_model: 'endpoint_enabled',
  llm_key: 'endpoint_enabled',
  embeddings_model: 'semantic_memory',
  auto_update_plugins: 'auto_update',
  recommend_deadlines: 'recommendations',
  recommend_meetings: 'recommendations',
  recommend_model_rank: 'recommendations',
  recommend_horizon_days: 'recommendations',
  recommend_threshold: 'recommendations',
  memory_auto_approve: 'memory_capture',
  memory_capture_assistant: 'memory_capture',
  memory_capture_research: 'memory_capture',
  memory_capture_workbook: 'memory_capture',
  memory_capture_agents: 'memory_capture',
}

export const SETTING_LABELS: Readonly<Record<string, string>> = {
  excel_enabled: 'Sales workbook watching',
  calendar_enabled: 'Calendar reading',
  endpoint_enabled: 'AI calls (assistant and research)',
  quiet_hours: 'Quiet hours (18:00-08:00)',
  daily_cap: 'Notifications per day',
  mail_enabled: 'Mail digest (headers only)',
  mail_folder: 'Mail folder',
  mail_self_address: 'Your mail address',
  mail_feeder: 'Fetch Outlook alerts',
  calendar_feeder: 'Read Outlook reminders',
  sample_data: 'Sample data',
  semantic_memory: 'Semantic memory (embeddings)',
  suggest_headers_only: 'Suggest columns from headers only',
  plugin_instance_cap: 'Plugin instances per plugin',
  recommendations: 'Recommendations',
  recommend_deadlines: 'Deadline recommendations',
  recommend_meetings: 'Meeting prep recommendations',
  recommend_horizon_days: 'Look ahead',
  recommend_model_rank: 'Rank with my AI',
  recommend_threshold: 'Rank at or above',
  autonomy: 'Act on its own',
  agent_loop_minutes: 'Check every',
  auto_update: 'Install updates',
  auto_update_plugins: 'Update plugins too',
  learn_topics: 'Learn focus topics from repeated asks',
  learn_profile: 'Learn lines about you from recent asks',
  memory_capture: 'Learn facts as you work',
  memory_auto_approve: 'Learn automatically',
  memory_capture_assistant: 'Learn from Assistant conversations',
  memory_capture_research: 'Learn from Research questions',
  memory_capture_workbook: 'Learn from the sales workbook',
  memory_capture_agents: 'Learn from the runs on the agents page',
  skills_auto_create: 'Skills: create from repeated asks',
  skills_auto_refine: 'Skills: improve from feedback',
  skills_curator: 'Skills: weekly curator',
  plugins_auto_create: 'Plugins: create from repeated asks',
  llm_base: 'AI endpoint',
  llm_model: 'Model name',
  llm_key: 'AI key',
  embeddings_model: 'Embeddings model',
  research_provider_url: 'Research endpoint',
  research_provider_key: 'Research key',
  assistant_timeout_s: 'Assistant timeout (seconds)',
  presentation_timeout_s: 'Presentation timeout (seconds)',
  registry_path: 'Registry checkout',
  extra_allowed_hosts: 'Extra allowed hosts',
  update_channel: 'Update channel',
}

export const SETTING_HINTS: Readonly<Record<string, string>> = {
  excel_enabled: 'Reads the sales workbook so tiles show current numbers.',
  calendar_enabled: 'Reads your calendar so meetings and deadlines reach the desk.',
  endpoint_enabled: 'Turns the calls to your AI on or off, for the assistant and research.',
  quiet_hours: 'Holds notifications back between 18:00 and 08:00.',
  daily_cap: 'Caps the notifications of one day: three, one, or inbox only.',
  mail_enabled: 'Builds the mail digest from the headers of your exported mail files.',
  mail_folder: 'The .eml folder the mail reader polls when mail is on.',
  mail_self_address: 'Your own address, so the desk does not treat your mail as incoming.',
  mail_feeder: 'Reads Outlook alerts from this computer into the mail folder.',
  calendar_feeder: 'Reads Outlook reminders from this computer into a calendar file.',
  sample_data: 'Fills a fresh desk with labelled example content; off removes what it added.',
  semantic_memory: 'Finds facts by meaning as well as by their words.',
  suggest_headers_only: 'Suggestions see only column names; off, up to five rows go too.',
  plugin_instance_cap: 'Caps how many copies of one plugin the desk can install.',
  recommendations: 'Turns suggestion cards on or off as a whole; off stops new ones.',
  recommend_deadlines: 'Turns a deadline saved in memory into a waiting card.',
  recommend_meetings: 'Turns an upcoming meeting into a meeting prep card.',
  recommend_horizon_days: 'Sets how far ahead a saved deadline becomes a card.',
  recommend_model_rank: 'Asks your AI for a short reason and keeps cards at or above the score.',
  recommend_threshold: 'The score a card needs before it is shown.',
  autonomy: 'The desk acts on its own, and every change is recorded on the Activity page.',
  agent_loop_minutes: 'How often the desk runs its own pass; off stops the automatic checks.',
  auto_update: 'Installs a newer version by itself; off, it only tells you one exists.',
  auto_update_plugins: 'Includes your installed plugins when an update runs.',
  learn_topics: 'Learns your focus topics from asks you repeat.',
  learn_profile: 'Learns short lines about you from recent asks; it needs your AI on too.',
  memory_capture: 'Lets the desk learn facts as you work.',
  memory_auto_approve: 'Saves a fact as soon as it is noticed; off, it waits for you.',
  memory_capture_assistant: 'Learns facts from what you tell the Assistant.',
  memory_capture_research: 'Learns facts from what you ask in Research.',
  memory_capture_workbook: 'Learns facts from the sales workbook you connected.',
  memory_capture_agents: 'Learns facts from runs on the agents page.',
  skills_auto_create: 'Turns an ask you repeat into a saved skill by itself.',
  skills_auto_refine: 'Improves desk-made skills from the feedback you queue.',
  skills_curator: 'Moves unused desk-made skills toward archived once a week.',
  plugins_auto_create: 'Builds and installs a plugin from a repeated tile ask.',
  llm_base: 'The OpenAI-compatible base URL, for example https://api.openai.com/v1.',
  llm_model: 'The model this desk asks; blank uses the adapter default.',
  llm_key: 'Stored encrypted in the OS keychain, never in the settings table.',
  embeddings_model: 'The model semantic recall uses when embeddings are available.',
  research_provider_url: 'An optional separate endpoint for research calls.',
  research_provider_key: 'Stored encrypted, like the AI key.',
  assistant_timeout_s: 'How long an assistant call may wait for the model.',
  presentation_timeout_s: 'How long a presentation call may wait for the model.',
  registry_path: 'A local registry checkout; blank means resolve it automatically.',
  extra_allowed_hosts: 'host[:port] entries the network guard admits beyond loopback.',
}

/** The words a choice shows, falling back to the raw value. */
export const choiceLabel = (key: string, option: boolean | number | string): string => {
  if (key === 'daily_cap') {
    if (option === 0) return 'Inbox only'
    return option === 1 ? '1 notification' : `${option} notifications`
  }
  if (key === 'agent_loop_minutes') {
    if (option === 0) return 'Off'
    if (option === 60) return '1 hour'
    if (option === 240) return '4 hours'
    return `${option} minutes`
  }
  if (key === 'recommend_horizon_days') return `${option} days`
  return String(option)
}
