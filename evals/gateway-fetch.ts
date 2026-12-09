// Some OpenAI-compatible gateways require a routing header on every request.
// OpenCode's Go gateway, for example, refuses a request with
// `MissingSessionID` unless `x-opencode-session` is present. The app itself
// sends only the bearer key, so an eval run against such a gateway sends the
// header here and the report says so: the model behaviour is real, but the
// app-to-gateway wiring is not what is being proven.
import { randomUUID } from 'node:crypto'

/**
 * Wrap `fetch` so a configured gateway header is added to every model request.
 *
 * Returns the plain `fetch` when `NEXUUS_EVAL_GATEWAY_HEADER` is unset, so no
 * other endpoint sees an extra header. The value is generated once per run
 * because the header routes a session, not a request.
 */
export const evalFetch: typeof fetch = (input, init) => {
  const name = process.env.NEXUUS_EVAL_GATEWAY_HEADER?.trim()
  if (!name) return fetch(input, init)
  const headers = new Headers(init?.headers)
  headers.set(name, process.env.NEXUUS_EVAL_GATEWAY_SESSION?.trim() || randomUUID())
  return fetch(input, { ...init, headers })
}

/**
 * Name the header a run used, for the report. Does not read the key.
 *
 * Undefined when the run sent no extra header, so the report never claims a
 * routing requirement the endpoint did not have.
 */
export const gatewayHeaderName = (): string | undefined =>
  process.env.NEXUUS_EVAL_GATEWAY_HEADER?.trim() || undefined
