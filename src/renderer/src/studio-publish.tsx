import type { JSX } from 'react'
import type { IpcError } from '../../shared/ipc-contract'
import { BUTTON } from './control-styles'
import { CARD, describedByAll, ERROR, LABEL, MUTED, TEXTAREA } from './studio-shared'
import { CHANGELOG_MAX } from './studio-validation'

/**
 * The publish inputs: the changelog, the license grant and the submit button,
 * with the limits and the failures that belong to them.
 */
export interface StudioPublishProps {
  readonly canPublish: boolean
  readonly fieldsDirty: boolean
  readonly changelog: string
  readonly changelogLength: number
  readonly changelogError: string | null
  readonly grant: boolean
  readonly publishError: IpcError | null
  readonly publishNotice: string | null
  readonly onChangelogChange: (value: string) => void
  readonly onGrantChange: (value: boolean) => void
  readonly onPublish: () => void
}

export function StudioPublish(props: StudioPublishProps): JSX.Element {
  return (
    <section aria-label="Publish for review" className={`${CARD} flex flex-col gap-2`}>
      <h3 className="m-0 text-sm font-semibold">Publish for review</h3>
      <label htmlFor="studio-changelog" className={LABEL}>
        Changelog
      </label>
      <textarea
        id="studio-changelog"
        value={props.changelog}
        onChange={(event) => props.onChangelogChange(event.target.value)}
        aria-invalid={props.changelogError !== null}
        aria-describedby={describedByAll(
          'studio-changelog',
          props.changelogError,
          'studio-changelog-count',
        )}
        className={TEXTAREA}
        rows={3}
      />
      <p id="studio-changelog-count" className={MUTED}>
        {props.changelogLength}/{CHANGELOG_MAX}
      </p>
      {props.changelogError === null ? null : (
        <p id="studio-changelog-error" role="alert" className={ERROR}>
          {props.changelogError}
        </p>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={props.grant}
          onChange={(event) => props.onGrantChange(event.target.checked)}
        />
        I grant this desk the license to distribute this plugin
      </label>
      <button
        type="button"
        className={`${BUTTON} self-start`}
        disabled={!props.canPublish}
        onClick={props.onPublish}
      >
        Publish for review
      </button>
      {props.fieldsDirty ? <p className={MUTED}>Save your changes before publishing.</p> : null}
      {props.publishError === null ? null : (
        <p role="alert" data-error-code={props.publishError.code} className={ERROR}>
          {props.publishError.message}
        </p>
      )}
      {props.publishNotice === null ? null : (
        <p role="status" className="m-0 break-words text-sm text-[var(--text-2)]">
          {props.publishNotice}
        </p>
      )}
    </section>
  )
}
