import { type JSX, useCallback, useEffect, useState } from 'react'
import { AskView, createConversationStore } from './ask-view'
import { DeskView } from './desk-view'
import { DigestView } from './digest-view'
import { EndpointView } from './endpoint-view'
import FaceSlot from './face/FaceSlot'
import { AGENT_NAME } from './face/name'
import { InboxView } from './inbox-view'
import { LedgerView } from './ledger-view'
import { UpdatePanel } from './update-panel'
import { useIpcResult } from './use-ipc-result'
import { WorkView } from './work-view'

const VIEWS = {
  desk: { label: 'Desk', hint: 'What needs you now' },
  inbox: { label: 'Inbox', hint: 'Messages and requests' },
  calendar: { label: 'Calendar', hint: 'Your day, read locally' },
  memory: { label: 'Memory', hint: 'What Nexuus knows about you' },
  ledger: { label: 'Ledger', hint: 'Model call history' },
  settings: { label: 'Settings', hint: 'Endpoints, local data and models' },
} as const

type ViewId = keyof typeof VIEWS

const VIEW_ORDER: readonly ViewId[] = ['desk', 'inbox', 'calendar', 'memory', 'ledger', 'settings']

const RAIL_ITEM =
  'cursor-pointer rounded-lg border-0 px-3 py-2.5 text-left text-sm text-[var(--text-2)] transition-colors motion-reduce:transition-none hover:bg-[var(--surface-2)] hover:text-[var(--text)]'
const RAIL_ITEM_ACTIVE = 'bg-[var(--surface-3)] font-semibold text-[var(--text)]'

// Each source renders on exactly one card per screen. The digest is told which
// entries the opening brief actually shows (its caps included); the calendar
// screen's combined view is the calendar's own reading.
const NO_ENTRIES: readonly string[] = []
const CALENDAR_OMITS = ['workbook', 'mail'] as const

export function App(): JSX.Element {
  const [active, setActive] = useState<ViewId>('desk')
  const [conversation] = useState(createConversationStore)
  useEffect(() => {
    conversation.start()
    return () => conversation.stop()
  }, [conversation])
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null)
  // The brief's shown entries. Matching contents keep the previous array, so
  // the digest's request identity changes only when the brief really changes.
  const [omitEntries, setOmitEntries] = useState<readonly string[]>(NO_ENTRIES)
  const reportBrief = useCallback((entries: string[]) => {
    setOmitEntries((previous) =>
      previous.length === entries.length &&
      previous.every((entry, index) => entry === entries[index])
        ? previous
        : entries,
    )
  }, [])
  const view = VIEWS[active]
  const getVersion = useCallback(() => window.desk.getVersion(), [])
  const version = useIpcResult(getVersion)

  return (
    <div className="grid h-full grid-cols-[232px_1fr]">
      <aside className="flex flex-col gap-6 border-r border-[var(--rule)] bg-[var(--surface)] px-3.5 py-5">
        <div className="flex items-center gap-2.5 px-2.5 py-1">
          <FaceSlot slot="rail" />
          <span className="text-[15px] font-semibold tracking-[0.02em]">{AGENT_NAME}</span>
        </div>

        <nav className="flex flex-col gap-0.5" aria-label="Desk navigation">
          {VIEW_ORDER.map((id) => (
            <button
              key={id}
              type="button"
              className={id === active ? `${RAIL_ITEM} ${RAIL_ITEM_ACTIVE}` : RAIL_ITEM}
              aria-current={id === active ? 'page' : undefined}
              onClick={() => setActive(id)}
            >
              {VIEWS[id].label}
            </button>
          ))}
        </nav>

        <div className="mx-2.5 mt-auto flex flex-col gap-1 text-xs leading-relaxed text-[var(--muted)]">
          <p className="m-0">Local only. Nothing leaves this machine.</p>
          {version.status === 'success' ? (
            <p className="m-0">Version {version.data.version}</p>
          ) : null}
          {version.status === 'error' ? (
            <p role="alert" data-error-code={version.error.code} className="m-0 text-[var(--bad)]">
              {version.error.message}
            </p>
          ) : null}
        </div>
      </aside>

      <main className="flex flex-col gap-7 overflow-y-auto px-11 py-9">
        <header className="flex items-start justify-between gap-4">
          <div>
            <h1 className="m-0 text-[26px] font-semibold tracking-[-0.01em]">{view.label}</h1>
            <p className="mt-1.5 mb-0 text-sm text-[var(--muted)]">{view.hint}</p>
          </div>
          <span className="rounded-full border border-[var(--rule)] px-2.5 py-1 text-xs text-[var(--muted)]">
            Ready
          </span>
        </header>

        {active === 'desk' ? (
          <>
            <DeskView onBriefLoaded={reportBrief} />
            <DigestView omitEntries={omitEntries} />
            <AskView store={conversation} />
          </>
        ) : active === 'inbox' ? (
          <div aria-live="polite">
            <InboxView />
          </div>
        ) : active === 'calendar' ? (
          <WorkView omitSources={CALENDAR_OMITS} />
        ) : active === 'ledger' ? (
          <LedgerView />
        ) : active === 'settings' ? (
          <>
            <EndpointView />
            <UpdatePanel
              dismissedUpdateVersion={dismissedUpdateVersion}
              onDismiss={setDismissedUpdateVersion}
            />
          </>
        ) : (
          <section
            className="max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]"
            aria-live="polite"
          >
            <h2 className="mt-0 mb-2 text-base font-semibold">{view.label} is yours to shape</h2>
            <p className="m-0 text-sm leading-[1.6] text-[var(--text-2)]">
              This is the desk shell: a rail for the places you work and a content area for each
              one. Every feature lands here as its own view.
            </p>
          </section>
        )}
      </main>
    </div>
  )
}
