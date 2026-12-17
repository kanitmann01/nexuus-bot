import type { CitedEvidence, PresentationDeck, PresentationSlide } from './presentation-deck'
import slideStyles from './presentation-slide.css?raw'

/** The template has no URL-bearing data fields. Escape all strings at the HTML boundary. */
const escapeText = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

const slideLabel: Record<PresentationSlide['role'], string> = {
  opening: 'Briefing',
  workbook: 'Evidence / workbook',
  calendar: 'Evidence / calendar',
  'next-step': 'Decision & next steps',
  sources: 'Appendix / source record',
}

const sourceLink = (index: number, preview: boolean): string =>
  preview
    ? `<span class="source-link">S${index}</span>`
    : `<a class="source-link" href="#source-${index}" aria-label="Source ${index}">S${index}</a>`

const home = (deck: PresentationDeck): string =>
  `<div class="page hero${deck.title.length > 48 ? ' long-title' : ''}">
    <div class="hero-copy">
      <p class="eyebrow">${escapeText(deck.purpose)}</p>
      <h1 dir="auto">${escapeText(deck.title)}</h1>
      <p class="audience" dir="auto">For ${escapeText(deck.audience)}</p>
      ${deck.context ? `<p class="lead" dir="auto">${escapeText(deck.context)}</p>` : ''}
    </div>
    <aside class="ask">
      <p class="eyebrow">Proposed next step</p>
      <p class="ask-copy" dir="auto">${escapeText(deck.nextStep)}</p>
    </aside>
  </div>`

const heading = (title: string, hint: string): string =>
  `<header class="intro"><h2>${escapeText(title)}</h2><p class="lead">${escapeText(hint)}</p></header>`

const keyValue = (label: string, value: string | null): string =>
  value === null ? '' : `<div><dt>${label}</dt><dd dir="auto">${escapeText(value)}</dd></div>`

const evidence = (
  slide: Extract<PresentationSlide, { role: 'workbook' | 'calendar' }>,
  preview: boolean,
): string => {
  const hint =
    slide.role === 'workbook'
      ? 'Selected records. Amounts and dates are shown as recorded.'
      : 'Selected events as they appeared when captured. Times are local to this desk.'
  const cards = slide.items
    .map((item) => {
      const details = item.details
      return `<article class="record${details.type === 'calendar' ? ' calendar-record' : ''}">
        ${details.type === 'calendar' ? `<p class="date">${escapeText(details.day)} · ${escapeText(details.time)}</p>` : ''}
        <div class="record-title">
          <h3 dir="auto">${escapeText(item.title)}</h3>${sourceLink(item.citation, preview)}
        </div>
        ${
          details.type === 'workbook'
            ? `<dl>${keyValue('Amount', details.amount)}${keyValue('Stage', details.stage)}${keyValue('Close', details.close)}${keyValue('Region', details.region)}</dl>`
            : ''
        }
      </article>`
    })
    .join('')
  return `<div class="page">${heading(slide.title, hint)}<div class="records ${slide.items.length === 1 ? 'single' : ''}">${cards}</div></div>`
}

const closing = (title: string, deck: PresentationDeck, preview: boolean): string => {
  const evidence = deck.slides
    .flatMap((slide) => (slide.role === 'sources' ? slide.items : []))
    .map((item) => {
      // Keep the close focused on the decision. The link goes to the whole label
      // and its reading in the appendix; the prior evidence slide also keeps both.
      const label =
        item.title.length > 50 ? `${Array.from(item.title).slice(0, 44).join('')}…` : item.title
      return `<li>${sourceLink(item.citation, preview)}<span dir="auto">${escapeText(label)}</span></li>`
    })
    .join('')
  return `<div class="page closing${deck.nextStep.length > 94 ? ' long-next' : ''}">
    ${heading(title, 'A proposal for the audience to consider.')}
    <div class="ask"><p class="ask-copy" dir="auto">${escapeText(deck.nextStep)}</p></div>
    <p class="eyebrow">Evidence to weigh</p>
    <ul class="evidence-list">${evidence}</ul>
  </div>`
}

const sourceRecord = (item: CitedEvidence): string => {
  const details = item.details
  const reading =
    details.type === 'workbook'
      ? [
          details.amount && `Amount: ${details.amount}`,
          details.stage && `Stage: ${details.stage}`,
          details.region && `Region: ${details.region}`,
          details.close && `Close: ${details.close}`,
        ]
          .filter(Boolean)
          .join(' · ')
      : ''
  return `<article class="source" id="source-${item.citation}">
    <p class="eyebrow">S${item.citation} / ${details.type === 'workbook' ? 'Workbook' : 'Calendar'}${item.sample ? ' / Sample' : ''}${item.excerpt ? ' / Excerpt' : ''}</p>
    <h3 dir="auto">${escapeText(item.title)}</h3>
    <p class="original" dir="auto">${escapeText(item.fileName)} · ${escapeText(item.locator)}</p>
    ${reading ? `<p dir="auto">${escapeText(reading)}</p>` : ''}
  </article>`
}

const captured = (value: number): string => {
  const date = new Date(value)
  return `${date.toISOString().slice(0, 10)} · ${date.toISOString().slice(11, 16)} UTC`
}

const bodyFor = (slide: PresentationSlide, deck: PresentationDeck, preview: boolean): string => {
  switch (slide.role) {
    case 'opening':
      return home(deck)
    case 'workbook':
    case 'calendar':
      return evidence(slide, preview)
    case 'next-step':
      return closing(slide.title, deck, preview)
    case 'sources':
      return `<div class="page">${heading(slide.title, `Local evidence captured ${captured(deck.capturedAt)}`)}
        <div class="source-list">${slide.items.map(sourceRecord).join('')}</div>
      </div>`
  }
}

/**
 * Shared by the sandboxed review frame and the isolated PDF renderer.
 * No script, external resources, inline events, paths or external links.
 */
export const presentationDocument = (deck: PresentationDeck, previewIndex?: number): string => {
  const preview = previewIndex !== undefined
  const pages = deck.slides
    .map((slide, index) => {
      if (preview && index !== previewIndex) return ''
      return `<section class="slide" aria-label="Slide ${index + 1}">
        <header class="slide-top">
          <p class="eyebrow">${slideLabel[slide.role]}</p>
          ${deck.sample ? '<p class="eyebrow sample">Contains sample data</p>' : ''}
        </header>
        ${bodyFor(slide, deck, preview)}
        <footer class="folio">
          <span>Nexuus Bot · Local presentation</span>
          <span class="page-number">${String(index + 1).padStart(2, '0')} / ${String(deck.slides.length).padStart(2, '0')}</span>
        </footer>
      </section>`
    })
    .join('')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <title>${escapeText(deck.title)}</title><style>${slideStyles}</style>
    </head><body${preview ? ' class="preview"' : ''}>${pages}</body></html>`
}
