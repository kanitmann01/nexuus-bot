# System map (recon, 2026-12-08; condensed by orchestrator)

## Components
- Electron app: TS main = backend (`src/main/index.ts`), isolated preload (`src/preload/index.ts`), React 19 renderer (`src/renderer/src/`), shared Zod contracts (`src/shared/`). No localhost server.
- Data source: `src/main/data-source.ts` stores chosen folder path in `meta.data_source_path`; native folder picker in `src/main/index.ts`. It is NOT a workbook reader.
- SQLite: better-sqlite3 + Drizzle (`src/main/database/{database,schema,migrations}.ts`). Tables: `meta`, `inbox_items`, `secrets`. Migrations 0000-0002 bundled via `import.meta.glob`; generate with `pnpm db:generate`.
- Renderer: arrival gate/key setup, App shell (Calendar/Memory/Settings placeholders), inbox view. Tailwind 4 in use (AGENTS.md note is stale).
- Model client: OpenAI-compatible one-shot chat (`src/main/model/model-client.ts`), not streamed, 30s timeout, no retries. Settings `llm_base`, `llm_model`, key via safeStorage secret `ai-provider-key`.
- Harness: `harness/` (corpus JSONL, goldens, TS runner, `src/shared/canonical-json.ts`); not a workbook fixture system.

## Data stores
- `nexuus.db` at `NEXUUS_DATA_DIR` or `<userData>/data`; WAL, FK on; migrations at startup; seeds 2 inbox rows if empty.
- No workbook file, parser, domain table or xlsx dependency exists (only better-sqlite3, drizzle-orm at runtime). No alpha/updater-channel setting exists.

## Auth / access
- Sandbox + context isolation; preload exposes named `window.desk` functions only. IPC handlers verify sender URL, Zod-validate, return `{ok,data}|{ok:false,error}` (`src/main/ipc.ts`, `security.ts`). No login system; single-user local.

## Integration points
Adding a typed IPC channel (worked example `inbox:list`):
1. schemas/types in `src/shared/ipc-contract.ts`; 2. constant in `ipc-channels.ts`; 3. method in `desk-api.ts`; 4. preload mapping `src/preload/index.ts`; 5. injected dep + handler in `src/main/ipc.ts` (`registerIpcHandlers`); 6. wire in `src/main/index.ts`; 7. renderer via `window.desk.*` (`env.d.ts`); 8. tests: `src/main/ipc.test.ts`, repo tests, renderer tests; DB changes need `pnpm db:generate` migration.
- #59: `electron-builder.yml` has targets (NSIS, dmg/zip, AppImage/deb), unsigned, NO `publish`/feed config; `electron-updater` not installed; no updater in main.
- E2E: Playwright `_electron` launches packaged exe from `dist` (`e2e/packaged-executable.ts`); needs `pnpm dist:dir` first; CI Windows only; workers=1.

## Build / test
`pnpm install`; `pnpm dev`; `pnpm build`; `pnpm check` (tsc node + web, biome, vitest); `pnpm test`; `pnpm harness:diff`; `pnpm dist:dir && pnpm test:e2e`; `pnpm db:generate`. CI: `.github/workflows/ci.yml` (check, harness:diff, build; Windows smoke), `package.yml` (installers, artifacts only).
- Recon could not run `pnpm` (command not found in its shell). Only branch: `main`.

## Risks
- #35 and #59 collide on the six central IPC files + `src/main/index.ts`.
- `ipc.ts` duplicates trust/validation envelope logic: keep it when extending.
- Sync better-sqlite3 + workbook parsing on main can block UI (no worker pattern exists).
- `electron-builder.yml` ships only `out/**` + better-sqlite3; bundled fixtures/native deps need packaging consideration.
- Updater behavior unsigned / non-Windows unverified; E2E is Windows-only in CI.

## Open questions
- #35: workbook format/schema/source; in-memory vs SQLite; row identity and "changed" equality; 24h window basis.
- #59: feed provider/two-version fixture; alpha-channel setting key/default/UX.
