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

## Slice C: rail face, wait lighting, rail tests (branch `ticket/106c-rail`, 90 min)

Dispatched after B2 (PR #114) merged; base is main `6f9bedb`. Edits `App.tsx`, `use-ipc-result.ts`,
`desk-view.tsx` and `update-panel.tsx` (hook calls only, no DOM change), plus tests and, if the
tests need it, a face-store reset in `test-setup.ts` (put that change in the RED commit).

**Why C2 was rewritten (2026-12-08).** The first draft wired only `use-ipc-result`. Reading the call
sites showed the two waits in this app that really exceed 100 ms never go through it: `DeskView`
keeps its own `loading` state for the opening brief, and `UpdatePanel` tracks `busy` around the
update check and download. `useIpcResult` itself serves only fast local reads (version footer, inbox,
the arrival gate and view). Wiring only the hook would have left the face dark for the very waits
the ticket's criterion ("a pending IPC call that lasts more than 100 ms lights the face") is about.

**C1.** Replace the gradient `<span>` in `App.tsx` with `<FaceSlot slot="rail" />`; the wordmark
renders `AGENT_NAME` (`Nexuus Bot`, the advisor's recommendation, matching `productName`). The
wrapper `div` keeps its classes. No test asserts the old gradient or the word `Nexuus` in the rail.

**C2.** One `useFaceWait` claim per wait, placed where the wait lives, delay 100 ms, mood `working`:

- `useIpcResult(call, options?: { label?: string })`: claim id from `useId()`,
  `active = status === 'loading'`, label defaults to `Working`, `quiet = status === 'error'`.
  Existing one-argument callers keep working unchanged.
- `DeskView`: claim while `state.status === 'loading'` (including after Retry), label
  `Reading your desk`, `quiet` while the state is `error`.
- `UpdatePanel`: claim while `busy`, label `Downloading the update` when
  `state.status === 'downloading'`, `Checking for updates` when `'checking'`, otherwise `Working`;
  `quiet` when the action ended in an error.

**C2b (D46, required).** `useFaceWait`'s store does not honour `quiet` at release time: `releaseWait`
marks `ended` and `failedSeen` from the info it is given but reads `entry.quiet`, which `claimWait`
fixed at claim time. In the oracle that was safe because its callers knew their quiet-ness up front;
here quiet-ness is only known when the request fails, so a failed request flashed `done` for 1.6 s
(12 of the slice's RED tests). One line in `src/renderer/src/face/store.ts` `releaseWait`, next to the
`failedSeen` line: `if (info.quiet) entry.quiet = true`. This is a recorded deviation from the
verbatim port and belongs in `face-port-exceptions.md`; `face.test.ts`, the brain trace and the store
tests stay green with it. Do not "fix" it at the call sites by passing `failed` instead: `failed`
means blocked (D34) and would show a state the owner deferred.

**C3 (D34, D43).** No `failed` is ever passed from an IPC result. A failed request ends its wait
quietly: no `done` flash, no `blocked`, the face returns to idle. Blocked arrives with the desk
health signal (#113). Watch one trap: `quiet` flips in the same render in which `active` goes false,
so the claim effect re-runs once before the gate state catches up; the end-to-end test below must
prove the face still ends idle with no leftover timers.

**C4 tests.**

- `use-ipc-result.test.tsx` (the hook has no tests today): the unchanged contract (loading, success,
  envelope error, bridge rejection, stale-result guard after unmount) plus the lighting: a call that
  settles after 100 ms lights the face with its label, one that settles sooner never does, a success
  after lighting flashes `done` then returns to idle, a failure ends silently with no `done` and no
  `blocked`, two concurrent hooks release independently.
- `desk-view.face.test.tsx`, `update-panel.face.test.tsx`: the same lighting contract at each wait,
  with the exact labels above; Retry re-lights; Settings remount does not leak a claim.
- `app-rail.test.tsx` against the real `App`: the face renders first in the brand row (before the
  wordmark), `aria-hidden`, nothing focusable inside it, the order is asserted two ways (the jsdom
  test computes the tab order itself because jsdom cannot press Tab and `user-event` is not
  installed; the e2e presses the real Tab key), Tab from the document reaches the first
  rail button, the wordmark is `Nexuus Bot`, no element carries the old gradient class, the footer
  and nav are untouched, and `FaceSlot slot="modal"` inside the app hides the rail face.
- `e2e/face-rail.spec.ts` (packaged app, real Chromium): the first real-browser check of B1 and B2.
  `[data-face-slot="rail"]` exists with `aria-hidden="true"`, holds two `.face-eye` elements and a
  `.face-box` of 32 by 32 CSS px, sits before the wordmark, and the **computed** colours match the
  tokens (`.face-box` background `rgb(251, 251, 251)`, eyes `rgb(6, 6, 9)`), which proves the Tailwind
  build did not drop or reorder the face CSS. With `emulateMedia({ reducedMotion: 'reduce' })` the
  computed `transition-duration` of `.face-box` is `0s` (vacuous on its own - `index.css` sets no
  transition on the face - so the test also checks the built CSS carries the `prefers-reduced-motion`
  rule and that the eyes do not move toward a real pointer under reduced motion, while they do move
  without it: measured 0 -> 1.91 px right, -0.32 px left, left threshold < -0.1 with a 0.2 px margin,
  stable over 3 runs). The eyes follow the pointer: record the eye
  offset at rest, move the real mouse well to one side of the face, poll up to 3 s for the offset to
  move toward the pointer, then back for the opposite side. Attach a screenshot of the rail to the
  test result so a human can look at it.

**C4b.** `useIpcResult` also serves `FirstRunGate`'s `secret:has`, so a slow key check would claim on the Arrival screen where no rail is mounted (a store claim with no visible face, released normally). Accepted, not tested.

**C5 closing.** The PR says `Part of #106 (slice C, final)`, not `Closes`: one ticket criterion
("a broken desk shows blocked at rest") is waived by D34 and followed up in #113, so the owner
confirms the exception rows before the orchestrator closes the issue with a criteria-to-evidence
table.

## Order, estimates, kill rule

A (75 min) and B1 (45 min) start in parallel now: disjoint files. B2 (150 min) starts after B1
lands (it needs the golden and the types). C waits for #36/#60. Kill at 3x an estimate, reported
before any retry. No new dependency, migration or settings key in any slice. Every slice: a fresh
verifier writes RED tests and commits them locally, the builder implements without touching them,
a second fresh verifier reviews the PR. Per D15, Claude verifiers are always fresh spawns.
