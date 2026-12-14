import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcResult, MemoryEntry } from '../../shared/ipc-contract'
import { MemoryView } from './memory-view'

const entries: MemoryEntry[] = [
  {
    id: 'm1',
    kind: 'preference',
    content: 'Prefers short answers',
    reason: 'You stated a preference in your own words.',
    status: 'active',
  },
  {
    id: 'm2',
    kind: 'fact',
    content: 'Works on Nexuus',
    reason: 'You stated this about a named thing in your own words.',
    status: 'active',
  },
]
const saved = (entry: MemoryEntry): IpcResult<MemoryEntry> => ({ ok: true, data: entry })
const listMemories = vi.fn(
  async (): Promise<IpcResult<MemoryEntry[]>> => ({
    ok: true,
    data: entries,
  }),
)
const correctMemory = vi.fn(
  async (): Promise<IpcResult<MemoryEntry>> => saved(entries[0] as MemoryEntry),
)
const forgetMemory = vi.fn(
  async (): Promise<IpcResult<MemoryEntry>> => saved(entries[0] as MemoryEntry),
)

const install = (): void => {
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { listMemories, correctMemory, forgetMemory },
  })
}

beforeEach(() => {
  listMemories.mockReset()
  listMemories.mockResolvedValue({ ok: true, data: entries })
  correctMemory.mockReset()
  correctMemory.mockResolvedValue(saved(entries[0] as MemoryEntry))
  forgetMemory.mockReset()
  forgetMemory.mockResolvedValue(saved(entries[0] as MemoryEntry))
  install()
})

describe('MemoryView', () => {
  it('shows what the one agent remembers, in its own voice', async () => {
    render(<MemoryView />)

    const list = await screen.findByRole('list', { name: 'What I remember' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(2)
    expect(screen.getByText('Prefers short answers')).toBeInTheDocument()
    expect(screen.getByText('Works on Nexuus')).toBeInTheDocument()
    expect(screen.getByText('Preference')).toBeInTheDocument()
    expect(screen.getByText('Fact')).toBeInTheDocument()
    expect(screen.getByText('Showing 2 things I remember about you.')).toBeInTheDocument()
    expect(screen.getByText(/Why I kept it: You stated a preference/)).toBeInTheDocument()
    expect(listMemories).toHaveBeenCalledWith({})
    // Each row's actions are named for the memory they act on, never two identical buttons.
    const names = within(list)
      .getAllByRole('button', { name: /^(Correct|Forget): / })
      .map((button) => button.getAttribute('aria-label'))
    expect(new Set(names).size).toBe(names.length)
  })

  it('keeps row action names unique when two memories share a long prefix', async () => {
    const prefix = 'The owner is working on a project called Nordwind and also'
    listMemories.mockResolvedValueOnce({
      ok: true,
      data: [
        {
          id: 'n1',
          kind: 'fact',
          content: `${prefix} likes coffee`,
          reason: 'r',
          status: 'active',
        },
        { id: 'n2', kind: 'fact', content: `${prefix} likes tea`, reason: 'r', status: 'active' },
      ],
    })
    render(<MemoryView />)

    const list = await screen.findByRole('list', { name: 'What I remember' })
    const names = within(list)
      .getAllByRole('button', { name: /^Correct: / })
      .map((button) => button.getAttribute('aria-label'))
    expect(names).toHaveLength(2)
    expect(new Set(names).size).toBe(2)
  })

  it('wraps a long unbroken memory instead of overflowing its card', async () => {
    const token = 'A'.repeat(200)
    listMemories.mockResolvedValueOnce({
      ok: true,
      data: [{ id: 'long', kind: 'fact', content: token, reason: 'r', status: 'active' }],
    })
    render(<MemoryView />)

    expect(await screen.findByText(token)).toHaveClass('break-words')
  })

  it('falls back to the plain not-available-yet state when nothing is remembered', async () => {
    listMemories.mockResolvedValueOnce({ ok: true, data: [] })

    render(<MemoryView />)

    expect(await screen.findByText('Memory is not available yet')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'What I remember' })).not.toBeInTheDocument()
  })

  it('shows the typed envelope error instead of swallowing it', async () => {
    listMemories.mockResolvedValueOnce({
      ok: false,
      error: { code: 'MEMORY_UNAVAILABLE', message: 'Memory is unavailable.' },
    })

    render(<MemoryView />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Memory is unavailable.')
    expect(alert).toHaveAttribute('data-error-code', 'MEMORY_UNAVAILABLE')
  })

  it('shows a typed error when the bridge rejects', async () => {
    listMemories.mockRejectedValueOnce(new Error('ipc unavailable in this test'))

    render(<MemoryView />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The main process did not respond.')
  })

  it('corrects exactly the named memory and re-reads the list', async () => {
    render(<MemoryView />)
    const list = await screen.findByRole('list', { name: 'What I remember' })
    const first = within(list).getAllByRole('listitem')[0] as HTMLElement

    fireEvent.click(within(first).getByRole('button', { name: /^Correct: Prefers short answers/ }))
    const field = within(first).getByRole('textbox', { name: 'Correct this memory' })
    expect(field).toHaveValue('Prefers short answers')
    fireEvent.change(field, { target: { value: 'Prefers one-line answers' } })
    fireEvent.click(within(first).getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(correctMemory).toHaveBeenCalledWith({
        id: 'm1',
        content: 'Prefers one-line answers',
      }),
    )
    await waitFor(() => expect(listMemories).toHaveBeenCalledTimes(2))
  })

  it('cancels a correction without writing', async () => {
    render(<MemoryView />)
    const list = await screen.findByRole('list', { name: 'What I remember' })
    const first = within(list).getAllByRole('listitem')[0] as HTMLElement

    fireEvent.click(within(first).getByRole('button', { name: /^Correct: Prefers short answers/ }))
    fireEvent.change(within(first).getByRole('textbox'), { target: { value: 'changed' } })
    fireEvent.click(within(first).getByRole('button', { name: 'Cancel correction' }))

    expect(within(first).getByText('Prefers short answers')).toBeInTheDocument()
    expect(correctMemory).not.toHaveBeenCalled()
  })

  it('forgets exactly the named memory and re-reads the list', async () => {
    render(<MemoryView />)
    const list = await screen.findByRole('list', { name: 'What I remember' })
    const second = within(list).getAllByRole('listitem')[1] as HTMLElement

    fireEvent.click(within(second).getByRole('button', { name: /^Forget: Works on Nexuus/ }))

    await waitFor(() => expect(forgetMemory).toHaveBeenCalledWith({ id: 'm2' }))
    await waitFor(() => expect(listMemories).toHaveBeenCalledTimes(2))
  })

  it('reports a refused change and keeps the memory on screen', async () => {
    correctMemory.mockResolvedValueOnce({
      ok: false,
      error: { code: 'MEMORY_DUPLICATE', message: 'This memory already exists.' },
    })
    render(<MemoryView />)
    const list = await screen.findByRole('list', { name: 'What I remember' })
    const first = within(list).getAllByRole('listitem')[0] as HTMLElement

    fireEvent.click(within(first).getByRole('button', { name: /^Correct: Prefers short answers/ }))
    fireEvent.click(within(first).getByRole('button', { name: 'Save' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('This memory already exists.')
    expect(alert).toHaveAttribute('data-error-code', 'MEMORY_DUPLICATE')
    expect(within(first).getByRole('textbox')).toBeInTheDocument()
  })
})
