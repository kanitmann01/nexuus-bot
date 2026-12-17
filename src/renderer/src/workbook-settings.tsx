import { type JSX, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { IpcError, WorkbookPreviewData } from '../../shared/ipc-contract'
import {
  suggestColumns,
  WORKBOOK_ROLES,
  type WorkbookRole,
  type WorkbookRoleColumns,
} from '../../shared/workbook'
import { notifyReadinessChanged } from './readiness-refresh'
import { refreshSource } from './refresh-source'
import type { SettingsFocusTarget } from './settings-focus'

const CARD =
  'max-w-[620px] rounded-[var(--r-panel)] border border-[var(--rule)] bg-[var(--surface-2)] px-6 py-[22px]'
const FIELD =
  'rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-60'
const BUTTON =
  'cursor-pointer rounded-[var(--r-field)] border border-[var(--rule-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-50'

const bridgeError: IpcError = { code: 'INTERNAL', message: 'The main process did not respond.' }

const ROLE_LABEL: Record<WorkbookRole, string> = {
  deal: 'Deal',
  region: 'Region',
  stage: 'Stage',
  amount: 'Amount',
  close: 'Close date',
}

type RoleChoice = Partial<Record<WorkbookRole, string>>

const MAX_CHOICES = 200
const columnNames = (data: WorkbookPreviewData): string[] =>
  data.mappingColumns ?? data.columns.map((column) => column.trim()).filter(Boolean)

const workbookChanged = (): void => {
  notifyReadinessChanged()
  void refreshSource('workbook')
}

/**
 * The Workbook card in Settings: the chosen sales file by name, a bounded
 * preview of one sheet, and the five-role column mapping. Clicking a preview
 * header assigns that column to the first role still waiting for one; the
 * selects beside the preview correct any assignment. Saving through main
 * validates the mapping against the live sheet and refuses in plain words
 * (a missing column, a text amount column); a saved change starts a fresh
 * baseline, which the card says out loud.
 */
export function WorkbookSettings({
  focusTarget = null,
  onFocusTargetHandled,
}: {
  focusTarget?: SettingsFocusTarget | null
  onFocusTargetHandled?: (() => void) | undefined
} = {}): JSX.Element {
  const [preview, setPreview] = useState<WorkbookPreviewData | null>(null)
  const [loadError, setLoadError] = useState<IpcError | null>(null)
  const [actionError, setActionError] = useState<IpcError | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [paused, setPaused] = useState<boolean | null>(null)
  const [sheet, setSheet] = useState<string>('')
  const [choice, setChoice] = useState<RoleChoice>({})
  const [filter, setFilter] = useState('')
  const picker = useRef<HTMLButtonElement>(null)
  const headers = useMemo(() => (preview ? columnNames(preview) : []), [preview])
  // Keep even very wide worksheets cheap to render. Filtering never hides
  // the owner's current choices, including a selection made on a prior search.
  const visibleHeaders = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    const matching = needle ? headers.filter((h) => h.toLowerCase().includes(needle)) : headers
    const selected = Object.values(choice).filter((h) => headers.includes(h))
    return [...new Set([...matching.slice(0, MAX_CHOICES), ...selected])]
  }, [filter, headers, choice])

  useEffect(() => {
    if ((!loaded && !paused) || focusTarget !== 'workbook') return
    picker.current?.focus({ focusVisible: true })
    picker.current?.scrollIntoView?.({ block: 'center' })
    onFocusTargetHandled?.()
  }, [focusTarget, loaded, paused, onFocusTargetHandled])

  const applyPreview = useCallback((data: WorkbookPreviewData): void => {
    setPreview(data)
    setLoadError(null)
    setFilter('')
    // The selected sheet is the sheet this preview actually read. Saved
    // choices are only restored when that is the sheet they were saved for;
    // any other sheet starts from suggestions, never from another sheet's
    // mapping.
    const readSheet = data.sheet ?? ''
    setSheet(readSheet)
    if (data.mapping?.columns && data.mapping.sheet === data.sheet) {
      // CSV has no sheet. Comparing null to the select's empty string
      // would replace deliberate CSV mappings with guesses after every load.
      const saved = data.mapping.columns
      const available = new Set(columnNames(data))
      const restored: RoleChoice = {}
      for (const role of WORKBOOK_ROLES) {
        const name = saved[role].trim()
        if (available.has(name)) restored[role] = name
      }
      setChoice(restored)
    } else {
      setChoice(suggestColumns(columnNames(data)))
    }
  }, [])

  const load = useCallback(
    async (sheetName?: string): Promise<void> => {
      try {
        const result = await window.desk.previewWorkbook(sheetName ? { sheet: sheetName } : {})
        if (result.ok) {
          applyPreview(result.data)
        } else {
          // A failed load clears the preview: stale cells from a previous
          // sheet must never sit under the new sheet's name with Save live.
          setPreview(null)
          setLoadError(result.error)
        }
      } catch {
        setPreview(null)
        setLoadError(bridgeError)
      } finally {
        setLoaded(true)
      }
    },
    [applyPreview],
  )

  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const settings = await window.desk.listSettings?.()
        if (!live) return
        const isPaused =
          settings?.ok &&
          settings.data.find((entry) => entry.key === 'workbook_paused')?.value === true
        setPaused(Boolean(isPaused))
        if (!isPaused) await load()
      } catch {
        if (live) setLoadError(bridgeError)
      }
    })()
    return () => {
      live = false
    }
  }, [load])

  const changePause = async (next: boolean): Promise<void> => {
    setBusy(true)
    setActionError(null)
    setNotice('')
    try {
      const result = await window.desk.setSetting({ key: 'workbook_paused', value: next })
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      setPaused(next)
      setPreview(null)
      setLoadError(null)
      setLoaded(false)
      workbookChanged()
      if (!next) await load()
    } catch {
      setActionError(bridgeError)
    } finally {
      setBusy(false)
    }
  }

  const pick = async (): Promise<void> => {
    setBusy(true)
    setActionError(null)
    setNotice('')
    try {
      const result = await window.desk.pickWorkbookFile()
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      if (!result.data.changed) {
        setNotice('Nothing changed.')
        return
      }
      applyPreview(result.data.preview)
      setNotice('Workbook file chosen. Map its columns, then save.')
      workbookChanged()
    } catch {
      setActionError(bridgeError)
    } finally {
      setBusy(false)
    }
  }

  const changeSheet = async (name: string): Promise<void> => {
    setBusy(true)
    setActionError(null)
    setNotice('')
    try {
      await load(name)
    } finally {
      setBusy(false)
    }
  }

  const clearToLegacy = async (): Promise<void> => {
    setBusy(true)
    setActionError(null)
    setNotice('')
    try {
      const result = await window.desk.clearWorkbookMapping()
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      applyPreview(result.data)
      setNotice('Legacy workbook mode restored. The next read starts a fresh baseline.')
      workbookChanged()
    } catch {
      setActionError(bridgeError)
    } finally {
      setBusy(false)
    }
  }

  const assignHeader = (column: string): void => {
    const waiting = WORKBOOK_ROLES.find((role) => !choice[role])
    if (waiting) setChoice((previous) => ({ ...previous, [waiting]: column }))
  }

  const save = async (): Promise<void> => {
    if (busy || !preview?.fileName) return
    const columns: Partial<WorkbookRoleColumns> = {}
    for (const role of WORKBOOK_ROLES) {
      const value = choice[role]
      if (value) columns[role] = value
    }
    if (WORKBOOK_ROLES.some((role) => !columns[role])) {
      setActionError({
        code: 'WORKBOOK_INVALID',
        message: `Choose a column for every role: ${WORKBOOK_ROLES.filter((role) => !columns[role])
          .map((role) => ROLE_LABEL[role].toLowerCase())
          .join(', ')}.`,
      })
      return
    }
    const chosen = WORKBOOK_ROLES.map((role) => columns[role] ?? '')
    const duplicateAt = chosen.findIndex((value, index) => chosen.indexOf(value) !== index)
    if (duplicateAt >= 0) {
      const role = WORKBOOK_ROLES[duplicateAt] ?? 'deal'
      setActionError({
        code: 'WORKBOOK_INVALID',
        message: `The ${ROLE_LABEL[role].toLowerCase()} column ("${chosen[duplicateAt]}") is used twice. Each role needs its own column.`,
      })
      return
    }
    setBusy(true)
    setActionError(null)
    setNotice('')
    try {
      const result = await window.desk.setWorkbookMapping({
        fileName: preview.fileName,
        sheet: sheet || null,
        columns: columns as WorkbookRoleColumns,
      })
      if (!result.ok) {
        setActionError(result.error)
        return
      }
      const prior = preview.mapping
      const same =
        prior?.sheet === (sheet || null) &&
        WORKBOOK_ROLES.every((role) => prior.columns?.[role] === columns[role])
      applyPreview(result.data)
      setNotice(
        same
          ? 'Mapping checked. The existing baseline is unchanged.'
          : 'Mapping saved. The next read starts a fresh baseline.',
      )
      workbookChanged()
    } catch {
      setActionError(bridgeError)
    } finally {
      setBusy(false)
    }
  }

  const shownError = actionError ?? loadError
  const mapped = preview?.mapping?.columns != null
  const savedSheet = preview?.mapping?.sheet
  const tabMissing = savedSheet && preview?.sheets.length && !preview.sheets.includes(savedSheet)
  const statusLine = !loaded
    ? 'Reading the workbook…'
    : loadError !== null
      ? 'The workbook could not be read.'
      : tabMissing
        ? `Saved sheet “${savedSheet}” no longer exists. Review “${preview?.sheet}” and save to use it.`
        : preview?.fileName
          ? mapped
            ? `Mapped to ${preview.fileName} · ${preview.mapping?.sheet ?? preview.sheet ?? 'sheet'}.`
            : `${preview.fileName} is chosen but not mapped yet.`
          : 'No workbook file is chosen.'

  if (paused)
    return (
      <section className={CARD} aria-label="Workbook">
        <h2 className="mt-0 mb-2 text-base font-semibold">Workbook</h2>
        <p role="status">Reading is paused. Your mapping and history are kept.</p>
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          ref={picker}
          onClick={() => void changePause(false)}
        >
          Resume workbook
        </button>
        {actionError ? <p role="alert">{actionError.message}</p> : null}
      </section>
    )

  return (
    <section className={CARD} aria-label="Workbook">
      <h2 className="mt-0 mb-2 text-base font-semibold">Workbook</h2>
      <p className="mt-0 mb-0 text-sm leading-[1.6] text-[var(--text-2)]" role="status">
        {statusLine}
      </p>
      {paused === false && typeof window.desk.setSetting === 'function' ? (
        <button
          type="button"
          className={BUTTON}
          disabled={busy || !loaded}
          onClick={() => void changePause(true)}
        >
          Pause workbook
        </button>
      ) : null}
      <p className="mt-1 mb-0 text-xs leading-relaxed text-[var(--muted)]">
        Choose the sales workbook file, pick a sheet, then click a preview header (or use the
        selects) to say which column is the deal, region, stage, amount and close date.
      </p>

      {loaded ? (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            ref={picker}
            className={BUTTON}
            disabled={busy}
            onClick={() => {
              void pick()
            }}
          >
            {preview?.fileName ? 'Choose a different file' : 'Choose workbook file'}
          </button>
          {preview && preview.sheets.length > 1 ? (
            <label className="flex items-center gap-2 text-sm">
              Sheet
              <select
                className={FIELD}
                aria-label="Workbook sheet"
                value={sheet}
                disabled={busy}
                onChange={(event) => {
                  void changeSheet(event.target.value)
                }}
              >
                {preview.sheets.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      ) : null}

      {preview && preview.columns.length > 0 ? (
        <div className="mt-4 flex flex-col gap-4">
          <div className="max-h-56 overflow-auto rounded-[var(--r-field)] border border-[var(--rule)]">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr>
                  {preview.columns.map((column, index) => {
                    const role = WORKBOOK_ROLES.find(
                      (candidate) => choice[candidate] === column.trim(),
                    )
                    return (
                      <th
                        // biome-ignore lint/suspicious/noArrayIndexKey: preview columns are positional and names can repeat.
                        key={`${column}-${index}`}
                        className="border-b border-[var(--rule)] bg-[var(--surface)] px-2 py-1.5 text-left font-semibold"
                      >
                        <button
                          type="button"
                          className="cursor-pointer text-left"
                          aria-label={`Assign column ${column}`}
                          disabled={busy || !headers.includes(column.trim())}
                          onClick={() => assignHeader(column.trim())}
                        >
                          {column}
                          {role ? ` (${ROLE_LABEL[role]})` : ''}
                        </button>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row, rowIndex) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: preview rows are positional display rows.
                  <tr key={rowIndex}>
                    {row.map((cell, cellIndex) => (
                      <td
                        // biome-ignore lint/suspicious/noArrayIndexKey: preview cells are positional.
                        key={cellIndex}
                        className="border-b border-[var(--rule)] px-2 py-1 align-top"
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {headers.length > preview.columns.length ? (
            <p className="m-0 text-xs text-[var(--text-2)]">
              The preview shows the first {preview.columns.length} columns. Use the role lists to
              map the rest.
            </p>
          ) : null}
          {headers.length > MAX_CHOICES ? (
            <label className="flex flex-col gap-1 text-sm">
              Filter column names
              <input
                type="search"
                className={FIELD}
                value={filter}
                disabled={busy}
                onChange={(event) => setFilter(event.target.value)}
              />
              <span className="text-xs text-[var(--text-2)]">
                Showing up to {MAX_CHOICES} matches and your selected columns.
              </span>
            </label>
          ) : null}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {WORKBOOK_ROLES.map((role) => (
              <label key={role} className="flex items-center justify-between gap-2 text-sm">
                {ROLE_LABEL[role]}
                <select
                  className={`${FIELD} min-w-0 flex-1`}
                  aria-label={`${ROLE_LABEL[role]} column`}
                  value={choice[role] ?? ''}
                  disabled={busy}
                  onChange={(event) =>
                    setChoice((previous) => ({ ...previous, [role]: event.target.value }))
                  }
                >
                  <option value="">Not chosen</option>
                  {visibleHeaders.map((column) => (
                    <option key={column} value={column}>
                      {column}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>

          {preview.formattingUnreadable ? (
            <p className="mt-0 mb-0 text-xs leading-relaxed text-[var(--muted)]" role="status">
              Number formatting could not be read, so values show as stored.
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={BUTTON}
              disabled={busy}
              onClick={() => {
                void save()
              }}
            >
              Save mapping
            </button>
            {mapped ? (
              <button
                type="button"
                className={BUTTON}
                disabled={busy}
                onClick={() => {
                  void clearToLegacy()
                }}
              >
                Use the legacy workbook
              </button>
            ) : null}
          </div>
        </div>
      ) : loaded && preview?.fileName ? (
        <p className="mt-3 mb-0 text-sm text-[var(--text-2)]" role="status">
          The chosen file has no readable sheet to preview.
        </p>
      ) : null}

      {shownError ? (
        <p
          role="alert"
          data-error-code={shownError.code}
          className="mt-3 mb-0 text-sm text-[var(--bad)]"
        >
          {shownError.message}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="mt-3 mb-0 text-sm text-[var(--text-2)]">
          {notice}
        </p>
      ) : null}
    </section>
  )
}
