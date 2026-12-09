# Design language

This document is the master for the desk's visual and interaction design. `src/renderer/src/index.css` is its code counterpart: the tokens there implement what is written here. When the two disagree, this document wins, and both are corrected in the same change. This file states principles and gates only; no external design system is vendored.

## Principles

1. **Floor.** Design tooling never sees real data and never calls out from the app.
2. **Floor.** Fewer dependencies is a feature; deletion beats addition. Any new UI dependency must pass the licence gate - the policy in `docs/licensing.md`, whose gate is recorded on #67 - and justify its size in the PR.
3. **Floor.** Tokens only, one master: this document plus `index.css`. No hard-coded colour, radius, duration or font in a component, and the palette stays a quiet instrument - no shadows, gradients or glass. Checked by: `tokens.test.ts` pins the token, geometry and face blocks of `index.css` to its parity fixture; nothing yet rejects a hard-coded value inside a component.
4. **Reflex.** Respect the established system; consistency beats polish. The established system is the `index.css` tokens, not the existing hard-coded styles: legacy hex under D30 is debt, not precedent. Do not restyle an existing surface to express a new idea.
5. Gates are tiered: **Floor** is never waived; **Reflex** is waivable with the reason written in `docs/engagement/decisions.md`; **Finish** is judged in review, not gated. The ticket-wins clause in `AGENTS.md` scopes to the vendored rules in `docs/agents/rules/`; it never waives a Floor. No principle is Finish today - Finish is the tier a review uses for judgement calls.
6. **Floor.** Motion and state: no `transition: all`; focus is visible via `:focus-visible`; every transition has a `prefers-reduced-motion` fallback; motion is never the only feedback; exits are shorter than enters; no bounce or overshoot springs. Checked by: the face's reduced-motion block in `index.css`; the renderer has no `:focus-visible` rule and no `motion-reduce` fallback yet (see Known debt).
7. **Floor.** Text survives reality: text wraps or scrolls rather than clipping its container; truncated text stays reachable through a title, tooltip or expand affordance; meaning is never carried by colour alone.
8. **Floor** for the render, **Reflex** for the cold review. Verify in a real render at 900x600, 1280x800 (`src/main/index.ts:67-70`) and 1600x1000. Then a cold review by someone who has not seen the change. Checked by: no multi-size spec exists yet (see Known debt); the cold review is a named person in the PR.
9. **Reflex.** An output replaces the last good one only after every check passes. A failed check carries an error code, never silent partial output. Checked by: the existing error-code surfaces - `data-error-code` in the renderer, `UpdaterError` in main.
10. **Floor.** No asset (font, icon, image) enters without recorded provenance and licence, recorded against the licence gate in `docs/licensing.md` (recorded on #67). This document does not restate that policy.

## Known debt

The Floor violations that exist today are listed here. They are the only permitted ones: no new violation may be added, and once a lint baseline exists it may only go down. Items marked unowned have no ticket of their own; they fold into #109's re-scope, and this document opens no ticket.

- 91 hard-coded hex values on 58 lines across 8 renderer files (arrival-view 15 lines, work-view 12, ask-approval-card 10, App 9, inbox-view 7, ledger-view 1, arrival-gate 3, update-panel 1), and the five gradients at `arrival-view.tsx:128,132`, `App.tsx:106`, `inbox-view.tsx:6` and `ledger-view.tsx:8` (three of them the same card gradient). #109 owns these: its guard test rejects a literal colour and a gradient in the shell, and its acceptance criteria decide the palette.
- 10 arbitrary radii (`rounded-[10px]`, `rounded-[14px]`, `rounded-[18px]`, `rounded-[8px]`) with no radius tokens. Unowned.
- Four `transition-colors` uses and one `animate-pulse` (`ask-approval-card.tsx:144`) with no `motion-reduce` fallback; the reduced-motion block in `index.css` covers the face only. Unowned.
- No `:focus-visible` rule anywhere in the renderer. Unowned.
- No lint rejecting a hard-coded colour, radius, duration or font outside `index.css`. Unowned.
- No real-render check at 900x600, 1280x800 and 1600x1000; only the packaged Playwright e2e runs. Unowned.

Checks that do exist: `pnpm check` (tsc twice, Biome, Vitest), the packaged Playwright e2e, and the token parity guard in `tokens.test.ts`.

The palette is undecided: whether the shell moves to the Unkey tokens or keeps the warm arrival palette is an open acceptance criterion in #109, and this document does not decide it.

## Master and overrides

A per-screen exception is allowed only as an override recorded in `docs/engagement/decisions.md`. Each override states the screen, the rule number, why the rule cannot hold there, and what replaces it. An unrecorded exception is a Floor failure. That is also where #109's palette and gradient outcome is recorded, so the ticket and this document point at one place.

Recorded overrides, one line each (`<screen>` | rule `<n>` | `<why>` | `<what replaces it>`):

- `App.tsx` (renderer shell) | rules 3 and 4 | #106's tokens landed beside its hard-coded Tailwind hex and its card gradient, and D30 narrowed the promise that #106 would repaint the shell | the semantic-token shell migration is #109; until then the hex there is debt, not precedent (D30)

Identity (the face and the icon) is fixed by #106 and D27/D28 and is not an override target. A change to identity goes through a recorded decision amending D27/D28, and icon fixes land in `scripts/generate-icons.mjs` (D31, D35). Known bug, reported by the owner on 2026-12-09: the icon renders white on white on macOS.

## Assets

Every asset enters with recorded provenance and licence (rule 10). The current set:

| asset | source | licence | record |
|---|---|---|---|
| `build/icon.icns`, `build/icon.ico`, `build/icon.png` | rendered from `src/renderer/public/icon.svg` by `scripts/generate-icons.mjs` (dev-only; D31, D35) | project-owned: the v0.1.2 favicon geometry scaled up, carried by D27/D28 | D27, D28, spec-106 A1, D31, D35 |
| fonts | none shipped; the `--font-*` tokens (`--font-ui`, `--font-heading`, `--font-mono`) name Geist or Geist Mono first and fall back to system families, and no component reads them (classes use Tailwind's `--font-sans`) | not applicable, no font files ship | `index.css`, `face-port-exceptions.md` |

Geist (AgentDesk) is not carried over; only family names appear in `index.css`, with system fallbacks. Adding the font files goes through the licence gate in `docs/licensing.md` (#67), which already records the owner's asset pre-approval for Geist and Geist Mono: exact version or path, SHA-256, and the OFL text and source note travelling with the files. No new exception is needed.

## Design review format

Findings are ranked most severe first. Floor violations come above Reflex, and Reflex above Finish. Each finding is one table row. Prose findings and unranked lists are not used.

| # | file:line | rule | finding | fix |
|---|-----------|------|---------|-----|

Close the table with a count line by tier, for example: `Floor 0 · Reflex 0 · Finish 0`.
