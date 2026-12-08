# Spec 60 - Update panel interfaces and semantics

Refines plan rev 4 (Task D) for issue #60 ("Update UI: version, changes,
rollback offer"). Owner decisions: D21 (explicit update check ships before the
#55 ledger and names the feed host first), D22 (install disabled on unsigned
macOS). Advisor review `advisor-plan2-review` (CHANGES) is folded in.

## Scope

Contract + main + renderer. **No** new dependency, migration or settings key
(the channel stays in the existing `update_channel` key), **no** ledger (#55),
**no** rollback (#61), **no** change to where the feed URL comes from (the
`NEXUUS_UPDATE_FEED_URL` env var stays; its move and `!app.isPackaged` gate land
at #62/#67 per D18). Any `package.json` or lockfile change goes back to the
gate.

## Contract - `src/shared/ipc-contract.ts`, `ipc-channels.ts`, `desk-api.ts`

1. **Error codes** - append only to `ipcErrorCodeSchema`:
   `UPDATE_NOT_CONFIGURED`, `UPDATE_FEED_INSECURE`, `UPDATE_IN_PROGRESS`,
   `NO_UPDATE_AVAILABLE`, `NO_UPDATE_DOWNLOADED`, `UPDATE_CHECK_FAILED`,
   `UPDATE_DOWNLOAD_FAILED`, `UPDATE_INSTALL_UNSUPPORTED`.
   `guardIpcHandler` and `guardIpcHandlerAsync` are not changed.
2. **State** - `available`, `downloading` and `downloaded` gain two **optional**
   fields: `releaseNotes?: z.string().max(4000)` and `releaseDate?: z.string()`
   (ISO-8601). They are **omitted** when the feed carries none: never `null`,
   never a key holding `undefined`. That keeps every existing exact-state
   assertion (`toEqual({ status: 'available', version })`) green, including the
   protected `*.verifier.test.ts` ones. `idle`, `checking` and `not-available`
   are unchanged.
3. **Feed info** - new channel `update:get-feed`
   (`IPC_CHANNELS.updateGetFeed`, request `updateRequestSchema`, desk API
   `getUpdateFeed()`), result `{ configured: boolean, host: string | null }`:
   `configured` is true when a feed URL is set and parses as a URL; `host` is
   `new URL(feed).host` (no userinfo, path or query), else null. It never
   touches the network.
4. **Platform helper** - shared pure `isInstallSupported(platform: string)`
   returning false for `'darwin'` (every alpha build is unsigned and the macOS
   install path needs a signed app and a temporary localhost server; revisit at
   #64-#66). Main and renderer both use it; the renderer reads the platform from
   `getVersion()`.

Insertion anchors, to keep rebase conflicts with #36 trivial: add the new
channel directly after `updateSetChannel` in `ipc-channels.ts`, the desk API
method directly after `setUpdateChannel`, and the preload entry directly after
`setUpdateChannel`. Edit the updater block of `ipc-contract.ts` in place.

## Main - `src/main/updater/updater.ts`, `src/main/ipc.ts`, `src/main/index.ts`

- `class UpdaterError extends Error` with a typed `code`. When it wraps an
  engine failure it keeps the original as `cause` **and** keeps that message in
  `UpdaterError.message` (internal only; the protected tests assert
  `rejects.toThrow('network down')` and `rejects.toThrow('sha512')`). Only the
  IPC layer maps to the fixed text, so nothing raw crosses the bridge. The
  updater throws it for every expected failure:
  - `check()`: feed unset -> `UPDATE_NOT_CONFIGURED`; unparseable, non-HTTPS,
    credentials, query or hash -> `UPDATE_FEED_INSECURE`; checking or
    downloading -> `UPDATE_IN_PROGRESS`; engine rejection or an inactive engine
    -> `UPDATE_CHECK_FAILED` (state returns to `idle`).
  - `download()`: state is not `available` -> `NO_UPDATE_AVAILABLE`; in flight
    -> `UPDATE_IN_PROGRESS`; engine rejection -> `UPDATE_DOWNLOAD_FAILED` (state
    returns to `available`, as today).
  - `install()`: state is not `downloaded` -> `NO_UPDATE_DOWNLOADED`;
    `installSupported` false -> `UPDATE_INSTALL_UNSUPPORTED` with the state
    unchanged and the engine not called; otherwise keep today's order
    (`quitAndInstall` first, then reset state, so a throw keeps `downloaded`).
  - `setChannel()`: checking or downloading -> `UPDATE_IN_PROGRESS`.
- **D17 fix:** `check()` while the state is `downloaded` returns that state
  unchanged without calling the engine. A check never discards a downloaded
  update.
- `UpdaterOptions` gains `installSupported?: boolean`, **optional and defaulting
  to `true` inside `createUpdater`** (`options.installSupported ?? true`): the
  protected `setup()` helper builds an updater without it and expects `install()`
  to work, and test files are type-checked. Production safety comes from
  `index.ts` passing `isInstallSupported(process.platform)` explicitly. Tests of
  the unsupported path pass `false`. Never make it required with a falsy default.
  The feed info is derived from `feedUrl`.
- `UpdateEngine.checkForUpdates` is widened to
  `updateInfo: { version: string; releaseNotes?: unknown; releaseDate?: unknown }`.
- **Normalization** in main, pure, exported and unit tested:
  - `releaseNotes`: a string is kept; an array of `{ version?, note? }` becomes
    the notes joined by a blank line, each prefixed `<version>:` when a version
    is present; anything else is omitted. Whitespace-only is omitted. Truncate to
    4000 characters ending in an ellipsis. It stays plain text end to end: no
    HTML interpretation, no sanitizer dependency.
  - `releaseDate`: a `Date` (js-yaml turns an unquoted ISO timestamp into one) is
    serialized with `toISOString()` when valid; a string is accepted when
    `Date.parse` is finite and re-serialized to ISO; anything else is omitted.
  - Both fields are carried through `available` -> `downloading` -> `downloaded`.
- `handleUpdaterRequest` catches only `UpdaterError` and maps it to the fixed
  messages below. It never forwards an electron-updater, fs or network message.
  Anything else is rethrown and becomes `INTERNAL` through the guard. Outgoing
  data is parsed with `updateStateSchema` (and the feed schema) before return.

| code | message |
| --- | --- |
| `UPDATE_NOT_CONFIGURED` | Updates are not configured in this build. |
| `UPDATE_FEED_INSECURE` | The update feed must use HTTPS. |
| `UPDATE_IN_PROGRESS` | An update operation is already in progress. |
| `NO_UPDATE_AVAILABLE` | There is no update to download. |
| `NO_UPDATE_DOWNLOADED` | There is no downloaded update to install. |
| `UPDATE_CHECK_FAILED` | The update check failed. |
| `UPDATE_DOWNLOAD_FAILED` | The update download failed. |
| `UPDATE_INSTALL_UNSUPPORTED` | Installing updates is not supported on this build yet. |

## Renderer - `src/renderer/src/update-panel.tsx` (new)

Mounted in the `settings` branch of `App.tsx`, inserted **after** the inbox
branch (the #36 brief branch goes before it). Plain text only; never
`dangerouslySetInnerHTML`.

- **On mount, read-only:** `getVersion()`, `getUpdateChannel()`,
  `getUpdateState()`, `getUpdateFeed()`. No check, no download, no timer, no
  interval. This is asserted.
- Shows the current version, a channel selector (alpha, stable), and the feed
  host ("Checks `{host}` when you press Check"). When `configured` is false it
  shows "Updates are not configured in this build" and disables Check.
- **Check for updates** is an explicit button only. A check while `downloaded` is
  never offered.
- `available`: new version, release date when present, the release notes as
  plain text, **Download** and **Not now**.
- `downloading`: progress-free "Downloading..." state, no actions.
- `downloaded`: **Install and restart** plus the unsigned-build warning. Disabled
  with a one-line explanation when `isInstallSupported(platform)` is false. After
  pressing it the panel does not show a success state (failures arrive after the
  app has started quitting); an immediate error envelope is shown with its code.
- `not-available`: "You are up to date."
- Errors: the fixed message plus `data-error-code`, never raw text.
- **Not now** is renderer-only, held in App-level state
  (`dismissedUpdateVersion`) so re-opening Settings in the same session does not
  re-offer the same version. No new IPC, no settings key. Nothing is persisted
  and rollback stays in #61.
- Root carries `data-update-state` (`idle`, `checking`, `available`,
  `downloading`, `downloaded`, `not-available`, `error`, `not-configured`).

## Tests required (integrator writes them with the code)

1. `updater.test.ts` additions: every error code above from the updater; D17
   (state stays `downloaded`, engine not called); `install()` unsupported;
   install-throws-keeps-`downloaded` (existing regression stays green).
2. Normalization unit tests: string, array, null, undefined, `Date`, invalid
   date, over-long notes, whitespace-only; and that absent fields are omitted
   keys (not `null`).
3. `updater-feed.test.ts`: add `releaseNotes` and an **unquoted** `releaseDate` to
   the feed yml and assert both end to end through `check()`.
4. `ipc` tests: fixed messages per code; unexpected throw -> `INTERNAL`; strict
   empty payload for `update:get-feed`; sender validation.
5. `update-panel.test.tsx` with a fake `window.desk`: every `data-update-state`;
   no desk call besides the four reads after mount even after fake timers
   advance a long time; Not now hides the offer and survives a Settings remount;
   Install disabled on darwin; notes rendered as text (an HTML string appears
   escaped, not as elements).
6. `e2e/updater.spec.ts`: the failed-check assertion changes from `INTERNAL` to
   `UPDATE_CHECK_FAILED`. New packaged spec (or an extension of it): Arrival ->
   Settings -> assert the panel and version, wait 3 s and assert zero feed
   connections, then press Check and assert connections > 0 and
   `data-error-code="UPDATE_CHECK_FAILED"`.

Release notes and date cannot be proven in the packaged E2E (a self-signed HTTPS
feed is rejected), so items 2-3 carry that proof.

## `updater.ts` must stay self-contained

The protected `updater-feed.verifier.test.ts` (lines 44-48) type-strips
`updater.ts` with `stripTypeScriptTypes`, writes it to a temp dir and imports it
as `.mjs`. So:

- only `import type` from other files (a value import will not resolve there);
- erasable TypeScript syntax only: no parameter properties, no enums, no
  namespaces. Write `UpdaterError` with an explicit field:
  `readonly code: UpdateErrorCode` assigned in the constructor body, calling
  `super(message, { cause })`;
- `UpdaterError`, the code type and the release-notes/date normalization all live
  in `updater.ts` (exported from there);
- `isInstallSupported` lives in `src/shared/` and is imported by `index.ts` and
  the renderer only, never by `updater.ts`.

## Comment and wording discipline (static scans read comments too)

- `updater.ts`: exactly one `.checkForUpdates(` and one `.quitAndInstall(`
  occurrence, and the words `setInterval`, `setTimeout` and
  `checkForUpdatesAndNotify` must not appear at all, comments included.
- `main/index.ts`: none of `checkForUpdates`, `downloadUpdate`, `quitAndInstall`,
  `setInterval`, and no `.check()`, `.download()`, `.install()` text, comments
  included. `isInstallSupported(process.platform)` is fine.
- No production source that mentions "updat" may contain the literals
  `createServer` or `127.0.0.1` (say "a temporary local server" in comments).
- Renderer: any helper that is not named `*.test.ts(x)` is scanned as production
  code, so name fake-desk helpers `*.test.ts(x)` or keep them out of
  `src/renderer`. The panel must not use `setTimeout` or `setInterval`.
- `updateRequestSchema` stays `z.void()` (undefined only); `update:get-feed`
  reuses it.

## Protected tests (do not edit)

`updater.verifier.test.ts`, `updater-feed.verifier.test.ts`,
`updater-runner-args.verifier.test.ts` and `e2e/updater-https.spec.ts` are
locked. The contract above is shaped to keep them green:

- exact-state `toEqual` assertions -> release fields are optional and omitted;
- `rejects.toThrow('network down' | 'sha512')` -> `UpdaterError.message` keeps the
  engine message;
- exactly one `.checkForUpdates(` and one `.quitAndInstall(` call site in
  `updater.ts`, and no `setInterval`, `setTimeout` or `checkForUpdatesAndNotify`
  there; nothing in `main/index.ts` named `checkForUpdates`, `downloadUpdate`,
  `quitAndInstall` or `setInterval`, and no `.check()`, `.download()` or
  `.install()` call there;
- the preload references every `IPC_CHANNELS.update*` key literally (the new
  `updateGetFeed` too) and uses no `ipcRenderer.on`, `.send` or `.once`;
- `electron-updater` stays an exact pin and every `dist:*` script keeps
  `--publish never`.

Two static guards in `updater.verifier.test.ts` were written for #59 ("the
renderer never references updater APIs", and the repo-wide `.downloadUpdate(`
scan that also catches `window.desk.downloadUpdate()`). They are obsolete by
design because #60 is the ticket that gives the renderer an updater panel. An
independent verifier session amended exactly those two before the integrator
starts: commit `7f1bd3b` on `ticket/60-update-panel` (decision D25), with
negative controls. `7f1bd3b` stays in the branch history; do not rewrite it. The amended guards still
forbid `electron-updater`, `ipcRenderer` and raw `update:` channel strings in the
renderer. Do not edit them. If you hit any other conflict, stop and report the
exact assertion.
