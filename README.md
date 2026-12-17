# Nexuus Bot

Nexuus Bot is a personal agent desktop app for the work on your machine. It is a TypeScript Electron app with a React 19 renderer, typed IPC between the renderer and main process, and local SQLite storage using better-sqlite3 and Drizzle. There is no localhost HTTP server in the app.

**Status:** Alpha development, not execution-ready for the full agent workflow. The desk can show an opening brief from a local CSV workbook and inbox, a combined work view, and a streaming ask surface whose agent can read its stores and edit or forget its own skills. The app includes an approval path for marking an inbox item read, a memory gate, early feedback-based learning tools, a Ledger that shows what was sent to the model and what came back, a Studio screen for authoring plugins, and an explicit update panel. These are slices of the product, not proof that the full [North Star path](docs/alpha-transition-plan.md#7-the-north-star-path-alpha-proof-standard) works.

The target is an agent that writes its own brief, chooses its tools, remembers through the gate, and improves its memory, beliefs and skills from interactions and its own runs without changing model weights. That Hermes-style learning and the complete cross-platform alpha proof remain work in progress. The brief's data is deterministic and the narrative is written by the model through the outbound ledger.

## Screenshots

![Placeholder for a future Nexuus Bot desk screenshot](docs/assets/desk-placeholder.svg)

*Placeholder, not an app screenshot. The app is not execution-ready for the full workflow yet.*

## What it does today

- Create one local profile with a passphrase, unlock it on each launch, and log out from Settings. The passphrase is stored as a salted `scrypt` verifier in SQLite; there is no cloud account, no recovery and no file encryption at rest. Every non-auth IPC call is rejected while the desk is locked, and mail polling starts only after unlock.
- On arrival, save an AI key through Electron's encrypted secret store and choose a data folder. In Settings, pick a provider (or Custom) and set its OpenAI-compatible base URL and model; the endpoint editor's `Test connection` sends one minimal call and reports either the time it connected or the specific failure (missing URL or key, unreachable host, timeout, rejected key, unknown model, rate limit).
- Author plugins in Studio, the sixth rail screen: it lists your plugins and the publication queue, edits a draft with a Checks verdict before Publish for review, decides a queued publication (Approve, or Refuse with a reason), and runs an installed plugin's card in the desk as plain text. An unsaved draft survives leaving the editor and is discarded only through a typed confirm; this build does not install a Studio draft.
- Read `workbook.csv` or `workbook.xlsx` from the chosen folder. The columns are `id,text,amount_cents,updated_at` (the Excel reader matches them by name and ignores other columns); the app keeps local snapshots and reports changes. The first read has no earlier baseline.
- Show a brief from workbook changes and unread inbox items. Calendar events come from an iCalendar file you choose in the Calendar place or its Settings card. Recurring events are not expanded and TZID parameters are not applied. The inbox is seeded with sample items when empty, not a live mailbox connector.
- Stream answers from a configured model with source names, and propose supported actions (mark an inbox item read, prepare a mail send or reply to copy and paste, file a mail thread) for approval. Memory and feedback tools exist, but the broader agent toolset and learning standard are not complete.
- Check, download and prepare an update on explicit request. Normal builds resolve releases from the public GitHub Releases for `kanitmann01/nexuus-bot`; nothing is checked at startup or on a timer. `NEXUUS_UPDATE_FEED_URL` overrides the feed for tests and local development. Builds are unsigned; platform installation and rollback support are limited.

## Quick start

Use Node.js 22.12.0 or newer; CI uses Node 24. Install Node with [nvm](https://github.com/nvm-sh/nvm), and use Corepack for the repository's pinned `pnpm@11.15.1`. Run from the repository root:

```sh
nvm install 24
nvm use 24
corepack enable
corepack pnpm install --frozen-lockfile
corepack pnpm dev
```

The first run creates a local profile with a passphrase, then onboarding asks for a local desk name, an AI key and a data folder. The optional local desk name belongs to this computer account and is separate from the passphrase that unlocks the app. New desks keep automatic AI off; change that in **Settings → Local desk**. Existing desks keep their prior AI setup behavior. Ask, **Write AI summary**, and **Test connection** can contact the configured provider. Keys are encrypted with Electron `safeStorage` and require an available OS secret store; a key alone does not configure a model endpoint, so set the base URL and model in Settings.

To build and run the local checks:

```sh
corepack pnpm build
corepack pnpm check
corepack pnpm test
```

`build` produces the main, preload and renderer bundles in `out/`. `check` runs both TypeScript checks, Biome and Vitest with the coverage gate; `test` runs Vitest separately, and `test:coverage` runs it with coverage only. CI runs `check` and builds the packaged app. The [coverage guide](docs/coverage.md) lists the measured baseline, the thresholds and every excluded path.

## Development and packaging

Playwright drives the packaged Electron app, not the dev server. The dist scripts run `pnpm build` internally and need `pnpm` on PATH; `corepack enable` provides it. Build the unpacked app before the e2e suite:

```sh
corepack pnpm dist:dir
corepack pnpm test:e2e
```

The Linux CI job runs the suite under X with an ephemeral keyring and an icon theme; see [CI](.github/workflows/ci.yml) for its desktop-service setup. The Windows smoke also runs the packaged suite. The [learning eval guide](evals/README.md) describes optional real-model evaluation; a stub or skipped eval does not prove learning.

Packaging uses electron-builder and never publishes from these scripts:

```sh
corepack pnpm dist:dir   # unpacked app
corepack pnpm dist       # installer targets for the current OS
corepack pnpm dist:win   # NSIS
corepack pnpm dist:mac   # dmg and zip
corepack pnpm dist:linux # AppImage and deb
```

`portable-launch` proves the no-install path on Windows and macOS: it builds, packages the unpacked app (`electron-builder --dir`), launches the executable straight from `dist/` with a throwaway `--user-data-dir`, checks the first screen renders and cleans up. It never runs an installer, uninstaller or elevation, so it matches the per-user, no-admin rule in [release rules](docs/agents/rules/release.md).

The [package workflow](.github/workflows/package.yml) builds platform artifacts. These alpha builds are unsigned and macOS builds are not notarized; OS warnings are expected. Signing and notarization are required before external users. See the [release plan](docs/alpha-transition-plan.md#8-release-and-versioning) for the current bypass notes.

### Environment

| Variable | Purpose |
|---|---|
| `NEXUUS_DATA_DIR` | Override the local data directory; otherwise the database is under Electron's `userData/data`. |
| `NEXUUS_UPDATE_FEED_URL` | Optional HTTPS generic update feed override for tests and local development. Normal builds resolve the public GitHub Releases; there is no automatic startup check. Updater specs that press Check must still pass this variable. |
| `NEXUUS_E2E_AUTO_CONFIRM=1` | Test seam that automatically approves action confirmations. Do not set it for normal use: it bypasses the native approval dialog. |
| `NEXUUS_REAL_INSTALL_CHECK=1` | Opt in to the Windows real-install check; CI uses it for the NSIS install and update proof. |
| `NEXUUS_EVAL_BASE_URL`, `NEXUUS_EVAL_API_KEY`, `NEXUUS_EVAL_MODEL`, `NEXUUS_EVAL_TEMPERATURE`, `NEXUUS_EVAL_OUT` | Real-model eval configuration and report path, not normal app settings. |
| `NEXUUS_EVAL=1`, `NEXUUS_EVAL_IDLE_MS`, `NEXUUS_EVAL_OVERALL_MS` | Explicit eval opt-in and ask deadline overrides. See the [eval guide](evals/README.md) before use. |

The updater stores its channel locally, defaults to alpha and checks only when asked. A check reads the public releases list from GitHub, then downloads only that release's metadata and artifacts; no token is shipped. Update feed traffic is separate from model traffic. Model questions and selected context are sent to the configured endpoint; local storage does not mean no network traffic. The model-call ledger keeps each call's endpoint origin, outcome, byte counts, and the request and response text, locally, capped at 256 KiB per field and bounded to up to 500 finished calls plus the call that just finished, with any call still running kept too. It never stores the API key, a header value or a URL credential, and Clear history in the Ledger removes finished calls while a call still running stays.

## How it works

```text
src/
  main/index.ts                 Electron lifecycle and service wiring
  main/ipc.ts, security.ts      sender and payload checks, IPC handlers
  main/database/                SQLite, Drizzle schema and migrations
  main/workbook/                CSV and XLSX reader, snapshots and delta
  main/brief/, work/            opening brief and combined work view
  main/ask/                     context, read-store/edit-skill/forget-skill tools, streaming ask and action handling
  main/model/                   model client, streaming and outbound call ledger
  main/memory/memory-gate.ts    reasoned memory reads and writes
  main/learning/                feedback ledger and bounded learning tools
  main/updater/                 explicit update operations
  renderer/src/studio-view.tsx  Studio: author plugins, review publications
  preload/index.ts              narrow named window.desk bridge
  renderer/src/                 React desk, ask, inbox and settings
  shared/                       IPC channels, contracts and shared types
```

The sandboxed renderer calls named preload methods, not `ipcRenderer` directly. Main validates the sender and Zod payloads and returns typed result envelopes. SQLite migrations run when the database opens. The ask service gathers local context, calls the model client and streams events back through IPC; the ledger records model calls before sending. Memory requests go through the gate with a reason; beliefs need stored evidence. These mechanisms are foundations, not a claim that every target capability is finished.

The app never sends mail, and it never opens a compose window or asks the operating system to open a mail client. Approving a proposed send or reply shows the subject and the body on the approval card, each with a Copy button, and the owner pastes them into Outlook. That approval is one click, because nothing leaves the machine and nothing in the inbox changes. For a reply, the recipient and the `Re:` subject are resolved from the thread's stored headers only: the app reads headers, never mail bodies. Filing a thread keeps its native confirmation with Cancel as the default, then marks it handled locally, the same as the Inbox's Mark handled button.

The [North Star](docs/alpha-transition-plan.md#7-the-north-star-path-alpha-proof-standard) defines the alpha proof, including approval, memory, learning, local control and rollback.

## Contribution and ticket workflow

Work is tracked in [GitHub issues](https://github.com/kanitmann01/nexuus-bot/issues). Follow the North Star order in [the dispatch list](docs/engagement/todos.md); do not create new tickets without the owner. Record engagement decisions in [decisions.md](docs/engagement/decisions.md).

Use a branch and separate worktree per ticket, keep the diff scoped, run the relevant checks, and open a PR for review. The maintainer approves merges. See [AGENTS.md](AGENTS.md) for project rules and dependency licensing requirements.

## License and current status

Proprietary. All rights reserved. No open-source license is granted.

This is an alpha transition, not a finished replacement for the earlier Python app. The current code and tests are the source of truth for shipped slices; the [engagement plan](docs/engagement/plan.md) and [dispatch list](docs/engagement/todos.md) also contain historical planning and may lag merged code.
