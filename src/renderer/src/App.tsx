import { type JSX, useCallback, useEffect, useRef, useState } from 'react'
import { type ActivityPreset, PRESENTATION_PDF_EXPORTS } from '../../shared/activity-preset'
import { type DeskHealth, deskHealthLabel } from '../../shared/desk-health'
import type { IpcError } from '../../shared/ipc-contract'
import { AgentsView } from './agents-view'
import { AskDrawer } from './ask-drawer'
import { AskView, createConversationStore } from './ask-view'
import { CalendarSettings } from './calendar-settings'
import { CalendarView } from './calendar-view'
import { DeskHealthStatus } from './desk-health-status'
import { DeskTourLauncher } from './desk-tour'
import { DeskView } from './desk-view'
import FaceSlot from './face/FaceSlot'
import { AGENT_NAME } from './face/name'
import { useFaceActivity } from './face/useFaceActivity'
import {
  FollowThroughDeskEntry,
  type FollowThroughDeskTarget,
} from './follow-through/follow-through-desk-entry'
import { InboxView } from './inbox-view'
import { ActivityView } from './ledger-view'
import { MailSettings } from './mail-settings'
import { MarketplaceView, PluginDesk } from './marketplace-view'
import { MemoryView } from './memory-view'
import { ReadinessPill } from './readiness'
import type { SettingsFocusTarget } from './settings-focus'
import { SettingsView } from './settings-view'
import { SetupStrip } from './setup-strip'
import type { InboxTarget, MeetingTarget } from './source-target'
import { hasAnyStudioDraft } from './studio-shared'
import { StudioView } from './studio-view'
import { ThemePicker } from './theme-picker'
import { Tooltip } from './tooltip'
import { UpdatePanel } from './update-panel'
import { useIpcResult } from './use-ipc-result'
import { useWorkViewSnapshot } from './use-work-view-snapshot'
import { WorkView } from './work-view'
import { WorkbookSettings } from './workbook-settings'

const VIEWS = {
  desk: { label: 'Desk', hint: 'What needs you now' },
  inbox: { label: 'Inbox', hint: 'Messages and requests' },
  calendar: { label: 'Calendar', hint: 'Your day, read locally' },
  agents: { label: 'Agents', hint: 'Build reviewable work from selected sources' },
  memory: { label: 'Memory', hint: 'What Nexuus knows about you' },
  ledger: { label: 'Activity', hint: 'One trail of decisions, reads and calls' },
  studio: { label: 'Studio', hint: 'Author plugins for this desk' },
  settings: { label: 'Settings', hint: 'Endpoints, local data and models' },
} as const

type ViewId = keyof typeof VIEWS
type ViewTarget =
  | InboxTarget
  | MeetingTarget
  | ActivityPreset
  | { followThrough: FollowThroughDeskTarget }

const NAV_GROUPS = [
  { label: 'Daily work', views: ['desk', 'inbox', 'calendar'] },
  { label: 'Workspace', views: ['agents', 'memory', 'ledger', 'studio'] },
  { label: 'Manage', views: ['settings'] },
] as const satisfies readonly { label: string; views: readonly ViewId[] }[]

const RAIL_ITEM =
  'cursor-pointer rounded-lg border-0 px-3 py-2.5 text-left text-sm text-[var(--text-2)] transition-colors motion-reduce:transition-none hover:bg-[var(--surface-2)] hover:text-[var(--text)] disabled:cursor-default disabled:opacity-50'
const RAIL_ITEM_ACTIVE = 'bg-[var(--surface-3)] font-semibold text-[var(--text)]'

/** The shortcut's modifier follows the platform: Cmd on macOS, Ctrl elsewhere. */
const isMacPlatform = (): boolean =>
  /mac/i.test(navigator.platform) || /mac/i.test(navigator.userAgent)

export function App({
  onLogout,
}: {
  onLogout?: (() => Promise<IpcError | null>) | undefined
} = {}): JSX.Element {
  const [active, setActive] = useState<ViewId>('desk')
  const work = useWorkViewSnapshot()
  const [settingsFocus, setSettingsFocus] = useState<SettingsFocusTarget | null>(null)
  const [inboxTarget, setInboxTarget] = useState<InboxTarget>()
  const [meetingTarget, setMeetingTarget] = useState<MeetingTarget>()
  const [activityPreset, setActivityPreset] = useState<ActivityPreset>()
  const [followThroughEntry, setFollowThroughEntry] = useState<FollowThroughDeskTarget>()
  const [returnToFollowThrough, setReturnToFollowThrough] = useState(false)
  const routeHeading = useRef<HTMLHeadingElement>(null)
  const focusRoute = useRef<ViewId | undefined>(undefined)
  const [studioWriteInFlight, setStudioWriteInFlight] = useState(false)
  // One guard for every path that changes the screen (the rail, the Ask
  // drawer's route to Settings, any shortcut): a Studio write's outcome lives
  // in the screen that started it, so leaving during one loses it.
  const changeView = useCallback(
    (next: ViewId, target?: ViewTarget, focus = false) => {
      if (studioWriteInFlight) return
      setSettingsFocus(null)
      focusRoute.current = focus ? next : undefined
      setActivityPreset(typeof target === 'string' ? target : undefined)
      setInboxTarget(typeof target === 'object' && 'kind' in target ? target : undefined)
      setMeetingTarget(typeof target === 'object' && 'uid' in target ? target : undefined)
      setFollowThroughEntry(
        typeof target === 'object' && 'followThrough' in target ? target.followThrough : undefined,
      )
      setReturnToFollowThrough(false)
      setActive(next)
    },
    [studioWriteInFlight],
  )
  useEffect(() => {
    if (focusRoute.current !== active) return
    focusRoute.current = undefined
    routeHeading.current?.focus()
  }, [active])
  const openCalendar = (meeting: MeetingTarget): void => changeView('calendar', meeting)
  const openSettingsAt = useCallback(
    (focus: SettingsFocusTarget): boolean => {
      if (studioWriteInFlight) return false
      setSettingsFocus(focus)
      setActive('settings')
      return true
    },
    [studioWriteInFlight],
  )
  const clearSettingsFocus = useCallback(() => setSettingsFocus(null), [])
  const followThroughFocusReturned = useCallback(() => setReturnToFollowThrough(false), [])
  const [conversation] = useState(createConversationStore)
  useEffect(() => {
    conversation.start()
    return () => conversation.stop()
  }, [conversation])
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null)
  // "Not now" on the setup strip hides it for this session only: this state
  // lives in App (never persisted), so a relaunch shows the strip again while
  // setup is incomplete.
  const [setupDismissed, setSetupDismissed] = useState(false)
  // The desk's health outlives the Desk tab, because the rail face does.
  const [deskHealth, setDeskHealth] = useState<DeskHealth>({ status: 'unknown' })
  useFaceActivity({
    mood: 'blocked',
    label: deskHealthLabel(deskHealth),
    active: deskHealth.status === 'blocked',
  })
  const [askOpen, setAskOpen] = useState(false)
  const [askFocusSignal, setAskFocusSignal] = useState(0)
  const askReturnFocus = useRef<HTMLElement | null>(null)
  const openAsk = useCallback(() => {
    if (!askOpen) askReturnFocus.current = document.activeElement as HTMLElement | null
    setAskOpen(true)
    setAskFocusSignal((signal) => signal + 1)
  }, [askOpen])
  const closeAsk = useCallback(() => setAskOpen(false), [])
  const openSettingsFromAsk = useCallback(
    (focus: SettingsFocusTarget) => {
      if (!openSettingsAt(focus)) return
      // The settings field is the intended focus target; do not pull it back.
      askReturnFocus.current = null
      setAskOpen(false)
    },
    [openSettingsAt],
  )
  useEffect(() => {
    if (askOpen) return
    askReturnFocus.current?.focus()
    askReturnFocus.current = null
  }, [askOpen])
  // One guard for the whole shell: a Studio draft or refusal reason left in the
  // session store outlives the screen that wrote it.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (!hasAnyStudioDraft()) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && askOpen) {
        event.preventDefault()
        closeAsk()
        return
      }
      const nativeModifier = isMacPlatform()
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey
      if (nativeModifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        openAsk()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [askOpen, openAsk, closeAsk])
  const view = VIEWS[active]
  const getVersion = useCallback(() => window.desk.getVersion(), [])
  const version = useIpcResult(getVersion)

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,208px)_minmax(0,1fr)] min-[1100px]:grid-cols-[232px_minmax(0,1fr)]">
      <button
        type="button"
        inert={askOpen}
        className="sr-only focus:not-sr-only focus:fixed focus:z-20 focus:m-3 focus:rounded-[var(--r-field)] focus:bg-[var(--surface)] focus:px-3 focus:py-2"
        onClick={() => routeHeading.current?.focus()}
      >
        Skip to content
      </button>
      <aside
        inert={askOpen}
        className="flex min-h-0 flex-col gap-4 overflow-y-auto border-r border-[var(--rule)] bg-[var(--surface)] px-3.5 py-5"
      >
        <div className="flex items-center gap-2.5 px-2.5 py-1">
          <FaceSlot slot="rail" />
          <span className="type-rail font-semibold">{AGENT_NAME}</span>
        </div>
        <DeskHealthStatus health={deskHealth} />

        <nav className="flex flex-col gap-3" aria-label="Desk navigation">
          {NAV_GROUPS.map(({ label, views }) => (
            <section key={label} aria-label={label} className="flex flex-col gap-0.5">
              <p aria-hidden="true" className="m-0 px-3 py-1 text-xs text-[var(--muted)]">
                {label}
              </p>
              {views.map((id) => (
                <Tooltip
                  key={id}
                  content={id === active ? '' : VIEWS[id].hint}
                  side="right"
                  className="flex"
                >
                  <button
                    type="button"
                    title={id === active ? undefined : VIEWS[id].hint}
                    className={`${id === active ? `${RAIL_ITEM} ${RAIL_ITEM_ACTIVE}` : RAIL_ITEM} w-full`}
                    aria-current={id === active ? 'page' : undefined}
                    disabled={studioWriteInFlight}
                    onClick={() => {
                      // A focus request belongs to the opening action; a rail move abandons it.
                      changeView(id)
                    }}
                  >
                    {VIEWS[id].label}
                  </button>
                </Tooltip>
              ))}
            </section>
          ))}
        </nav>

        <div className="mt-auto flex flex-col gap-3">
          <div className="mx-2.5 flex items-center justify-between gap-2">
            <span className="text-xs text-[var(--muted)]">Theme</span>
            <ThemePicker compact />
          </div>
          <div className="mx-2.5 flex flex-col gap-1 text-xs leading-relaxed text-[var(--muted)]">
            <p className="m-0">Local sources. AI uses your configured provider.</p>
            {version.status === 'success' ? (
              <p className="m-0">Version {version.data.version}</p>
            ) : null}
            {version.status === 'error' ? (
              <p
                role="alert"
                data-error-code={version.error.code}
                className="m-0 text-[var(--bad)]"
              >
                {version.error.message}
              </p>
            ) : null}
          </div>
        </div>
      </aside>

      <main
        inert={askOpen}
        className="relative flex min-w-0 flex-col gap-7 overflow-y-auto px-6 py-7 min-[1100px]:px-11 min-[1100px]:py-9"
      >
        <header className="flex items-start justify-between gap-4">
          <div>
            <h1 ref={routeHeading} tabIndex={-1} className="type-page m-0 font-semibold">
              {view.label}
            </h1>
            <p className="mt-1.5 mb-0 text-sm text-[var(--muted)]">{view.hint}</p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {active === 'desk' ? <DeskTourLauncher /> : null}
            <ReadinessPill work={work.settled} />
          </div>
        </header>

        {active === 'desk' ? (
          <>
            <FollowThroughDeskEntry
              open={(followThrough) => changeView('agents', { followThrough })}
              returnFocus={returnToFollowThrough}
              onFocusReturned={followThroughFocusReturned}
            />
            <DeskView
              onOpenCalendar={openCalendar}
              onOpenInbox={(target) => changeView('inbox', target)}
              onHealthChange={setDeskHealth}
              onOpenActivity={() => setActive('ledger')}
            />
            <SetupStrip
              dismissed={setupDismissed}
              onDismiss={() => setSetupDismissed(true)}
              onOpenSettings={openSettingsAt}
            />
            {askOpen ? null : <AskView store={conversation} onOpenSettings={openSettingsAt} />}
            <PluginDesk />
            <MarketplaceView />
            <WorkView
              view={work.view}
              retry={work.retry}
              onOpenCalendar={openCalendar}
              omitSources={['workbook', 'mail']}
            />
          </>
        ) : active === 'inbox' ? (
          <div aria-live="polite">
            <InboxView focusTarget={inboxTarget} />
          </div>
        ) : active === 'ledger' ? (
          <ActivityView
            key={activityPreset ?? 'all'}
            initialPreset={activityPreset}
            onBackToAgents={
              activityPreset ? () => changeView('agents', undefined, true) : undefined
            }
          />
        ) : active === 'studio' ? (
          <StudioView onWriteInFlightChange={setStudioWriteInFlight} />
        ) : active === 'memory' ? (
          <MemoryView />
        ) : active === 'calendar' ? (
          <CalendarView focusMeeting={meetingTarget} />
        ) : active === 'agents' ? (
          <AgentsView
            initialFollowThrough={followThroughEntry}
            onBackToDesk={
              followThroughEntry
                ? () => {
                    changeView('desk')
                    setReturnToFollowThrough(true)
                  }
                : undefined
            }
            onOpenPdfActivity={() => changeView('ledger', PRESENTATION_PDF_EXPORTS, true)}
            onOpenCalendar={() => changeView('calendar', undefined, true)}
            onOpenInbox={() => changeView('inbox', undefined, true)}
          />
        ) : (
          <>
            <SettingsView
              focusTarget={settingsFocus}
              onFocusTargetHandled={clearSettingsFocus}
              onLogout={onLogout}
            />
            <MailSettings focusTarget={settingsFocus} onFocusTargetHandled={clearSettingsFocus} />
            <CalendarSettings />
            <WorkbookSettings
              focusTarget={settingsFocus}
              onFocusTargetHandled={clearSettingsFocus}
            />
            <UpdatePanel
              dismissedUpdateVersion={dismissedUpdateVersion}
              onDismiss={setDismissedUpdateVersion}
            />
          </>
        )}
      </main>

      {askOpen ? (
        <AskDrawer
          store={conversation}
          focusSignal={askFocusSignal}
          onClose={closeAsk}
          onOpenSettings={openSettingsFromAsk}
        />
      ) : null}
    </div>
  )
}
