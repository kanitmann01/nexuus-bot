import { type JSX, useCallback, useEffect, useState } from 'react'
import { AskView, createConversationStore } from './ask-view'
import { DeskView } from './desk-view'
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
  settings: { label: 'Settings', hint: 'Local data and models' },
} as const

type ViewId = keyof typeof VIEWS

const VIEW_ORDER: readonly ViewId[] = ['desk', 'inbox', 'calendar', 'memory', 'ledger', 'settings']

const RAIL_ITEM =
  'cursor-pointer rounded-lg border-0 px-3 py-2.5 text-left text-sm text-[#a7a49d] transition-colors hover:bg-[#17191d] hover:text-[#e8e6e1]'
const RAIL_ITEM_ACTIVE = 'bg-[#1d2025] font-semibold text-[#f4f2ed]'

export function App(): JSX.Element {
  const [active, setActive] = useState<ViewId>('desk')
  const [conversation] = useState(createConversationStore)
  useEffect(() => {
    conversation.start()
    return () => conversation.stop()
  }, [conversation])
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null)
  const view = VIEWS[active]
  const getVersion = useCallback(() => window.desk.getVersion(), [])
  const version = useIpcResult(getVersion)

  return (
    <div className="grid h-full grid-cols-[232px_1fr]">
      <aside className="flex flex-col gap-6 border-r border-[#23252a] bg-[#0b0c0e] px-3.5 py-5">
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

        <div className="mx-2.5 mt-auto flex flex-col gap-1 text-xs leading-relaxed text-[#6c6a65]">
          <p className="m-0">Local only. Nothing leaves this machine.</p>
          {version.status === 'success' ? (
            <p className="m-0">Version {version.data.version}</p>
          ) : null}
          {version.status === 'error' ? (
            <p role="alert" data-error-code={version.error.code} className="m-0 text-[#d8a48f]">
              {version.error.message}
            </p>
          ) : null}
        </div>
      </aside>

      <main className="flex flex-col gap-7 overflow-y-auto px-11 py-9">
        <header className="flex items-start justify-between gap-4">
          <div>
            <h1 className="m-0 text-[26px] font-semibold tracking-[-0.01em]">{view.label}</h1>
            <p className="mt-1.5 mb-0 text-sm text-[#8f8c86]">{view.hint}</p>
          </div>
          <span className="rounded-full border border-[#2c2f35] px-2.5 py-1 text-xs text-[#9aa38f]">
            Ready
          </span>
        </header>

        {active === 'desk' ? (
          <>
            <DeskView />
            <AskView store={conversation} />
            <WorkView omitSources={['workbook', 'mail']} />
          </>
        ) : active === 'inbox' ? (
          <div aria-live="polite">
            <InboxView />
          </div>
        ) : active === 'ledger' ? (
          <LedgerView />
        ) : active === 'settings' ? (
          <UpdatePanel
            dismissedUpdateVersion={dismissedUpdateVersion}
            onDismiss={setDismissedUpdateVersion}
          />
        ) : (
          <section
            className="max-w-[620px] rounded-[14px] border border-[#23252a] bg-[linear-gradient(180deg,#16181c,#121316)] px-6 py-[22px]"
            aria-live="polite"
          >
            <h2 className="mt-0 mb-2 text-base font-semibold">{view.label} is yours to shape</h2>
            <p className="m-0 text-sm leading-[1.6] text-[#a7a49d]">
              This is the desk shell: a rail for the places you work and a content area for each
              one. Every feature lands here as its own view.
            </p>
          </section>
        )}
      </main>
    </div>
  )
}
