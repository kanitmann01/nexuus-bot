import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DeskApi } from '../../shared/desk-api'
import type { IpcResult } from '../../shared/ipc-contract'
import type { PluginRunResult } from '../../shared/plugins'
import type { StudioPlugin } from '../../shared/studio'
import { StudioView } from './studio-view'

const plugins: StudioPlugin[] = ['alpha', 'beta'].map((id) => ({
  id,
  name: id,
  version: '1.0.0',
  revision: 1,
  createdAt: 1,
  updatedAt: 1,
  summary: '',
  category: 'reference',
  icon: 'plugin',
  tags: [],
  license: 'MIT',
  manifest: {},
  widgetUi: {},
  sample: {},
}))

const outcomes = ['success', 'error', 'rejection'] as const
type Outcome = (typeof outcomes)[number]
const checkedAt = '2026-01-01T00:00:00.000Z'

function delayed<T>(data: T) {
  let finish!: (outcome: Outcome) => void
  const reply = new Promise<IpcResult<T>>((resolve, reject) => {
    finish = (outcome) => {
      if (outcome === 'rejection') reject(new Error('Disconnected'))
      else if (outcome === 'error')
        resolve({ ok: false, error: { code: 'INTERNAL', message: 'Obsolete' } })
      else resolve({ ok: true, data })
    }
  })
  return { reply, settle: (outcome: Outcome = 'success') => act(async () => finish(outcome)) }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

function row(name: string) {
  const item = screen.getByText(name).closest('li')
  if (!item) throw new Error(`Missing Studio row: ${name}`)
  return within(item)
}
const button = (name: string) => row(name).getByRole('button', { name: 'Run in desk' })
const refresh = () => fireEvent.click(screen.getByRole('button', { name: 'Refresh plugins' }))

async function openStudio() {
  const list = vi
    .fn<DeskApi['listStudioPlugins']>()
    .mockResolvedValue({ ok: true, data: { plugins } })
  const runPlugin = vi.fn<DeskApi['runPlugin']>()
  vi.stubGlobal('desk', {
    listStudioPlugins: list,
    listStudioPublications: async () => ({ ok: true, data: { publications: [] } }),
    runPlugin,
  })
  render(<StudioView />)
  await screen.findByText('alpha')
  const run = (pluginId: string, text: string) => {
    const result = delayed<PluginRunResult>({
      pluginId,
      version: '1.0.0',
      state: 'ok',
      cause: '',
      checkedAt,
      source: { type: 'json-watch', state: 'ok', reason: '', human: 'Sample', checkedAt },
      elements: [{ kind: 'text', text }],
    })
    runPlugin.mockReturnValueOnce(result.reply)
    expect(button(pluginId)).toBeEnabled()
    fireEvent.click(button(pluginId))
    expect(runPlugin).toHaveBeenLastCalledWith({ pluginId })
    return result.settle
  }
  return { list, run }
}

for (const outcome of outcomes) {
  for (const first of ['alpha', 'beta'] as const) {
    const second = first === 'alpha' ? 'beta' : 'alpha'
    for (const done of [first, second]) {
      it(`run ${first} then ${second}: ${done} ${outcome} releases only its row`, async () => {
        const { run } = await openStudio()
        const one = run(first, 'First')
        const two = run(second, 'Second')
        expect(button(first)).toBeDisabled()
        expect(button(second)).toBeDisabled()
        const other = done === first ? second : first
        await (done === first ? one : two)(outcome)
        expect(button(done)).toBeEnabled()
        expect(button(other)).toBeDisabled()
        await (done === first ? two : one)()
        expect(button(other)).toBeEnabled()
        for (const id of [first, second]) {
          if (id === done && outcome !== 'success') expect(row(id).getByRole('alert')).toBeVisible()
          else expect(row(id).getByText(id === first ? 'First' : 'Second')).toBeVisible()
        }
      })
    }
  }

  for (const when of [
    'before refresh',
    'during refresh',
    'after refresh',
    'during rerun',
    'after rerun',
  ]) {
    it(`refresh drops an old ${outcome} that lands ${when}`, async () => {
      const { list, run } = await openStudio()
      const next = delayed({ plugins })
      list.mockReturnValueOnce(next.reply)
      const old = run('alpha', 'Obsolete')
      if (when === 'before refresh') await old(outcome)
      refresh()
      if (when === 'during refresh') await old(outcome)
      expectNoOldResult()
      if (when === 'during refresh') expect(button('alpha')).toBeDisabled()
      await next.settle()
      if (when === 'after refresh') await old(outcome)
      expectNoOldResult()
      const current = run('alpha', 'Latest')
      if (when === 'during rerun') await old(outcome)
      expect(button('alpha')).toBeDisabled()
      expectNoOldResult()
      await current()
      if (when === 'after rerun') await old(outcome)
      expect(row('alpha').getByText('Latest')).toBeVisible()
      expectNoOldResult()
      expect(button('alpha')).toBeEnabled()
    })
  }

  for (const olderFirst of [true, false]) {
    it(`an older list ${outcome} cannot displace a refresh (settles first: ${olderFirst})`, async () => {
      const { list, run } = await openStudio()
      const older = delayed({ plugins: [] })
      const newer = delayed({ plugins })
      list.mockReturnValueOnce(older.reply).mockReturnValueOnce(newer.reply)
      refresh()
      refresh()
      if (olderFirst) {
        await older.settle(outcome)
        expect(button('alpha')).toBeDisabled()
      }
      await newer.settle()
      const current = run('beta', 'Latest')
      if (!olderFirst) await older.settle(outcome)
      expect(button('beta')).toBeDisabled()
      await current()
      expect(row('beta').getByText('Latest')).toBeVisible()
    })
  }
}

function expectNoOldResult() {
  expect(screen.queryByText('Obsolete')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
}
