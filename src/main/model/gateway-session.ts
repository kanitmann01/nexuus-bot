import { randomUUID } from 'node:crypto'

/**
 * Headers a provider's gateway needs beyond the bearer key.
 *
 * OpenCode's Go plan gateway (`/inference/go/v1` and `/zen/go/v1`) refuses a
 * request without `x-opencode-session`: HTTP 400 `MissingSessionID`, before it
 * even looks at the key. The general gateways (`/inference/v1`, `/zen/v1`) do
 * not ask for it, and no other provider should ever receive it, so the header
 * is scoped to that host and that `/go/` path.
 *
 * The value only routes a session, so one per app run is enough.
 */
const sessionId = randomUUID()

/** True for OpenCode's Go plan gateways, the only endpoints that need routing. */
export const isOpenCodeGoGateway = (baseUrl: string): boolean => {
  try {
    const url = new URL(baseUrl)
    return (
      (url.hostname === 'opencode.ai' || url.hostname.endsWith('.opencode.ai')) &&
      /\/go\/v\d+\/?$/.test(url.pathname)
    )
  } catch {
    return false
  }
}

/** The extra headers one endpoint requires. Empty for every ordinary provider. */
export const gatewayHeaders = (baseUrl: string): Record<string, string> =>
  isOpenCodeGoGateway(baseUrl) ? { 'x-opencode-session': sessionId } : {}
