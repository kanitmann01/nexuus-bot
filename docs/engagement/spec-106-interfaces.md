# Spec: #106 keep the agent face and icon (four slices)

Source of truth: `~/fde-dev/agent-desk` at `7e794ae2`. Port map: `system-map-106.md`.
Decisions: D27-D33. Exceptions: `face-port-exceptions.md` (owner-approved drops).
**DEFAULT** marks behaviour the owner may still change; nothing structural depends on it.

## Slice A: the icon (branch `ticket/106a-icon`, 75 min)

**A1. One SVG source.** `src/renderer/public/icon.svg` (Vite serves `/icon.svg`): the v0.1.2
favicon geometry scaled x32 into a 1024 viewBox, with the **dark-scheme variant hard-coded**
(body `#FBFBFB`, eyes `#060609`):

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <rect fill="#FBFBFB" x="0" y="0" width="1024" height="1024" rx="352"/>
  <rect fill="#060609" x="208" y="416" width="224" height="192" rx="64"/>
  <rect fill="#060609" x="592" y="416" width="224" height="192" rx="64"/>
</svg>
```

No `<style>`, no `@media`: the rasterisers do not emulate a colour scheme.

**A2. Committed binaries, no converter in the build path.** Commit `build/icon.icns`,
`build/icon.ico` and `build/icon.png` (512x512). `app-builder-lib@26.18.0` returns a source that
already has the target extension **without calling its icons tool** (`iconConverter.js:183-201`;
`.icns` returns directly, `.ico` is size-checked in JS at >=256, `.png` returns with its
dimensions). This matters: the icons toolset electron-builder would otherwise download
(`toolsets/icons.js:10-25`, `icons-bundle.tar.gz`, sha256 `4e5bb546...66f9`) contains
`resvg.wasm` (MPL-2.0) and `vips.wasm` (libvips, LGPL-2.1) - non-MIT build tooling the repo rule
does not allow without owner approval. Committed artifacts keep it out of CI and out of every
build. Fixes the advisor's licence blocker. **Empirical proof required in the PR:** run
`corepack pnpm dist:dir` with an empty electron-builder cache (`~/Library/Caches/electron-builder`
moved aside) and show that no `icons@1.2.3` directory is created - code reading alone is not
enough.

**A3. One-off generator, dev only.** `scripts/generate-icons.mjs`, not wired into any build
script: rasterise the SVG with Playwright's Chromium (Apache-2.0, already an approved dev tool),
resize with macOS `sips`, build the iconset with `iconutil`, and pack the ICO with a small
pure-JS writer in the same script (no dependency). The implementer runs it once and commits the
outputs; the script stays for reproducibility and says in a comment that it needs macOS and is
not part of the build.

**A4. Packaging config.** `electron-builder.yml` gains explicit per-platform icons:
`mac.icon: build/icon.icns`, `win.icon: build/icon.ico`, `linux.icon: build/icon.png`.

**A5. Window icon (kept in scope, no owner cut).** `extraResources` gains
`{ from: build/icon.png, to: icon.png }`; `src/main/index.ts` passes `icon` to `BrowserWindow`
**only on `linux` and `win32`**, resolved from `process.resourcesPath` when packaged and from
`build/icon.png` in dev. macOS takes the bundle icon.

**A6. Renderer.** `src/renderer/index.html` gains `<link rel="icon" type="image/svg+xml" href="/icon.svg" />`.
The CSP injected by `electron.vite.config.ts:11-30` already allows it.

**A7. Tests (RED first).**
- `src/main/icon-config.test.ts`: the SVG parses, has viewBox `0 0 1024 1024`, exactly three rects
  with the colours and geometry above, and no `<style>`/`@media`/`prefers-color-scheme`; the three
  binaries exist, `build/icon.png` is 512x512, `build/icon.ico` reports >=256 and `build/icon.icns`
  starts with the `icns` magic; `electron-builder.yml` names all three; `extraResources` carries the PNG.
- `e2e/packaged-icons.spec.ts`: `electronApp.evaluate(({ app }) => app.getFileIcon(process.execPath))`
  returns a non-empty PNG that is **not byte-identical** to the icon of the unpacked Electron
  binary (`node_modules/electron/dist/...`), so the assertion is real on the Windows smoke job too;
  on `darwin`, additionally `Contents/Resources/icon.icns` exists and differs from Electron's
  `electron.icns`; on `linux`, assert the packaged `resources/icon.png` exists, and record in the
  PR that AppImage/.deb icon placement is not asserted.

## Slice B1: tables, tokens, parity golden (branch `ticket/106b1-face`, 45 min)

**B1.1 Port verbatim.** `src/renderer/src/face/{name,moods,config}.ts` copied from the source.
Exports, types, values, ordering and JSDoc stay identical. Allowed edits, each listed in the PR:
formatting for Biome (the target omits semicolons), and type narrowing for
`exactOptionalPropertyTypes` / `noUncheckedIndexedAccess`. **Forbidden:** `any`, `as unknown as`,
`@ts-ignore`, `@ts-expect-error`, `biome-ignore`, and any change to a value.

**B1.2 Tokens, copied exactly.** `src/renderer/src/index.css` gains the source's `:root` blocks:
the Unkey colour block (`frontend/src/index.css:26-50`) minus `--cell-texture`, `--hero-light` and
`--chevron` (they carry data URLs and a gradient), and the geometry block
(`frontend/src/index.css:109-116`) verbatim:

```
--r-card:8px; --r-control:6px; --r-inner:4px; --r-pill:6px; --dur:120ms;
--font-display:var(--font-heading); --font-ui:...; --font-mono:...; --shadow-card:none; --shadow-card-hover:none;
```

plus `--heading-weight:560` and `--font-heading` from the Unkey block. Also add the `.face-slot`,
`.face-box`, `.face-sm`, `.face-eyes`, `.face-eye` rules and the `prefers-reduced-motion` freeze
from `frontend/src/index.css:986-1020`. Existing Tailwind classes in `App.tsx` are not migrated
here (see D30 and the follow-up ticket).

**B1.3 Parity golden.** `src/renderer/src/face/__fixtures__/face-parity.json`, generated once from
`7e794ae2` by a throwaway script outside the repo, holding: `sourceSha`, `generator` (the command
and one line of description), `defaultPreset`, `presetIds`, `presets` (all four, body/eyes/motion/
moods), `moods`, `moodPoses`, `moodDefaultLabels`, `formatFaceTooltip` for every mood,
`priorityOrder`, `comparePriority` matrix, `resolveFaceConfig` output for every preset,
`doneDurationMs`, `agentName`, `agentInitials`. Tests deep-equal the ported exports against it;
regenerating the JSON to match a drifted port is forbidden.

**B1.4 Tests.** `face-parity.test.ts` (the golden), `moods.test.ts` (labels, tooltip text, priority
matrix), and a tokens guard limited to the **face rules** (no hex, `rgb()` or gradient inside
`.face-*` rules; the reduced-motion freeze present). The hex ban must not apply to the token block,
which is where the values legitimately live.

## Slice B2: behaviour, the hard half (branch `ticket/106b2-face`, 150 min)

**B2.1 Port verbatim.** `brain.ts`, `store.ts`, `FaceProvider.tsx`, `FaceSlot.tsx`, `AgentFace.tsx`,
`useFaceWait.ts`, `useFaceActivity.ts`, same rules as B1.1. No `sheet.tsx`, no `sheet.css` (the
only source files that import a stylesheet). The first failure to expect is `pnpm check` on the
ported `brain.ts`, `store.ts` and `FaceSlot` under the two strict flags: narrow the types, never
silence them.

**B2.2 Golden extension.** Add to the parity JSON a **deterministic brain trace**: for every preset
and every mood, N fixed time steps with the injected clock and seeded random, reduced motion on and
off, recording the same output the source produces. `brain.ts` takes its clock and random source by
injection (`brain.ts:11,98-107,125`), so this is cheap and it is the only guard against drift in
the 1,197 lines that are easiest to break.

**B2.3 Tests.** `face.test.ts` ported as is (it imports only `../face/*`); new focused tests for
`useFaceWait` (100 ms gate, `failed` holds blocked, `quiet` ends without a done, unmount withdraws)
and for the modal slot hiding the rail slot, written with small local components rendered by
Testing Library - no source components, no `@testing-library/user-event` (this slice adds **no**
dependency). Add a test that the brain reports sleeping once settled (`brain.ts:743`) and one that
a StrictMode double mount does not double-claim a wait. Rail and brand-row tests move to slice C.
`face-pass` and `face-memory-waits` are listed in `face-port-exceptions.md`.

**B2.4 No UI change.** `App.tsx` is untouched, so the rail keeps the gradient mark until C.

## Slice C: rail face, wait lighting, rail tests (branch `ticket/106c-rail`, 60 min)

Dispatched after #36 (PR #108) and #60 (PR #107) merge; all three edit `App.tsx`.

**C1.** Replace the gradient `<span>` in `App.tsx` with `<FaceSlot slot="rail" />`; the wordmark
renders `AGENT_NAME` (`Nexuus Bot`, DEFAULT per the advisor's recommendation and matching
`productName`). No test asserts the old text.

**C2.** `use-ipc-result.ts` registers one `useFaceWait` claim per call: `active = state.status ===
'loading'`, `delayMs = 100`, mood `working`, `failed` when the result is an error, and the claim id
is a `useId()` value so two hooks never collide. The hook gains an optional second argument
`{ label?: string }` defaulting to `Working`; existing call sites (one argument) keep working
unchanged. No new channel, no new state, no timer in main.

**C3.** Blocked at rest is out of scope by owner decision D34 (`face-port-exceptions.md`); the desk
has no health signal yet and #113 adds one. Do not fake it from a failed IPC call.

**C4.** Tests: the rail tests rewritten against the target `App` (face renders before the wordmark
in the brand row, the face is `aria-hidden` and holds nothing focusable, the wordmark shows
`AGENT_NAME`, the gradient mark is gone), the wait-lighting tests (a call slower than 100 ms lights
the face with its label, a faster call never lights it, a rejected call holds `blocked` until the
next call, two concurrent calls release independently), and one packaged e2e asserting the rail
renders `[data-face-slot="rail"]` with `aria-hidden="true"` and two eyes. The target rail has no
collapsed state, so the source's collapsed-rail rules are not carried (exceptions file).

## Order, estimates, kill rule

A (75 min) and B1 (45 min) start in parallel now: disjoint files. B2 (150 min) starts after B1
lands (it needs the golden and the types). C waits for #36/#60. Kill at 3x an estimate, reported
before any retry. No new dependency, migration or settings key in any slice. Every slice: a fresh
verifier writes RED tests and commits them locally, the builder implements without touching them,
a second fresh verifier reviews the PR. Per D15, Claude verifiers are always fresh spawns.
