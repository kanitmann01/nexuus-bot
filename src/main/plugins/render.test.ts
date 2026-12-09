import { describe, expect, it } from 'vitest'
import { PluginRenderError, renderElements } from './render'

const render = (element: Record<string, unknown>, bindings: Record<string, unknown> = {}) =>
  renderElements({ elements: [element] }, bindings)[0]

describe('renderElements', () => {
  it('renders the ten element kinds from their bindings', () => {
    const bindings = {
      value: 42,
      text: 'hello',
      direction: 'up',
      target: 100,
      tone: 'warn',
      rows: [{ primary: 'a', secondary: 'b', meta: 'c' }, 'bare'],
      columns: ['one', 'two'],
      table: [['x', 'y']],
      points: [1, 3, 2],
      items: [{ time: 't', title: 'title', meta: 'm' }],
      checks: [{ text: 'do', done: 'yes', due: '2026-12-01' }],
    }
    expect(render({ type: 'metric', label: 'Total', binding: 'value' }, bindings)).toEqual({
      kind: 'metric',
      state: 'ok',
      value: '42',
      label: 'Total',
    })
    expect(render({ type: 'text', binding: 'text' }, bindings)).toEqual({
      kind: 'text',
      state: 'ok',
      text: 'hello',
    })
    expect(render({ type: 'text', text: 'literal' }, bindings)).toEqual({
      kind: 'text',
      state: 'ok',
      text: 'literal',
    })
    expect(
      render(
        {
          type: 'delta',
          label: 'Change',
          binding: 'value',
          directionBinding: 'direction',
          window: '24h',
        },
        bindings,
      ),
    ).toMatchObject({
      kind: 'delta',
      value: '42',
      direction: 'up',
      window: '24h',
    })
    expect(
      render(
        { type: 'progress', binding: 'value', targetBinding: 'target', toneBinding: 'tone' },
        bindings,
      ),
    ).toMatchObject({
      kind: 'progress',
      state: 'ok',
      value: 42,
      target: 100,
      tone: 'warn',
    })
    expect(render({ type: 'list', rowsBinding: 'rows', title: 'Rows' }, bindings)).toMatchObject({
      kind: 'list',
      state: 'ok',
      title: 'Rows',
      rows: [
        { primary: 'a', secondary: 'b', meta: 'c' },
        { primary: 'bare', secondary: '', meta: '' },
      ],
    })
    expect(
      render({ type: 'table', rowsBinding: 'table', columns: ['one', 'two'] }, bindings),
    ).toMatchObject({
      kind: 'table',
      state: 'ok',
      columns: ['one', 'two'],
      rows: [['x', 'y']],
    })
    expect(render({ type: 'sparkline', pointsBinding: 'points' }, bindings)).toEqual({
      kind: 'sparkline',
      state: 'ok',
      points: [1, 3, 2],
      min: 1,
      max: 3,
    })
    expect(render({ type: 'status', binding: 'text', toneBinding: 'tone' }, bindings)).toEqual({
      kind: 'status',
      state: 'ok',
      text: 'hello',
      tone: 'warn',
    })
    expect(render({ type: 'timeline', itemsBinding: 'items' }, bindings)).toMatchObject({
      kind: 'timeline',
      state: 'ok',
      items: [{ time: 't', title: 'title', meta: 'm' }],
    })
    expect(render({ type: 'checklist', itemsBinding: 'checks' }, bindings)).toMatchObject({
      kind: 'checklist',
      state: 'ok',
      items: [{ text: 'do', done: true, due: '2026-12-01' }],
    })
  })

  it('blanks a missing binding instead of inventing a value', () => {
    expect(render({ type: 'metric', label: 'Total', binding: 'absent' })).toEqual({
      kind: 'metric',
      state: 'blank',
      value: '',
      reason: 'no value for binding absent',
      label: 'Total',
    })
    expect(render({ type: 'progress', binding: 'absent' })).toMatchObject({
      kind: 'progress',
      state: 'blank',
      value: null,
    })
  })

  it('blanks malformed structured rows', () => {
    expect(render({ type: 'list', rowsBinding: 'rows' }, { rows: [1] })).toMatchObject({
      kind: 'list',
      state: 'blank',
      reason: 'rowsBinding rows has a malformed row',
    })
    expect(
      render({ type: 'sparkline', pointsBinding: 'points' }, { points: [1, 'x'] }),
    ).toMatchObject({
      kind: 'sparkline',
      state: 'blank',
    })
  })

  it('throws on an unknown element kind and skips non-object entries', () => {
    expect(() => renderElements({ elements: [{ type: 'hologram' }] }, {})).toThrow(
      PluginRenderError,
    )
    expect(renderElements({ elements: ['nope', null] }, {})).toEqual([])
    expect(renderElements({}, {})).toEqual([])
    expect(renderElements(null, {})).toEqual([])
  })
})
