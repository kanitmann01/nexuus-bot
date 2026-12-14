/**
 * Renderer metadata for the settings this build reads: plain-words labels and
 * one-sentence hints. The keys themselves come from the shared registry.
 */

export const SETTING_LABELS: Readonly<Record<string, string>> = {
  endpoint_enabled: 'AI calls (assistant and research)',
  llm_base: 'AI endpoint',
  llm_model: 'Model name',
  llm_key: 'AI key',
  update_channel: 'Update channel',
  quiet_hours: 'Quiet hours, 18:00 to 08:00',
  daily_cap: 'Daily cap for suggestion notices',
  memory_capture: 'Memory capture',
  memory_capture_assistant: 'Capture from the Assistant',
  agent_loop_minutes: 'Agent loop interval (minutes)',
}

export const SETTING_HINTS: Readonly<Record<string, string>> = {
  endpoint_enabled: 'Turns the calls to your AI on or off, for the assistant and research.',
  llm_base: 'The OpenAI-compatible base URL, for example https://api.openai.com/v1.',
  llm_model: 'The model this desk asks; blank uses the adapter default.',
  llm_key: 'API key for your selected hosted provider; local servers do not need one.',
  update_channel: 'Stable gives tested releases; Alpha gives early builds.',
  quiet_hours:
    'Between 18:00 and 08:00 local time, suggestion cards still arrive in your inbox but none is marked New.',
  daily_cap:
    'How many suggestion notices one day may mark New (a batch of cards together counts as one). 0 means inbox only: cards still arrive, but none is marked New.',
  memory_capture:
    'When on, durable things you say to the Assistant are proposed as cards for you to review. Nothing is stored until you save a card.',
  memory_capture_assistant:
    'Propose memory cards from your own Assistant questions. Answers, mail and workbook text are never captured.',
  agent_loop_minutes:
    'How often the scheduled agent pass runs while the app is open. 0 turns scheduled passes off; Run now still works.',
}
