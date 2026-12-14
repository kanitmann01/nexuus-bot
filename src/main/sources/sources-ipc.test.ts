// @vitest-environment node
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { SourceFreshnessRow, SourcesFreshness } from '../../shared/sources'
import { handleSourcesFreshness, handleSourcesReadNow, type SourceWatchLike } from '../ipc'
import type { NavigationTargets } from '../security'

const appFileUrl = pathToFileURL('C:/app/out/renderer/index.html').toString()
const navigationTargets: NavigationTargets = { appFileUrl, devServerUrl: undefined }

const rows = (): SourcesFreshness => ({
  sources: [
    {
      id: 'workbook',
      state: 'fresh',
      lastReadAt: 100,
      sourceAt: 90,
      fileName: 'workbook.csv',
      note: '',
    },
    {
      id: 'calendar',
      state: 'stale',
      lastReadAt: 100,
      sourceAt: 90,
      fileName: 'flow.json',
      note: 'Waiting for sync. The last good calendar is kept.',
    },
    {
      id: 'mail',
      state: 'not-configured',
      lastReadAt: null,
      sourceAt: null,
      fileName: null,
      note: 'No mail folder is set.',
    },
  ],
})

const fakeSources = (): SourceWatchLike & { polled: string[] } => {
  const polled: string[] = []
  return {
    polled,
    snapshot: rows,
    pollSource: async (id: SourceFreshnessRow['id']) => {
      polled.push(id)
      return rows().sources.find((source) => source.id === id) as SourceFreshnessRow
    },
  }
}

describe('sources freshness IPC', () => {
  it('answers bounded rows for the trusted sender only', () => {
    const sources = fakeSources()
    const ok = handleSourcesFreshness({
      senderUrl: appFileUrl,
      payload: {},
      navigationTargets,
      sources,
    })
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.data.sources).toHaveLength(3)
    const untrusted = handleSourcesFreshness({
      senderUrl: 'https://example.invalid/',
      payload: {},
      navigationTargets,
      sources,
    })
    expect(untrusted).toMatchObject({ ok: false, error: { code: 'UNTRUSTED_SENDER' } })
    const badPayload = handleSourcesFreshness({
      senderUrl: appFileUrl,
      payload: { path: 'C:\\nope' },
      navigationTargets,
      sources,
    })
    expect(badPayload).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
  })

  it('Read now polls exactly the named source and returns fresh rows', async () => {
    const sources = fakeSources()
    const result = await handleSourcesReadNow({
      senderUrl: appFileUrl,
      payload: { source: 'calendar' },
      navigationTargets,
      sources,
    })
    expect(sources.polled).toEqual(['calendar'])
    expect(result.ok).toBe(true)

    const bad = await handleSourcesReadNow({
      senderUrl: appFileUrl,
      payload: { source: 'browser-history' },
      navigationTargets,
      sources,
    })
    expect(bad).toMatchObject({ ok: false, error: { code: 'INVALID_PAYLOAD' } })
    expect(sources.polled).toEqual(['calendar'])
  })
})
