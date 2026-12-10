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
}

export const SETTING_HINTS: Readonly<Record<string, string>> = {
  endpoint_enabled: 'Turns the calls to your AI on or off, for the assistant and research.',
  llm_base: 'The OpenAI-compatible base URL, for example https://api.openai.com/v1.',
  llm_model: 'The model this desk asks; blank uses the adapter default.',
  llm_key: 'API key for your selected hosted provider; local servers do not need one.',
  update_channel: 'Stable gives tested releases; Alpha gives early builds.',
}
