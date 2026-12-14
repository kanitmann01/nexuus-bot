/**
 * Human wording for a ledger timestamp. The exact ISO time stays available in
 * the row's `datetime` attribute and title; this is what a person scans.
 */
export const ledgerTime = (value: number, now: number): string => {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Invalid time'
  const diff = now - value
  const abs = Math.abs(diff)
  if (abs >= 7 * 24 * 60 * 60 * 1000) return date.toISOString().slice(0, 10)
  if (abs < 60 * 1000) return 'just now'
  const units = [
    [24 * 60 * 60 * 1000, 'day'],
    [60 * 60 * 1000, 'hour'],
    [60 * 1000, 'minute'],
  ] as const
  for (const [ms, name] of units) {
    if (abs >= ms) {
      const count = Math.floor(abs / ms)
      const label = `${count} ${name}${count === 1 ? '' : 's'}`
      return diff < 0 ? `in ${label}` : `${label} ago`
    }
  }
  return 'just now'
}

const OUTCOME_WORDS: Readonly<Record<string, string>> = {
  complete: 'Complete',
  ok: 'OK',
  saved: 'Saved',
  error: 'Error',
  failed: 'Failed',
  refused: 'Refused',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
  in_progress: 'In progress',
  watching: 'Watching',
  deleted: 'Deleted',
  'not-found': 'Not found',
  'no-baseline': 'No baseline',
  'not-connected': 'Not connected',
}

/** A short outcome word, with an unknown stored value shown as it is. */
export const outcomeLabel = (outcome: string): string => OUTCOME_WORDS[outcome] ?? outcome

const PURPOSE_WORDS: Readonly<Record<string, string>> = {
  ask: 'Ask',
  model_chat: 'Model chat',
  memory: 'Memory',
  brief: 'Brief',
  calendar: 'Calendar',
}

/** A short purpose word, with an unknown stored value shown as it is. */
export const purposeLabel = (purpose: string): string => PURPOSE_WORDS[purpose] ?? purpose
