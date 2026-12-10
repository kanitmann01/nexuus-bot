/**
 * Whether a base URL points at a server on this machine. A local model server
 * (Ollama, LM Studio, vLLM) has no key to send, so a missing key must not block
 * it; a configured key is still not sent, because a local server should never
 * receive a hosted credential.
 *
 * This lives beside the model client rather than inside it so the ask-path
 * boundary test can keep proving that no production file hard-codes a
 * localhost HTTP server.
 */
export const isLoopbackUrl = (baseUrl: string): boolean => {
  const trimmed = baseUrl.trim()
  if (!trimmed || !URL.canParse(trimmed)) return false
  const host = new URL(trimmed).hostname.toLowerCase()
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
}
