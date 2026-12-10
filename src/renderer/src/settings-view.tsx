import { type JSX, useCallback, useEffect, useId, useState } from 'react'
import type { IpcError, SettingEntry } from '../../shared/ipc-contract'
import { settingDefinition } from '../../shared/settings'
import {
  choiceLabel,
  SETTING_HINTS,
  SETTING_LABELS,
  SETTING_PARENTS,
  SETTINGS_GROUPS,
  SETTINGS_IN_EFFECT,
} from './settings-meta'
import { useIpcResult } from './use-ipc-result'

const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'
const FIELD =
  'rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-60'
const BUTTON =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-50'

const labelFor = (key: string): string => SETTING_LABELS[key] ?? key

type SaveValue = (key: string, value: boolean | number | string) => Promise<void>
type SaveSecret = (entry: SettingEntry, value: string) => Promise<boolean>

const Hint = ({ setting }: { setting: string }): JSX.Element | null => {
  const hint = SETTING_HINTS[setting]
  return hint ? <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">{hint}</p> : null
}

/** The row's own reason for being read-only, or nothing when it is live. */
const ReadOnlyNote = ({
  setting,
  inert,
  parentOff,
}: {
  setting: string
  inert: boolean
  parentOff: boolean
}): JSX.Element | null => {
  if (inert) {
    return (
      <p className="m-0 text-xs leading-relaxed text-[var(--muted)]" data-setting-inert>
        Stored for parity; this build does not read it yet.
      </p>
    )
  }
  if (parentOff) {
    const parent = SETTING_PARENTS[setting]
    return (
      <p className="m-0 text-xs leading-relaxed text-[var(--muted)]" data-setting-parent-off>
        Turn on {parent ? labelFor(parent) : 'its parent setting'} to use this.
      </p>
    )
  }
  return null
}

interface RowProps {
  readonly entry: SettingEntry
  readonly disabled: boolean
  readonly inert: boolean
  readonly parentOff: boolean
  readonly nested: boolean
}

const rowClass = (nested: boolean): string =>
  nested ? 'ml-4 flex flex-col gap-1 border-l border-[var(--rule)] pl-3' : 'flex flex-col gap-1'

function ToggleRow({
  entry,
  disabled,
  inert,
  parentOff,
  nested,
  onSave,
}: RowProps & { onSave: SaveValue }): JSX.Element {
  const id = useId()
  return (
    <div className={rowClass(nested)} data-setting-key={entry.key} data-setting-kind={entry.kind}>
      <label htmlFor={id} className="flex items-center gap-2 text-sm">
        <input
          id={id}
          type="checkbox"
          disabled={disabled}
          checked={entry.value === true}
          onChange={(event) => void onSave(entry.key, event.target.checked)}
        />
        {labelFor(entry.key)}
      </label>
      <Hint setting={entry.key} />
      <ReadOnlyNote setting={entry.key} inert={inert} parentOff={parentOff} />
    </div>
  )
}

function ChoiceRow({
  entry,
  disabled,
  inert,
  parentOff,
  nested,
  onSave,
}: RowProps & { onSave: SaveValue }): JSX.Element {
  const id = useId()
  const options = entry.options ?? []
  return (
    <div className={rowClass(nested)} data-setting-key={entry.key} data-setting-kind={entry.kind}>
      <label htmlFor={id} className="text-sm">
        {labelFor(entry.key)}
      </label>
      <select
        id={id}
        className={FIELD}
        disabled={disabled}
        value={String(entry.value)}
        onChange={(event) => {
          const next = options.find((option) => String(option) === event.target.value)
          if (next !== undefined) void onSave(entry.key, next)
        }}
      >
        {options.map((option) => (
          <option key={String(option)} value={String(option)}>
            {choiceLabel(entry.key, option)}
          </option>
        ))}
      </select>
      <Hint setting={entry.key} />
      <ReadOnlyNote setting={entry.key} inert={inert} parentOff={parentOff} />
    </div>
  )
}

function TextRow({
  entry,
  disabled,
  inert,
  parentOff,
  nested,
  onSave,
}: RowProps & { onSave: SaveValue }): JSX.Element {
  const id = useId()
  const stored = typeof entry.value === 'string' ? entry.value : ''
  const [draft, setDraft] = useState(stored)
  useEffect(() => setDraft(stored), [stored])
  const dirty = draft !== stored
  return (
    <div className={rowClass(nested)} data-setting-key={entry.key} data-setting-kind={entry.kind}>
      <label htmlFor={id} className="text-sm">
        {labelFor(entry.key)}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          className={`${FIELD} min-w-0 flex-1`}
          disabled={disabled}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && dirty && !disabled) void onSave(entry.key, draft)
          }}
        />
        <button
          type="button"
          className={BUTTON}
          disabled={disabled || !dirty}
          onClick={() => void onSave(entry.key, draft)}
        >
          Save
        </button>
      </div>
      <Hint setting={entry.key} />
      <ReadOnlyNote setting={entry.key} inert={inert} parentOff={parentOff} />
    </div>
  )
}

function SecretRow({
  entry,
  disabled,
  inert,
  parentOff,
  nested,
  onSaveSecret,
}: RowProps & { onSaveSecret: SaveSecret }): JSX.Element {
  const id = useId()
  const [draft, setDraft] = useState('')
  const secretName = settingDefinition(entry.key)?.secretName
  return (
    <div className={rowClass(nested)} data-setting-key={entry.key} data-setting-kind={entry.kind}>
      <label htmlFor={id} className="text-sm">
        {labelFor(entry.key)}{' '}
        <span className="text-xs text-[var(--muted)]">
          {entry.hasValue ? 'Saved' : 'Not saved'}
        </span>
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          type="password"
          autoComplete="off"
          className={`${FIELD} min-w-0 flex-1`}
          disabled={disabled}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button
          type="button"
          className={BUTTON}
          disabled={disabled || !draft || !secretName}
          onClick={() => {
            if (!secretName) return
            void onSaveSecret(entry, draft).then((saved) => {
              if (saved) setDraft('')
            })
          }}
        >
          Save
        </button>
      </div>
      <Hint setting={entry.key} />
      <ReadOnlyNote setting={entry.key} inert={inert} parentOff={parentOff} />
    </div>
  )
}

const Group = ({
  title,
  entries,
  inert,
  allEntries,
  onSave,
  onSaveSecret,
}: {
  title: string
  entries: SettingEntry[]
  inert: boolean
  allEntries: SettingEntry[]
  onSave: SaveValue
  onSaveSecret: SaveSecret
}): JSX.Element => (
  <section className={CARD} aria-label={inert ? `${title} (stored for parity)` : title}>
    <h3 className="mt-0 mb-3 text-sm font-semibold">{title}</h3>
    <div className="flex flex-col gap-4">
      {entries.map((entry) => {
        const parentKey = SETTING_PARENTS[entry.key]
        const parent = parentKey
          ? allEntries.find((candidate) => candidate.key === parentKey)
          : null
        const parentOff = parent?.value === false
        const rowProps: RowProps = {
          entry,
          // Nothing in this build reads a parity key, so its control must not
          // look like it changes behaviour. A live child is disabled only
          // while its parent master switch is off.
          disabled: inert || parentOff,
          inert,
          parentOff,
          nested: parentKey !== undefined,
        }
        return entry.kind === 'boolean' ? (
          <ToggleRow key={entry.key} {...rowProps} onSave={onSave} />
        ) : entry.kind === 'choice' ? (
          <ChoiceRow key={entry.key} {...rowProps} onSave={onSave} />
        ) : entry.kind === 'secret' ? (
          <SecretRow key={entry.key} {...rowProps} onSaveSecret={onSaveSecret} />
        ) : (
          <TextRow key={entry.key} {...rowProps} onSave={onSave} />
        )
      })}
    </div>
  </section>
)

/**
 * Every v0.1.2 setting with its effective value. The few keys this build reads
 * are live controls; the rest sit under "Stored for parity" with disabled
 * controls, so nothing looks like it changes behaviour it does not. Toggles and
 * choices save at once; text saves per row; secret keys go to the encrypted
 * store. Each save replaces the row from the main process's answer.
 */
export function SettingsView(): JSX.Element {
  const load = useCallback(() => window.desk.listSettings(), [])
  const loaded = useIpcResult(load)
  const [saved, setSaved] = useState<Readonly<Record<string, SettingEntry>>>({})
  const [saveError, setSaveError] = useState<IpcError | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const save = useCallback<SaveValue>(async (key, value) => {
    setSaveError(null)
    setNotice(null)
    try {
      const result = await window.desk.setSetting({ key, value })
      if (!result.ok) {
        setSaveError(result.error)
        return
      }
      setSaved((previous) => ({ ...previous, [result.data.key]: result.data }))
      setNotice(`${labelFor(key)} saved.`)
    } catch {
      setSaveError({ code: 'INTERNAL', message: 'The main process did not respond.' })
    }
  }, [])

  const saveSecret = useCallback<SaveSecret>(async (entry, value) => {
    setSaveError(null)
    setNotice(null)
    const secretName = settingDefinition(entry.key)?.secretName
    if (!secretName) return false
    try {
      const result = await window.desk.setSecret(secretName, value)
      if (!result.ok) {
        setSaveError(result.error)
        return false
      }
      setSaved((previous) => ({ ...previous, [entry.key]: { ...entry, hasValue: true } }))
      setNotice(`${labelFor(entry.key)} saved.`)
      return true
    } catch {
      setSaveError({ code: 'INTERNAL', message: 'The main process did not respond.' })
      return false
    }
  }, [])

  if (loaded.status === 'loading') return <p role="status">Loading settings…</p>
  if (loaded.status === 'error') return <p role="alert">{loaded.error.message}</p>

  const entries = loaded.data.map((entry) => saved[entry.key] ?? entry)
  // The Updates panel renders the channel control, so it is not repeated here.
  const shown = entries.filter((entry) => entry.key !== 'update_channel')
  const live = shown.filter((entry) => SETTINGS_IN_EFFECT.has(entry.key))
  const stored = shown.filter((entry) => !SETTINGS_IN_EFFECT.has(entry.key))
  const grouped = new Set(SETTINGS_GROUPS.flatMap((group) => group.keys))
  const groupsFor = (subset: SettingEntry[]) => {
    const extras = subset.filter((entry) => !grouped.has(entry.key))
    return [
      ...SETTINGS_GROUPS.map((group) => ({
        title: group.title,
        entries: subset.filter((entry) => group.keys.includes(entry.key)),
      })),
      ...(extras.length ? [{ title: 'Other', entries: extras }] : []),
    ].filter((group) => group.entries.length > 0)
  }

  return (
    <section aria-label="Settings" className="flex max-w-[620px] flex-col gap-4">
      <section className={CARD}>
        <h2 className="mt-0 mb-2 text-base font-semibold">Preferences</h2>
        <p className="m-0 text-sm leading-[1.6] text-[var(--text-2)]">
          Every preference the desk kept in 0.1.2, stored locally. The AI connection and update
          channel apply at once. Everything else is stored for parity and is not read by this build
          yet; expand Stored for parity to see it.
        </p>
        {notice ? (
          <p role="status" className="mt-3 mb-0 text-sm text-[var(--accent-text)]">
            {notice}
          </p>
        ) : null}
        {saveError ? (
          <p
            role="alert"
            data-error-code={saveError.code}
            className="mt-3 mb-0 text-sm text-[var(--bad)]"
          >
            {saveError.message}
          </p>
        ) : null}
      </section>

      {groupsFor(live).map((group) => (
        <Group
          key={group.title}
          title={group.title}
          entries={group.entries}
          inert={false}
          allEntries={entries}
          onSave={save}
          onSaveSecret={saveSecret}
        />
      ))}

      {stored.length > 0 ? (
        <details className={CARD} data-setting-parity>
          <summary className="cursor-pointer text-sm font-semibold">
            Stored for parity ({stored.length})
          </summary>
          <p className="mt-2 mb-0 text-sm leading-[1.6] text-[var(--text-2)]">
            These values are saved with the same defaults as 0.1.2, but nothing in this build reads
            them yet. They are shown here so the whole 0.1.2 surface stays visible, and their
            controls are read-only.
          </p>
          <div className="mt-4 flex flex-col gap-4">
            {groupsFor(stored).map((group) => (
              <Group
                key={group.title}
                title={group.title}
                entries={group.entries}
                inert
                allEntries={entries}
                onSave={save}
                onSaveSecret={saveSecret}
              />
            ))}
          </div>
        </details>
      ) : null}
    </section>
  )
}
