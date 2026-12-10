# Coverage gate

`pnpm check` (and therefore CI's `check` job) runs `pnpm test:coverage`, which is
`vitest run --coverage` with `@vitest/coverage-v8`. The gate fails the build when
coverage drops below the thresholds in `vitest.config.mts`.

`test:coverage` also raises the per-test timeout to 30 s. The byte-ceiling
workbook tests parse a ceiling-sized CSV, and v8 coverage processing makes that
several times slower on CI, past the 5 s default. This is a timeout only: no
assertion changes, and plain `pnpm test` keeps the 5 s default.

## What is measured

Coverage is of product source, not of "files a test happened to import":
`coverage.include` is `src/**/*.{ts,tsx}`, so every source file is in the report,
and an untested module shows as 0% instead of vanishing.

Excluded, each for a reason:

| Pattern | Why |
|---|---|
| `src/main/index.ts` | Electron main entry point; only runs inside the app. |
| `src/preload/index.ts` | Preload bridge; needs `contextBridge`/`ipcRenderer`. |
| `src/renderer/src/main.tsx` | Renderer entry point; mounts the React root. |
| `src/renderer/src/test-setup.ts` | Test harness, not product code. |
| `src/**/*.d.ts` | Type declarations only. |
| `src/main/workbook/__fixtures__/**` | Test fixture (xlsx builder). |
| `src/main/updater/fixtures/**` | Child-process updater runner, spawned by the updater tests; it reports 0% in this process by construction. |

Playwright specs (`e2e/**/*.spec.ts`), `scripts/**` and generated bundles are
outside `src/**`, so they are not in the report. The Vitest tests under `e2e/`
and `evals/` are part of the run and count towards source coverage.

## Baseline and thresholds

Measured with `pnpm test:coverage` on 2026-12-10: 102 included source files,
6,435 lines, 1,242 functions, 5,169 branches.

| Scope | Lines | Functions | Branches | Statements |
|---|---|---|---|---|
| Repo aggregate | 92.13% (5929/6435) | 91.22% (1133/1242) | 80.26% (4149/5169) | 89.90% (6499/7229) |
| `src/main/**` | 92.09% (4214/4576) | 90.61% (772/852) | 78.69% (2925/3717) | 89.83% (4629/5153) |
| `src/renderer/**` | 91.00% (1426/1567) | 92.05% (336/365) | 83.71% (1146/1369) | 88.54% (1568/1771) |
| `src/shared/**` | 98.97% (289/292) | 100.00% (25/25) | 93.98% (78/83) | 99.02% (302/305) |

The thresholds are those numbers rounded down to the integer: aggregate
`lines 92, functions 91, branches 80, statements 89`; `src/main/**`
`92/90/78/89`; `src/renderer/**` `91/92/83/88`; `src/shared/**`
`98/100/93/99` (lines/functions/branches/statements).

This is a ratchet, not an aspirational percentage (decision D59): coverage may
not drop below the previous value. The vendored 80% guideline in
`docs/agents/rules/testing.md` is a floor, not a reason to write tests for a
number; a PR raises the thresholds only when its own changes raise coverage.

`perFile` is deliberately not enabled: `src/main/database/paths.ts` is an
Electron-only resolver that no unit test can import, so a per-file gate for
`src/main/**` would have to be 0%, which is an amnesty in disguise. The
per-area aggregates are finer than one repo-wide number without that loophole.

## Raising the gate

1. Run `pnpm test:coverage`.
2. If the new numbers are higher, round down and raise the matching values in
   `vitest.config.mts` in the same PR, and update the table above.
3. Never lower a threshold to make a PR pass, and never delete or weaken a test
   to change the number.
