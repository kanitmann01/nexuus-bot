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
| `src/renderer/src/main.tsx` | Renderer entry point; mounts the React root. |
| `src/**/*.test.{ts,tsx}` | Test files, not product code (explicit, not a provider default). |
| `src/renderer/src/test-setup.ts` | Test harness, not product code. |
| `src/**/*.d.ts` | Type declarations only. |
| `src/main/workbook/__fixtures__/**` | Test fixture (xlsx builder) imported by tests. |
| `src/main/updater/fixtures/**` | Child-process updater runner, spawned by the updater tests; it reports 0% in this process by construction. It is `.cjs` and outside the include pattern today; the exclude stays explicit so a future `.ts` fixture cannot slip in. |

`src/preload/index.ts` is **not** excluded: `src/preload/index.test.ts`
imports it with a mocked electron, so it is measurable product source. Its
coverage is low (17.33% lines) because the test exercises only a few of the
bridge's methods; that is a real gap, and it is counted rather than hidden.

Playwright specs (`e2e/**/*.spec.ts`), `scripts/**` and generated bundles are
outside `src/**`, so they are not in the report. The Vitest tests under `e2e/`
and `evals/` are part of the run and count towards source coverage.

## Baseline and thresholds

Measured with `pnpm test:coverage` on 2026-12-10: 103 included source files,
6,510 lines, 1,304 functions, 5,175 branches.

| Scope | Lines | Functions | Branches | Statements |
|---|---|---|---|---|
| Repo aggregate | 91.27% (5942/6510) | 87.42% (1140/1304) | 80.21% (4151/5175) | 89.12% (6513/7308) |
| `src/main/**` | 92.09% (4214/4576) | 90.61% (772/852) | 78.69% (2925/3717) | 89.83% (4629/5153) |
| `src/preload/**` | 17.33% (13/75) | 11.29% (7/62) | 33.33% (2/6) | 17.72% (14/79) |
| `src/renderer/**` | 91.00% (1426/1567) | 92.05% (336/365) | 83.71% (1146/1369) | 88.54% (1568/1771) |
| `src/shared/**` | 98.97% (289/292) | 100.00% (25/25) | 93.98% (78/83) | 99.02% (302/305) |

The thresholds are those numbers rounded down to the integer: aggregate
`lines 91, functions 87, branches 80, statements 89`; `src/main/**`
`92/90/78/89`; `src/preload/**` `17/11/33/17`; `src/renderer/**`
`91/92/83/88`; `src/shared/**` `98/100/93/99`
(lines/functions/branches/statements).

This is a ratchet, not an aspirational percentage (decision D59): coverage may
not drop below the previous value. The vendored 80% guideline in
`docs/agents/rules/testing.md` is a floor, not a reason to write tests for a
number; a PR raises the thresholds only when its own changes raise coverage.

`perFile` is deliberately not enabled: `src/main/database/paths.ts` is an
Electron-bound resolver that no test currently imports, so it sits at 0%; a
per-file gate for `src/main/**` would have to be 0%, which is an amnesty in
disguise. The per-area aggregates are finer than one repo-wide number without
that loophole.

## Raising the gate

1. Run `pnpm test:coverage`.
2. If the new numbers are higher, round down and raise the matching values in
   `vitest.config.mts` in the same PR, and update the table above.
3. Never lower a threshold to make a PR pass, and never delete or weaken a test
   to change the number.
