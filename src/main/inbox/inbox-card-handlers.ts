import type { InboxCardRecord } from './inbox-card-store'

export type BeforeAcceptResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string }

/**
 * The per-kind lifecycle hooks. `beforeAccept` runs before any status change,
 * so a refusal leaves the card waiting with a plain reason and no effect is
 * skipped by an accepted card. The after hooks run only after the decision
 * transaction has committed. Defaults are no-ops.
 */
export interface InboxCardHandler {
  readonly beforeAccept?: ((card: InboxCardRecord) => BeforeAcceptResult) | undefined
  readonly afterAccept?: ((card: InboxCardRecord) => void) | undefined
  readonly afterDismiss?: ((card: InboxCardRecord) => void) | undefined
  readonly editable: boolean
  readonly primaryHref?: ((card: InboxCardRecord) => string | null) | undefined
}

/** The plain suggestion handler every unhandled kind renders through. */
export const plainSuggestionHandler: InboxCardHandler = { editable: true }

export const suggestionHandler: InboxCardHandler = { editable: true }

/**
 * The registry for this build: only `suggestion` has a real handler here.
 * Kinds for later items register their handler when they land; until then
 * they resolve to the plain suggestion handler (ordinary controls only).
 */
export const createDefaultCardHandlers = (): ReadonlyMap<string, InboxCardHandler> =>
  new Map<string, InboxCardHandler>([['suggestion', suggestionHandler]])

export const resolveCardHandler = (
  handlers: ReadonlyMap<string, InboxCardHandler>,
  kind: string,
): InboxCardHandler => handlers.get(kind) ?? plainSuggestionHandler
