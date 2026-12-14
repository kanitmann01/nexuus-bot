# Design language

This document is the master for the desk's visual and interaction design. `src/renderer/src/index.css` is its code counterpart: the tokens there implement what is written here. When the two disagree, this document wins, and both are corrected in the same change. This file states principles and gates only; no external design system is vendored.

## Principles

1. **Floor.** Design tooling never sees real data and never calls out from the app.
2. **Floor.** Fewer dependencies is a feature; deletion beats addition. Any new UI dependency must pass the licence gate - the policy in `docs/licensing.md`, whose gate is recorded on #67 - and justify its size in the PR.
3. **Floor.** Tokens only, one master: this document plus `index.css`. No hard-coded colour, radius, duration or font in a component, and the palette stays a quiet instrument - no shadows, gradients or glass. Checked by: `theme-tokens.test.ts` checks that every theme block declares the same token set as Unkey, carries the required tokens and keeps text tokens at WCAG AA on the surface, and `control-styles.test.ts` pins the shared control style to semantic tokens with no literal colour or numeric radius.
4. **Reflex.** Respect the established system; consistency beats polish. The established system is the `index.css` tokens, not the existing hard-coded styles: the hard-coded values listed under Known debt are debt, not precedent. Do not restyle an existing surface to express a new idea.
5. Gates are tiered: **Floor** is never waived; **Reflex** is waivable with the reason written in `docs/engagement/decisions.md`; **Finish** is judged in review, not gated. The ticket-wins clause in `AGENTS.md` scopes to the vendored rules in `docs/agents/rules/`; it never waives a Floor. No principle is Finish today - Finish is the tier a review uses for judgement calls.
6. **Floor.** Motion and state: no `transition: all`; focus is visible via `:focus-visible`; every transition has a `prefers-reduced-motion` fallback; motion is never the only feedback; exits are shorter than enters; no bounce or overshoot springs. Checked by: the single reduced-motion block in `index.css` (global rule plus the face selectors) and the global `:focus-visible` rule, plus `control-styles.test.ts` pinning the shared control's reduced-motion fallback. No automated guard covers `transition: all` or unpaired motion.
7. **Floor.** Text survives reality: text wraps or scrolls rather than clipping its container; truncated text stays reachable through a title, tooltip or expand affordance; meaning is never carried by colour alone.
8. **Floor** for the render, **Reflex** for the cold review. Verify in a real render at 900x600, 1280x800 (`src/main/index.ts:68-71`) and 1600x1000. Then a cold review by someone who has not seen the change. Checked by: no multi-size spec exists yet (see Known debt); the cold review is a named person in the PR.
9. **Reflex.** An output replaces the last good one only after every check passes. A failed check carries an error code, never silent partial output. Checked by: the existing error-code surfaces - `data-error-code` in the renderer, `UpdaterError` in main.
10. **Floor.** No asset (font, icon, image) enters without recorded provenance and licence, recorded against the licence gate in `docs/licensing.md` (recorded on #67). This document does not restate that policy.

## Known debt

The Floor violations that exist today are listed here. They are the only permitted ones: no new violation may be added, and once a lint baseline exists it may only go down. Items marked unowned have no ticket of their own, and this document opens no ticket.

Cleared by the renderer token migration (D90): every hard-coded hex, `rgb()`/`hsl()` value and gradient left the renderer sources; the arbitrary radii became `--r-field`, `--r-card`, `--r-panel` and `--r-modal`; the shell gained one global `:focus-visible` rule that draws the ring and sets no radius, and one global reduced-motion block; every transition and the single pulse carry a reduced-motion fallback; the page background is `bg-[var(--canvas)]` in `index.html`; and `theme-tokens.test.ts` plus `control-styles.test.ts` cover the tokens and the shared control.

- 14 arbitrary type values with no type-scale tokens: `text-[26px]` twice, `text-[15px]`, four `tracking-[...]` and seven `leading-[...]`, across `App.tsx`, `arrival-view.tsx`, `work-view.tsx` and `inbox-view.tsx`. Unowned.
- The arrival input's placeholder is `--faint` (`#5c5c61`), 2.94:1 on `--surface`, the input's own background, where the rest of the secondary text is `--muted` at 5.99:1 there. Unowned.
- `src/main/index.ts:73` sets the window `backgroundColor` to the old canvas `#101114`, not `--canvas` (`#060609`); it is outside the renderer, so the renderer token checks do not see it. Unowned.
- No real-render check at 900x600, 1280x800 and 1600x1000; only the packaged Playwright e2e runs. Unowned.

Checks that do exist: `pnpm check` (tsc twice, Biome, Vitest), the packaged Playwright e2e, the token parity and contrast guard in `theme-tokens.test.ts`, and the shared control guard in `control-styles.test.ts`.

The palette is decided: the shell uses the Unkey semantic tokens in `index.css` (D90). The warm arrival palette and the card gradients are gone; Arrival keeps its layout, copy and face.

## Master and overrides

A per-screen exception is allowed only as an override recorded in `docs/engagement/decisions.md`. Each override states the screen, the rule number, why the rule cannot hold there, and what replaces it. An unrecorded exception is a Floor failure.

Recorded overrides, one line each (`<screen>` | rule `<n>` | `<why>` | `<what replaces it>`):

- none open. The one recorded exception, the renderer shell's hard-coded Tailwind hex and card gradient under rules 3 and 4, was closed by the token migration (D90).

Earlier records citing this document's "The shell and the face" section (D27, system-map-106, face-port-exceptions) mean the v0.1.2 source document, not this file; those face rules are carried by #106, except where `docs/engagement/face-port-exceptions.md` records otherwise.

Identity (the face and the icon) is fixed by #106 and D27/D28 and is not an override target. A change to identity goes through a recorded decision amending D27/D28, and icon fixes land in `scripts/generate-icons.mjs` (D31, D35). The packaged icon now sits on a solid dark canvas (D99, #195); the in-app face is unchanged.

## Assets

Every asset enters with recorded provenance and licence (rule 10). The current set:

| asset | source | licence | record |
|---|---|---|---|
| `build/icon.icns`, `build/icon.ico`, `build/icon.png` | rendered from `src/renderer/public/icon.svg` by `scripts/generate-icons.mjs` (dev-only, any OS; D31, D35, D99) | project-owned: the v0.1.2 favicon geometry scaled up, carried by D27/D28 | D27, D28, spec-106 A1, D31, D35, D99 |
| fonts | none shipped; the `--font-*` tokens (`--font-ui`, `--font-heading`, `--font-mono`) name Geist or Geist Mono first and fall back to system families, and no component reads them (classes use Tailwind's `--font-sans`) | not applicable, no font files ship | `index.css`, `face-port-exceptions.md` |

Geist (AgentDesk) is not carried over; only family names appear in `index.css`, with system fallbacks. Adding the font files goes through the asset pre-approval for Geist and Geist Mono in `docs/licensing.md` (#67); no new exception is needed.

## Design review format

Findings are ranked most severe first. Floor violations come above Reflex, and Reflex above Finish. Each finding is one table row. Prose findings and unranked lists are not used.

| # | file:line | rule | finding | fix |
|---|-----------|------|---------|-----|

Close the table with a count line by tier, for example: `Floor 0 · Reflex 0 · Finish 0`.
