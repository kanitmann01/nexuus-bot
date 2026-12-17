import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Brief } from '../../shared/brief'
import type { BriefIpcResult, BriefNarrativeIpcResult } from '../../shared/ipc-contract'
import { DeskView } from './desk-view'
import { notifyInboxChanged } from './inbox-refresh'

const base: Brief = {
  generatedAt: 1_772_611_200_000,
  workbook: { status: 'no-baseline' },
  inbox: { unreadCount: 0, items: [] },
}
const getBrief = vi.fn<() => Promise<BriefIpcResult>>()
const getBriefNarrative = vi.fn<(generatedAt: number) => Promise<BriefNarrativeIpcResult>>()
const ok = (brief: Brief): BriefIpcResult => ({ ok: true, data: brief })

beforeEach(() => {
  getBrief.mockReset()
  getBriefNarrative.mockReset()
  Object.defineProperty(window, 'desk', {
    configurable: true,
    value: { getBrief, getBriefNarrative, setDataSource: vi.fn(), pickDataSource: vi.fn() },
  })
})

describe('DeskView: the agent-authored narrative', () => {
  it('reads a new local-only desk without AI, then sends one explicit summary', async () => {
    getBrief.mockResolvedValue(ok({ ...base, backgroundAi: false }))
    getBriefNarrative.mockResolvedValue({
      ok: true,
      data: {
        status: 'ok',
        text: 'Explicit summary.',
        manifest: [],
        call: { id: 'fake', purpose: 'brief' },
      },
    })
    render(<DeskView />)
    await screen.findByRole('button', { name: 'Write AI summary' })
    expect(getBriefNarrative).not.toHaveBeenCalled()
    await act(async () => notifyInboxChanged())
    expect(getBriefNarrative).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('button', { name: 'Write AI summary' }))
    expect(await screen.findByText('Explicit summary.')).toBeVisible()
    expect(getBriefNarrative).toHaveBeenCalledExactlyOnceWith(base.generatedAt, 'owner-requested')
  })

  it('shows the narrative and what it used by name, never as raw identifiers or prompt text', async () => {
    getBrief.mockResolvedValue(
      ok({
        ...base,
        inbox: {
          unreadCount: 1,
          items: [{ id: 'u1', title: 'Invoice from Acme', source: 'mail', receivedAt: 1 }],
        },
        narrative: {
          status: 'ok',
          text: 'The overdue invoice matters most.',
          call: { id: 'call-1', purpose: 'brief' },
          manifest: ['brief:workbook:no-baseline', 'brief:inbox:item:u1'],
        },
      }),
    )
    render(<DeskView />)

    expect(await screen.findByText('The overdue invoice matters most.')).toBeInTheDocument()
    expect(screen.getByText('What I used')).toBeInTheDocument()
    const used = within(screen.getByText('What I used').closest('details') as HTMLElement)
    expect(used.getByText('Invoice from Acme')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/brief:|u1\b/)
    expect(
      screen.getByText(/Prompt and answer text are kept in the local ledger/),
    ).toBeInTheDocument()
  })

  it('explains a failed narrative and offers a retry that reloads the brief', async () => {
    getBrief
      .mockResolvedValueOnce(
        ok({
          ...base,
          narrative: {
            status: 'error',
            message: 'The AI provider is rate limiting requests.',
            call: { id: 'call-2', purpose: 'brief' },
            manifest: ['brief:workbook:no-baseline'],
            retryable: true,
          },
        }),
      )
      .mockResolvedValue(ok(base))
    render(<DeskView />)

    expect(await screen.findByRole('alert')).toHaveTextContent('rate limiting')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(getBrief).toHaveBeenCalledTimes(2))
  })

  it.each([
    [
      'no endpoint',
      {
        message: 'No AI endpoint is saved; set the base URL in settings.',
        cause: 'no-endpoint' as const,
      },
      /an endpoint is what's missing/i,
    ],
    [
      'no key',
      { message: 'An AI key is needed; add it in settings.', cause: 'no-key' as const },
      /the key is what's missing/i,
    ],
    [
      'an unreadable key',
      {
        message:
          'The saved AI key could not be read from secure storage; add it again in settings.',
        cause: 'unreadable' as const,
      },
      /saved AI key could not be read/i,
    ],
    [
      'an unusable endpoint',
      {
        message: 'The saved AI endpoint is not a valid http(s) URL; fix it in settings.',
        cause: 'invalid-endpoint' as const,
      },
      /isn't usable/i,
    ],
    [
      'sample data is still connected',
      {
        message: 'AI summaries are paused because this desk may include sample data.',
        cause: 'sample' as const,
      },
      /summaries are paused because this desk may include sample data/i,
    ],
    [
      'calls turned off',
      { message: 'AI calls are turned off in settings.', cause: 'disabled' as const },
      /turning them back on is what will help/i,
    ],
  ])('stays calm and honest when %s', async (_name, error, expected) => {
    getBrief.mockResolvedValue(
      ok({
        ...base,
        narrative: {
          status: 'error',
          call: null,
          manifest: ['brief:workbook:no-baseline'],
          retryable: true,
          ...error,
        },
      }),
    )
    render(<DeskView />)

    expect(await screen.findByText(expected)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('What I used')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Opening brief' })).toHaveAttribute(
      'data-brief-state',
      'no-baseline',
    )
  })
})

const UUID = '3f2a9c1b-7d4e-4b8a-9c3d-5e6f7a8b9c0d'
const used = (): HTMLElement => {
  const details = screen.getByText('What I used').closest('details')
  if (!details) throw new Error('no "What I used" section')
  return details
}

describe('DeskView: what I used never shows raw identifiers', () => {
  it('names an inbox item by title and a workbook change by its row text, with no raw id', async () => {
    getBrief.mockResolvedValue(
      ok({
        ...base,
        workbook: {
          status: 'ok',
          baselineCapturedAt: base.generatedAt - 1000,
          windowCovered: true,
          counts: { added: 1, changed: 0, removed: 0 },
          highlights: [
            {
              kind: 'added',
              id: UUID,
              text: 'Office rent',
              amountCents: '120000',
              deltaCents: null,
            },
          ],
        },
        inbox: {
          unreadCount: 1,
          items: [{ id: UUID, title: 'Quarterly tax notice', source: 'mail', receivedAt: 1 }],
        },
        narrative: {
          status: 'ok',
          text: 'Pay the tax notice.',
          call: { id: 'c', purpose: 'brief' },
          manifest: [
            'brief:workbook:ok',
            `brief:workbook:highlight:added:${UUID}`,
            `brief:inbox:item:${UUID}`,
          ],
        },
      }),
    )
    render(<DeskView />)
    await screen.findByText('Pay the tax notice.')

    expect(used().textContent).toContain('Quarterly tax notice')
    expect(used().textContent).toContain('Office rent')
    expect(used().textContent).not.toContain(UUID)
    expect(used().textContent).not.toMatch(/brief:|[0-9a-f]{8}-[0-9a-f]{4}/i)
  })

  it('falls back to a readable label, not an id prefix, for a source with no name', async () => {
    getBrief.mockResolvedValue(
      ok({
        ...base,
        inbox: {
          unreadCount: 1,
          // A title that is only the id gives the view nothing readable to show.
          items: [{ id: UUID, title: UUID, source: 'mail', receivedAt: 1 }],
        },
        narrative: {
          status: 'ok',
          text: 'Something arrived.',
          call: { id: 'c', purpose: 'brief' },
          manifest: [`brief:inbox:item:${UUID}`, `brief:memory:${UUID}`],
        },
      }),
    )
    render(<DeskView />)
    await screen.findByText('Something arrived.')

    expect(used().textContent).not.toMatch(/[0-9a-f]{8}/i)
    expect(used().textContent).not.toMatch(/brief:/)
  })
})

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}
const withData: Brief = {
  ...base,
  workbook: {
    status: 'ok',
    baselineCapturedAt: base.generatedAt - 1000,
    windowCovered: true,
    counts: { added: 1, changed: 0, removed: 0 },
    highlights: [
      { kind: 'added', id: 'r1', text: 'Office rent', amountCents: '120000', deltaCents: null },
    ],
  },
  inbox: {
    unreadCount: 1,
    items: [{ id: 'u1', title: 'Quarterly tax notice', source: 'mail', receivedAt: 1 }],
  },
}
const expectDeterministicVisible = (): void => {
  expect(screen.getByText(/Office rent/)).toBeInTheDocument()
  expect(screen.getByText(/Quarterly tax notice/)).toBeInTheDocument()
  expect(screen.getByText('1 unread')).toBeInTheDocument()
}

describe('DeskView: the deterministic brief renders before the narrative', () => {
  it('shows the deterministic content while the narrative call is still pending', async () => {
    const pending = deferred<BriefNarrativeIpcResult>()
    getBrief.mockResolvedValue(ok(withData))
    getBriefNarrative.mockReturnValue(pending.promise)
    render(<DeskView />)

    expect(await screen.findByText(/Office rent/)).toBeInTheDocument()
    expectDeterministicVisible()
    expect(getBriefNarrative).toHaveBeenCalledWith(withData.generatedAt)
    expect(screen.getByText("I'm writing the summary…")).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()

    pending.resolve({
      ok: true,
      data: {
        status: 'ok',
        text: 'Pay the tax notice first.',
        call: { id: 'c', purpose: 'brief' },
        manifest: [],
      },
    })
    expect(await screen.findByText('Pay the tax notice first.')).toBeInTheDocument()
    expect(screen.queryByText("I'm writing the summary…")).toBeNull()
    expectDeterministicVisible()
    expect(getBrief).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'an IPC failure envelope',
      () =>
        Promise.resolve({
          ok: false,
          error: { code: 'INTERNAL', message: 'x' },
        } as BriefNarrativeIpcResult),
    ],
    ['a rejected call', () => Promise.reject(new Error('boom'))],
    [
      'a retryable narrative error',
      () =>
        Promise.resolve({
          ok: true,
          data: {
            status: 'error',
            message: 'The AI provider is rate limiting requests.',
            call: { id: 'c', purpose: 'brief' },
            manifest: [],
            retryable: true,
          },
        } as BriefNarrativeIpcResult),
    ],
  ])('keeps the deterministic brief and a retryable alert after %s', async (_name, fail) => {
    getBrief.mockResolvedValue(ok(withData))
    getBriefNarrative.mockImplementation(fail)
    render(<DeskView />)

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expectDeterministicVisible()
    expect(screen.queryByText("I'm writing the summary…")).toBeNull()
    // An empty manifest gets no empty "What I used" disclosure.
    expect(screen.queryByText('What I used')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(getBrief).toHaveBeenCalledTimes(2))
    expectDeterministicVisible()
  })
})
