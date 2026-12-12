// The Studio validation module on its own, each test naming the regression it
// pins: the component tests exercise it, these pin the individual verdicts.
import { describe, expect, it } from 'vitest'
import { STUDIO_DOCUMENT_MAX_BYTES } from '../../shared/studio'
import { initialFields } from './studio-shared'
import {
  checkDocument,
  checkFieldIssues,
  type DocumentCheck,
  draftPayload,
  mergeChecks,
} from './studio-validation'

const fields = (overrides: Partial<ReturnType<typeof initialFields>> = {}) => ({
  ...initialFields(null),
  id: 'my-plugin',
  name: 'My plugin',
  category: 'reference',
  icon: 'plugin',
  ...overrides,
})

const document = (overrides: Partial<DocumentCheck> = {}): DocumentCheck => ({
  value: {},
  finding: null,
  ...overrides,
})
const documents = (
  overrides: Partial<Record<'manifest' | 'widgetUi' | 'sample', DocumentCheck>> = {},
) => ({
  manifest: document(),
  widgetUi: document(),
  sample: document(),
  ...overrides,
})

describe('Studio validation', () => {
  // Pins: an over-long tag reported as too many tags.
  it('tells a too-long tag apart from too many tags', () => {
    expect(checkFieldIssues(fields({ tagsText: 'a'.repeat(25) })).map((c) => c.message)).toContain(
      'Keep each tag to 24 characters.',
    )
    expect(
      checkFieldIssues(
        fields({ tagsText: Array.from({ length: 9 }, (_, index) => `t${index}`).join(',') }),
      ).map((c) => c.message),
    ).toContain('Use at most 8 tags.')
  })

  // Pins: tags kept as one raw string in the payload.
  it('splits, trims and drops empty tags in the payload', () => {
    expect(draftPayload(fields({ tagsText: ' a, , b ' }), documents())?.tags).toEqual(['a', 'b'])
  })

  // Pins: a document over the byte budget passing the check.
  it('refuses a document past the byte budget and accepts one under it', () => {
    const oversized = JSON.stringify({ data: 'x'.repeat(STUDIO_DOCUMENT_MAX_BYTES) })

    const refused = checkDocument('manifest', oversized)
    expect(refused.finding?.code).toBe('manifest')
    expect(refused.finding?.message).toMatch(/256 KiB/)
    expect(checkDocument('manifest', '{"schemaVersion":2}').finding).toBeNull()
  })

  // Pins: the same finding repeated in the verdict list.
  it('merges findings once', () => {
    const merged = mergeChecks(
      documents({
        manifest: document({ finding: { code: 'manifest', message: 'Missing.' } }),
        widgetUi: document({ finding: { code: 'manifest', message: 'Missing.' } }),
      }),
      [{ code: 'name', message: 'Add a name.' }],
    )

    expect(merged).toEqual([
      { code: 'manifest', message: 'Missing.' },
      { code: 'name', message: 'Add a name.' },
    ])
  })
})
