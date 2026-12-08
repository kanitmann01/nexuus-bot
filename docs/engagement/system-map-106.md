# System map: #106 keep the agent face and icon (v0.1.2 parity)

Read-only recon by the orchestrator, 2026-12-08. Source repo `~/fde-dev/agent-desk`
at `7e794ae2` (clean tree). Target: `nexuus-bot` at `origin/main` (`afa71d8`, plus
#103/#59 merged). Decisions behind this: D27 and D28.

The previous recon agent returned mostly `UNVERIFIED`; this map replaces it. Every
fact below was read directly (file and line cited). Anything not read is marked
**NOT READ**.

## 1. The face module (source)

`frontend/src/face/`, 2,542 lines, React 19 only, no third-party dependency:

| File | LOC | Role |
|---|---|---|
| `brain.ts` | 766 | animation controller; `createFaceBrain`, `FaceClock`, `prefersReducedMotion`; rAF, timers, `document`/`window`, `performance` |
| `store.ts` | 431 | module-level singleton: waits, activities, modal slots, pointer subscribers, mood priority |
| `sheet.tsx` | 309 | dev review sheet (230+ lines of markup); imports `../index.css` and `./sheet.css` |
| `config.ts` | 267 | `FACE_PRESETS` (4), `DEFAULT_FACE_PRESET = 'visor'`, `FACE_PRESET_IDS`, `resolveFaceConfig`, motion defaults |
| `moods.ts` | 261 | `FACE_MOODS` (8), `MOOD_POSES`, `FACE_PRIORITY_ORDER`, `EyeShape`, `DONE_DURATION_MS`, tooltip |
| `AgentFace.tsx` | 184 | renders `.face-box` + two eyes, writes CSS custom properties from config |
| `useFaceWait.ts` | 108 | the wait claim: `delayMs = 100` default, `failed`/`quiet`, withdraw on unmount |
| `FaceSlot.tsx` | 57 | `slot: 'rail' \| 'modal'`, `aria-hidden`, hides rail while a modal slot is mounted |
| `useFaceActivity.ts` | 48 | `useFaceActivity` registration hook |
| `FaceProvider.tsx` | 52 | hooks over the store (`useFaceState`, `useFaceActions`) - not a React context provider |
| `name.ts` | 5 | `AGENT_NAME = 'Nexuus Bot'`, `AGENT_INITIALS = 'NB'` |
| `sheet.css` | 54 | review-sheet only |

Production dependency edges: `AgentFace -> brain, config, moods`; `FaceSlot -> AgentFace,
config, FaceProvider`; `store`, `brain`, `moods`, `config` are UI-framework free apart from
`AgentFace.tsx`/hooks. `sheet.tsx`/`sheet.css` are dev-only and are **not** part of the port.

Waits are registered outside the face module too: `components/Button.tsx` and
`components/useBusy.ts` (the shared primitives), plus direct `useFaceWait` callers:
`assistant/Conversation.tsx`, `assistant/AssistantApp.tsx`, `memory/MemoryGraph.tsx`,
`memory/feedback.tsx`, `memory/loop/MemoryLoop.tsx`, `marketplace/DescribePlugin.tsx`,
`dashboard/TrackerSetup.tsx`, `dashboard/pending.tsx`. `useFaceActivity` is used by
`DescribePlugin`, `Dashboard`, `TrackerSetup`, `InstanceWalk`, `CommandBar`.

## 2. Tokens and styles

The face reads only semantic tokens. `config.ts` = `heading`, `surface`, `surface-2`,
`surface-3`, `canvas`, `accent` (body fill); `none`, `rule`, `rule-strong`, `accent`,
`heading` (border); `canvas`, `heading`, `accent`, `text` (eyes). `AgentFace.tsx:46-56`
turns them into `--face-bg`, `--face-border`, `--face-eye`.

`.face-slot`, `.face-box`, `.face-eyes`, `.face-eye` styles are in `frontend/src/index.css:986-1014`
and read `--r-card`, `--r-control`, plus the `--face-*` variables. Reduced motion:
`prefers-reduced-motion` freezes `.face-box`/`.face-eye` transitions (`index.css:1020`).

The brand row is `frontend/src/shell/shell.css:28-30` (`.sh-brand` flex row, 8px gap,
`--font-display` 20px, `--heading-weight` 560) and `Shell.tsx:562-564` composition: `FaceSlot`
first, then the wordmark. Collapsed-rail and phone-bar rules hide the wordmark but keep the
face (`shell.css:94-95`, `110-112`).

Three themes are declared in `frontend/src/index.css`: Unkey (dark, default, `:root[data-theme="unkey"]`,
lines 25-50), Coforge (dark blue, 53-79), Momentuum (light, 81-...). **Unkey is the theme closest
to the target's look** (canvas `#060609`, accent `#E1F56A`, heading/text `#FBFBFB`), while the target
currently paints a near-black `#101114` canvas with `#101114`/`#0b0c0e` panels and a warm `#d9c8a9` mark.

Minimal token set the face plus the brand row need: `canvas`, `surface`, `surface-2`, `surface-3`,
`rule`, `rule-strong`, `text`, `heading`, `accent`, `focus`, plus the geometry the source fixes at
`--r-card:8px`, `--r-control:6px`, `--r-inner:4px`, `--r-pill:6px`, `--dur:120ms`,
`--heading-weight:560`, `--font-display:var(--font-heading)` (`frontend/src/index.css:109-116`). The target uses Tailwind v4 (`@import "tailwindcss"` + `@theme` in
`src/renderer/src/index.css`), so a plain `:root { --canvas: ...; }` block or `@theme` entries expose
the same names with no new dependency.

## 3. Wiring in v0.1.2

- `Shell.tsx` owns the rail and the brand row (lines 496-570 quoted above); the face is decorative.
- `FaceSlot` registers modal slots with the store and returns `null` for the rail while a modal
  slot exists (`FaceSlot.tsx:36-46`) - one face on screen at a time.
- Mood selection is priority-ordered: `request > done > blocked > waiting > pass > listening > idle`
  (`moods.ts:26-40`); `store.ts` holds waits/activities and merges claims by `claimId`.
- Waits: 100 ms no-flicker gate, phase label as the tooltip, `failed` holds `blocked` until cleared,
  `quiet` ends without a done (`useFaceWait.ts:11-18, 44-56`).
- Background truth: `Shell.tsx:418+` maps a running pass to `working` at the lower rank, waiting items
  when nothing higher runs, and a broken desk to `blocked` at rest (design-language.md, "The shell and the face").

Target equivalents (no new features invented, just the hook points): `use-ipc-result.ts` exposes
`loading` per call (one natural wait source), `App.tsx` renders the rail, and the only other
long-running work is the #60 update check.

## 4. Tests to port (source, `frontend/src/test/`)

| File | LOC | `it`s | Port verdict |
|---|---|---|---|
| `face.test.ts` | 824 | 21 | adapt: exports, store/brain/slot behaviour; a few mounts use `react-dom/client` |
| `face-rail.test.tsx` | 484 | 10 | adapt: brand row, collapsed rail, phone bar |
| `face-wait.test.tsx` | 412 | 12 | adapt: 100 ms gate, failed/quiet, withdraw |
| `face-memory-waits.test.tsx` | 755 | 19 | adapt: wait/activity interplay with memory and brief flows |
| `dialog-face-takeover.test.tsx` | 197 | 3 | adapt: modal slot hides the rail slot |
| `face-pass.test.tsx` | 67 | 2 | copy: background pass mapping |
| `tokens.test.ts` | 696 | 52 | **subset**: port the bans (no hex/rgb literal, no gradient/glow/glass/blur, reduced-motion freeze, concentric radii, self-hosted fonts + license notices). Drop the Python-server-sheet, docs/design and marketplace rules |
| `shell.test.tsx` | 576 | 37 | subset: brand row and shell only; the rest is source-shell navigation |

Test infrastructure differences: the source tests run in jsdom without a global Electron
setup; the target has `vitest.config.mts` with `globalSetup: vitest.global-electron.ts`,
`fileParallelism: false`, and `src/renderer/src/test-setup.ts`. `matchMedia` is not stubbed
anywhere in the target today - the face's `prefersReducedMotion` needs a stub in the ported tests.
Copy tests with those edits; do not carry source server fixtures.

## 5. Parity oracle

Simplest honest proof: commit a JSON of the source tables - `DEFAULT_FACE_PRESET`, `FACE_PRESETS`
(all four, with `body`/`eyes`/`motion`/`moods`), `FACE_MOODS`, `MOOD_POSES`, `FACE_PRIORITY_ORDER`,
`DONE_DURATION_MS`, `AGENT_NAME`, `AGENT_INITIALS` - generated once from `7e794ae2`, and assert
deep equality in the target. Put the golden beside the module
(`src/renderer/src/face/__fixtures__/face-parity.json`), not in `harness/`: `harness/` exists to
compare Python behaviour and needs a runner, which this check does not.

## 6. Icon pipeline (facts, electron-builder 26.18.0 in the worktree)

`frontend/public/favicon.svg` is 32x32: dark rounded square `#060609` with light eyes `#FBFBFB`,
and under `prefers-color-scheme: dark` it inverts to a light square with dark eyes. The rect radius
is 11/32.

`app-builder-lib@26.18.0` resolves an icon from `directories.buildResources` (target: `build/`),
searching `[buildResourcesDir, projectDir]` (`platformPackager.js:676`). Accepted inputs and their
consequences:

- A source that **already has the target extension** is returned without conversion
  (`iconConverter.js:183-201`): `.icns` for `icns` directly, `.ico` size-checked in JS (>=256 px),
  `.png` for the Linux `set` with its own dimensions.
- Anything else (an `.svg`, a smaller `.png`, a directory) goes through `runIconsTool`, which
  downloads and executes the `icons@1.2.3` bundle (`toolsets/icons.js:10-25`, sha256
  `4e5bb546c9d3ab0c2bbacc22857467bf415f742a34c2be9dd138779d2fc066f9`). The bundle (fetched and
  inspected on 2026-12-08) contains `icon-tool.js`, **`resvg.wasm` (MPL-2.0)** and
  **`vips.wasm` (libvips, LGPL-2.1)** - non-MIT build tooling that the repo licence rule does not
  allow without owner approval. An SVG source is therefore **not** free of charge, contrary to the
  first draft of this map.
- Consequence for #106: commit `build/icon.icns`, `build/icon.ico` and `build/icon.png` (512 px)
  produced once by a dev-only script (Playwright Chromium + macOS `sips`/`iconutil` + a pure-JS ICO
  writer, no dependency). The build then never calls the toolset. `linux` `set` finds `icon.png`
  before `icon.svg` (`iconConverter.js:120-124`), so Linux gets the PNG.

Target today: `electron-builder.yml` sets `directories.buildResources: build` and no icon;
`build/` contains only `app-update.yml`; `src/main/index.ts:43` creates the BrowserWindow with no
`icon`; `src/renderer/index.html` has no favicon link. `extraResources` already exists
(`electron-builder.yml:19`), so the window icon can ship as `icon.png`. Linux/Windows window icons
come from the `BrowserWindow` option; macOS packaged uses the bundle `.icns`.

## 7. Risks

- `AgentFace` writes CSS custom properties through React inline `style`. The CSP is injected at
  build time by `electron.vite.config.ts:11-30` and already allows it (`style-src 'self' 'unsafe-inline'`),
  so no CSP change is needed; a future `style-src-attr` tightening would break the face.
- `brain.ts` runs rAF and timers and tracks the pointer; the source claims it sleeps when settled or
  hidden (**NOT AUDITED** in the port). Power regressions are the risk to watch in the packaged app.
- The store is a module-level singleton; React 19 StrictMode double effects must not double-claim
  waits (the source handles it with `claimId` merging; assert it in the ported tests).
- The target has one theme; porting the face does not port Coforge/Momentuum (D29, Unkey values).
  The default `visor` preset fills with `heading` (`#FBFBFB`) and paints `canvas` (`#060609`) eyes
  (`config.ts:152-159`), so the visible change is a near-white rounded square with two dark eyes in
  the rail; `--accent: #E1F56A` is defined but only the dev-only `instrument` preset reads it.
- `AGENT_NAME` is `Nexuus Bot` while the target rail says `Nexuus` and the window title is `Nexuus`.

## 8. Slices (revised after the advisor review; see `spec-106-interfaces.md`)

1. **A icon** (75 min, `ticket/106a-icon`): `src/renderer/public/icon.svg`, committed
   `build/icon.{icns,ico,png}` generated once by `scripts/generate-icons.mjs`, per-platform icon
   keys, `extraResources` PNG plus the `BrowserWindow` icon on linux/win32, favicon link,
   unit test and packaged e2e.
2. **B1 tables, tokens, golden** (45 min, `ticket/106b1-face`): `name`, `moods`, `config`, the exact
   token blocks, the parity JSON (tables, labels, tooltip, priority matrix, `resolveFaceConfig`).
3. **B2 behaviour** (150 min, `ticket/106b2-face`): `brain`, `store`, `FaceProvider`, `FaceSlot`,
   `AgentFace`, the two hooks, the brain trace added to the golden, `face.test.ts` ported, new
   focused wait and modal-slot tests.
4. **C rail and waits** (60 min, `ticket/106c-rail`): after #36/#60; the rail face, `use-ipc-result`
   wait claims, the rail tests rewritten, one packaged e2e.

A and B1 start now (disjoint files: A touches `build/`, `resources` paths, `electron-builder.yml`,
`src/main/index.ts`, `index.html`, a new e2e spec; B1 touches `src/renderer/src/face/*.ts` and
`index.css`). B2 follows B1. C waits for `App.tsx` to be free. Neither A nor B collides with PR
#108/#107, which touch only `App.tsx`, shared contracts and their own tests.

## 9. Owner questions

1. **Icon colour variant.** D28 default: light rounded square with dark eyes (the favicon's dark-scheme
   variant), matching the face on a dark theme. Alternative: the base variant (dark square, light eyes).
2. **Wordmark.** Keep `Nexuus` in the rail while `AGENT_NAME` is `Nexuus Bot`, or show the full name
   beside the face (the source does the latter).
3. **Accent.** Adopt the source `#E1F56A` accent for the face (and later the UI), or keep the current
   warm mark's palette and let the face use the existing token values. The face is designed around the
   theme's `heading`/`accent` tokens, so either works, but the visible result differs.
