# Design language

This document is the master for the desk's visual and interaction design. `src/renderer/src/index.css` is its code counterpart: the tokens there implement what is written here. When the two disagree, this document wins, and both are corrected in the same change. This file states principles and gates only; no external design system is vendored.

## Principles

1. **Floor.** Design tooling never sees real data and never calls out from the app.
2. **Floor.** Fewer dependencies is a feature; deletion beats addition. Any new UI dependency must also pass the licence rule in `AGENTS.md` and justify its size in the PR.
3. **Floor.** Tokens only, one master: this document plus `index.css`. No hard-coded colour, radius, duration or font in a component. Checked by: `tokens.test.ts` pins every `index.css` value to its parity fixture; nothing yet rejects a hex value inside a component (#109).
4. **Reflex.** Respect the established system; consistency beats polish. Do not restyle an existing surface to express a new idea.
5. **Reflex.** Gates are tiered: **Floor** is never waived; **Reflex** is waivable with the reason written in `docs/engagement/decisions.md`; **Finish** is judged in review, not gated.
6. **Floor.** Motion and state: no `transition: all`; focus is visible via `:focus-visible`; every transition has a `prefers-reduced-motion` fallback; motion is never the only feedback; exits are shorter than enters; no bounce or overshoot springs. Checked by: the face's reduced-motion block in `index.css`; the renderer has no `:focus-visible` rule yet (#109).
7. **Floor.** Text survives reality: text wraps or scrolls rather than clipping its container; truncated text stays reachable through a title, tooltip or expand affordance; meaning is never carried by colour alone.
8. **Floor** for the render, **Reflex** for the cold review. Verify in a real render at the supported sizes: minimum window 900x600, default 1280x800 (`src/main/index.ts:67-70`), and one large size. Then a cold review by someone who has not seen the change. Checked by: the packaged Playwright e2e, once the multi-size spec exists (#109); the cold review is a named person in the PR.
9. **Reflex.** An output replaces the last good one only after every check passes. A failed check carries an error code, never silent partial output. Checked by: the existing error-code surfaces - `data-error-code` in the renderer, `UpdaterError` in main.
10. **Floor.** No asset (font, icon, image) enters without recorded provenance and licence. The record points at the #67 gate rather than restating its rules.

## Master and overrides

A per-screen exception is allowed only as an override recorded in `docs/engagement/decisions.md`. Each override states the screen, the rule number, why the rule cannot hold there, and what replaces it. An unrecorded exception is a Floor failure.

Recorded overrides are listed here, one line each:

- (none recorded yet)

Example entry format:

- `<screen>` | rule `<n>` | `<why the rule cannot hold on this screen>` | `<what replaces it>`

Identity (the face and the icon) is fixed by #106 and D27/D28. It is not an override target.

## Assets

Every asset enters with recorded provenance and licence (rule 10). The current set:

| asset | source | licence | record |
|---|---|---|---|
| `build/icon.icns`, `build/icon.ico`, `build/icon.png` | rendered from `src/renderer/public/icon.svg` by `scripts/generate-icons.mjs` (Playwright Chromium, macOS `sips` and `iconutil`; run by hand, never a build step) | project-owned artwork | D31, D35 |
| fonts | none shipped; `--font-ui` is the system stack | not applicable | `index.css`, `face-port-exceptions.md` |

The next asset's provenance and licence line is recorded on #67, which owns the licence gate. This document does not restate its allowlist.

## Design review format

Findings are ranked most severe first. Floor violations come above Reflex, and Reflex above Finish. Each finding is one table row. Prose findings and unranked lists are not used.

| # | file:line | rule | finding | fix |
|---|-----------|------|---------|-----|

Close the table with a count line by tier, for example: `Floor 0 · Reflex 0 · Finish 0`.

## Where this repo stands

- 88 hard-coded hex values on 57 lines across 7 renderer files (arrival-view 15 lines, work-view 12, ask-approval-card 10, App 9, inbox-view 7, arrival-gate 3, update-panel 1). #109.
- No `:focus-visible` rule anywhere in the renderer. #109.
- No lint rejecting a hard-coded colour, radius, duration or font outside `index.css`. #109.
- No real-render check at 900x600, 1280x800 and a large size; only the packaged Playwright e2e runs. #109.
- Existing checks: `pnpm check` (tsc twice, Biome, Vitest), the packaged Playwright e2e, and the token parity guard in `tokens.test.ts`.
