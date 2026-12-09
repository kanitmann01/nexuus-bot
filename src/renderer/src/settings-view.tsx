import { type JSX, useCallback, useEffect, useId, useState } from 'react'
import type { IpcError, SettingEntry } from '../../shared/ipc-contract'
import { settingDefinition } from '../../shared/settings'
import {
  choiceLabel,
  SETTING_HINTS,
  SETTING_LABELS,
  SETTINGS_GROUPS,
  SETTINGS_IN_EFFECT,
} from './settings-meta'
import { useIpcResult } from './use-ipc-result'

const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'
const FIELD =
  'rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]'
const BUTTON =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:cursor-default disabled:opacity-50'

const labelFor = (key: string): string => SETTING_LABELS[key] ?? key

type SaveValue = (key: string, value: boolean | number | string) => Promise<void>
type SaveSecret = (entry: SettingEntry, value: string) => Promise<boolean>

const Hint = ({ setting }: { setting: string }): JSX.Element | null => {
  const hint = SETTING_HINTS[setting]
  return hint ? <p className="m-0 text-xs leading-relaxed text-[var(--muted)]">{hint}</p> : null
}

/** Says plainly when a stored value is not read by this build yet. */
const EffectNote = ({ setting }: { setting: string }): JSX.Element | null =>
  SETTINGS_IN_EFFECT.has(setting) ? null : (
    <p className="m-0 text-xs leading-relaxed text-[var(--muted)]" data-setting-inert>
      Stored for parity; this build does not read it yet.
    </p>
  )

function ToggleRow({ entry, onSave }: { entry: SettingEntry; onSave: SaveValue }): JSX.Element {
  const id = useId()
  return (
    <div
      className="flex flex-col gap-1"
      data-setting-key={entry.key}
      data-setting-kind={entry.kind}
    >
      <label htmlFor={id} className="flex items-center gap-2 text-sm">
        <input
          id={id}
          type="checkbox"
          checked={entry.value === true}
          onChange={(event) => void onSave(entry.key, event.target.checked)}
        />
        {labelFor(entry.key)}
      </label>
      <Hint setting={entry.key} />
      <EffectNote setting={entry.key} />
    </div>
  )
}

function ChoiceRow({ entry, onSave }: { entry: SettingEntry; onSave: SaveValue }): JSX.Element {
  const id = useId()
  const options = entry.options ?? []
  return (
    <div
      className="flex flex-col gap-1"
      data-setting-key={entry.key}
      data-setting-kind={entry.kind}
    >
      <label htmlFor={id} className="text-sm">
        {labelFor(entry.key)}
      </label>
      <select
        id={id}
        className={FIELD}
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
      <EffectNote setting={entry.key} />
    </div>
  )
}

function TextRow({ entry, onSave }: { entry: SettingEntry; onSave: SaveValue }): JSX.Element {
  const id = useId()
  const stored = typeof entry.value === 'string' ? entry.value : ''
  const [draft, setDraft] = useState(stored)
  useEffect(() => setDraft(stored), [stored])
  const dirty = draft !== stored
  return (
    <div
      className="flex flex-col gap-1"
      data-setting-key={entry.key}
      data-setting-kind={entry.kind}
    >
      <label htmlFor={id} className="text-sm">
        {labelFor(entry.key)}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          className={`${FIELD} min-w-0 flex-1`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && dirty) void onSave(entry.key, draft)
          }}
        />
        <button
          type="button"
          className={BUTTON}
          disabled={!dirty}
          onClick={() => void onSave(entry.key, draft)}
        >
          Save
        </button>
      </div>
      <Hint setting={entry.key} />
      <EffectNote setting={entry.key} />
    </div>
  )
}

function SecretRow({
  entry,
  onSaveSecret,
}: {
  entry: SettingEntry
  onSaveSecret: SaveSecret
}): JSX.Element {
  const id = useId()
  const [draft, setDraft] = useState('')
  const secretName = settingDefinition(entry.key)?.secretName
  return (
    <div
      className="flex flex-col gap-1"
      data-setting-key={entry.key}
      data-setting-kind={entry.kind}
    >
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
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button
          type="button"
          className={BUTTON}
          disabled={!draft || !secretName}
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
      <EffectNote setting={entry.key} />
    </div>
  )
}

/**
 * Every v0.1.2 setting, grouped, with its effective value. Toggles and choices
 * save at once; text saves per row; secret keys go to the encrypted store. Each
 * save replaces the row from the main process's answer, so the screen shows
 * what was actually stored.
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
  const grouped = new Set(SETTINGS_GROUPS.flatMap((group) => group.keys))
  const extras = shown.filter((entry) => !grouped.has(entry.key))
  const groups = [
    ...SETTINGS_GROUPS.map((group) => ({
      title: group.title,
      entries: shown.filter((entry) => group.keys.includes(entry.key)),
    })),
    ...(extras.length ? [{ title: 'Other', entries: extras }] : []),
  ].filter((group) => group.entries.length > 0)

  return (
    <section aria-label="Settings" className="flex max-w-[620px] flex-col gap-4">
      <section className={CARD}>
        <h2 className="mt-0 mb-2 text-base font-semibold">Preferences</h2>
        <p className="m-0 text-sm leading-[1.6] text-[var(--text-2)]">
          Every preference the desk kept in 0.1.2, stored locally. The AI connection and update
          channel apply at once; rows marked stored-only are kept for parity.
        </p>
        {notice ? (
          <p role="status" className="mt-3 mb-0 text-sm text-[var(--good)]">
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

      {groups.map((group) => (
        <section key={group.title} className={CARD} aria-label={group.title}>
          <h3 className="mt-0 mb-3 text-sm font-semibold">{group.title}</h3>
          <div className="flex flex-col gap-4">
            {group.entries.map((entry) =>
              entry.kind === 'boolean' ? (
                <ToggleRow key={entry.key} entry={entry} onSave={save} />
              ) : entry.kind === 'choice' ? (
                <ChoiceRow key={entry.key} entry={entry} onSave={save} />
              ) : entry.kind === 'secret' ? (
                <SecretRow key={entry.key} entry={entry} onSaveSecret={saveSecret} />
              ) : (
                <TextRow key={entry.key} entry={entry} onSave={save} />
              ),
            )}
          </div>
        </section>
      ))}
    </section>
  )
}
