import { describe, expect, it } from 'vitest'
import {
  cleanSlideText,
  type PresentationDraft,
  presentationBuildSchema,
  presentationEditsSchema,
  presentationReviewSchema,
} from '../../shared/presentation'
import { composePresentationDeck, initialPresentationEdits } from '../../shared/presentation-deck'
import { presentationDocument } from '../../shared/presentation-document'

const id = '02bc74a1-1738-4bf5-9ed6-bb7028674075'
const calendarId = '60d7907f-d630-42c6-bb89-e521baf873ea'

const fixture = (): PresentationDraft => ({
  id,
  capturedAt: Date.parse('2026-12-10T09:05:00Z'),
  brief: { title: 'Release review', audience: 'Project leads', purpose: 'decision' },
  edits: initialPresentationEdits('Release review', 'decision'),
  evidence: [
    {
      id,
      fileName: 'pipeline.csv',
      title: 'Kestrel & Harbor <roadmap>',
      locator: 'Deals · Record 3',
      details: {
        type: 'workbook',
        stage: 'Review',
        region: 'West',
        amount: '15500.05',
        close: null,
      },
      sample: false,
      excerpt: false,
    },
    {
      id: calendarId,
      fileName: 'team-calendar.json',
      title: 'Launch "review"',
      locator: 'Dec 10, 2026 · 10 AM',
      details: { type: 'calendar', day: 'Dec 10, 2026', time: '10 AM' },
      sample: true,
      excerpt: true,
    },
  ],
})

describe('presentation validation and shared output', () => {
  it('normalizes controls and bidi overrides, retains literal Unicode, rejects blank or unbounded edits', () => {
    expect(
      cleanSlideText(
        '  Quarterly\u0000\r\nreview\u0085\u061c\u200b\u200e\u200f\u202e\u2067 東京  ',
      ),
    ).toBe('Quarterly review 東京')
    expect(
      presentationEditsSchema.parse({ title: ' New\n title ', context: '', nextStep: ' Review ' }),
    ).toEqual({
      title: 'New title',
      context: '',
      nextStep: 'Review',
    })
    expect(
      presentationEditsSchema.safeParse({ title: '\u200b  ', context: '', nextStep: 'Next' })
        .success,
    ).toBe(false)
    expect(
      presentationEditsSchema.safeParse({ title: 'x'.repeat(73), context: '', nextStep: 'Next' })
        .success,
    ).toBe(false)
    expect(
      presentationBuildSchema.safeParse({
        ...fixture().brief,
        selectionId: id,
        evidenceIds: [id, id],
      }).success,
    ).toBe(false)
    expect(
      presentationReviewSchema.safeParse({ draftId: id, edits: fixture().edits, reviewed: false })
        .success,
    ).toBe(false)
  })

  it('produces exact selected facts, active source anchors and a sample notice on every print slide', () => {
    const draft = fixture()
    const edits = {
      ...draft.edits,
      context: '<img src="https://example.invalid/send"> & user\'s words',
    }
    const deck = composePresentationDeck(draft, edits)
    const html = presentationDocument(deck)
    const doc = new DOMParser().parseFromString(html, 'text/html')
    expect(doc.querySelectorAll('.slide')).toHaveLength(5)
    expect(doc.querySelectorAll('.sample')).toHaveLength(5)
    expect(doc.querySelectorAll('img, script, base, form, iframe')).toHaveLength(0)
    expect(doc.querySelector('[http-equiv]')?.getAttribute('content')).toContain(
      "default-src 'none'",
    )
    expect(doc.body.textContent).toContain(edits.context)
    expect(doc.body.textContent).toContain('Kestrel & Harbor <roadmap>')
    expect(doc.body.textContent).toContain('Amount: 15500.05 · Stage: Review · Region: West')
    expect(doc.body.textContent).not.toContain('Close:')
    expect(doc.querySelector('a[href="#source-1"]')).not.toBeNull()
    expect(doc.querySelector('#source-1')?.textContent).toContain('pipeline.csv · Deals · Record 3')
    expect(doc.querySelector('#source-2')?.textContent).toContain('Calendar')
    expect(doc.querySelector('#source-2')?.textContent).toContain('Sample / Excerpt')
    expect(doc.querySelector('#source-2')?.textContent).toContain(
      'team-calendar.json · Dec 10, 2026 · 10 AM',
    )
    expect(html).not.toContain(id)
    expect(html).not.toContain(calendarId)
    expect(html).toContain('2026-12-10 · 09:05 UTC')
    expect(html).toContain(
      '&lt;img src=&quot;https://example.invalid/send&quot;&gt; &amp; user&#39;s words',
    )
    expect(html).not.toContain('href="http')
    expect(presentationDocument(deck, 1)).not.toContain('href="#source-1"')
    expect(presentationDocument(deck, 1)).not.toContain('team-calendar.json')
  })

  it.each(['status', 'working-session'] as const)(
    'uses a purpose-specific %s outline, even with one kind of evidence',
    (purpose) => {
      const draft = fixture()
      const title = 'A long presentation title for the working session about the rollout'
      const edits = initialPresentationEdits(title, purpose)
      const deck = composePresentationDeck(
        {
          ...draft,
          brief: { ...draft.brief, purpose },
          evidence: draft.evidence.filter(
            (row) => row.details.type === (purpose === 'status' ? 'workbook' : 'calendar'),
          ),
        },
        edits,
      )
      expect(deck.slides).toHaveLength(4)
      const html = presentationDocument(deck)
      expect(html).toContain('long-title')
      expect(html).toContain(
        purpose === 'status' ? 'What to carry forward' : 'Work for this session',
      )
      expect(html.includes('Contains sample data')).toBe(purpose === 'working-session')
    },
  )
})
