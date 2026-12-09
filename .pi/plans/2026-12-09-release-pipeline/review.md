# Code Review — release pipeline (1df5062 + a19908a)

**Reviewed:** `.github/workflows/release.yml` (new, tag-triggered), `docs/release-notes/0.2.0-alpha.1.md` (new), `package.json` 0.0.0 → 0.2.0-alpha.1, one added step in `.github/workflows/ci.yml`.
**Verdict:** APPROVED (with findings; one defect fixed in `a19908a`)

## Summary
A merge to `main` cannot publish: the workflow fires only on `v*` tag pushes and manual dispatch, and the only repository-writing step is guarded to `push`. Version derivation, globs and shell quoting are sound and I proved the artifact globs are non-empty on all three platforms. The real gaps are around the SBOM (it inventories the repository, not the shipped app), a floating action pinned to `v0` inside a job holding `contents: write`, and release notes that gave a macOS bypass that does not work.

## Verification performed

| Claim | How verified | Result |
|---|---|---|
| Merge → no publish | read triggers of all three workflows; `grep` for `git tag`/`gh release`/`npm version` across `.github`+`scripts` | only `release.yml` touches releases; `ci.yml`/`package.yml` are `contents: read`, artifacts only |
| Tag ⇒ version ⇒ filenames agree | read `Validate version` (before `pnpm install`) and the duplicate check in `Publish prerelease`; compared against `docs/release-notes/$version.md` | tag must equal `v$(package.json).version`; notes file must exist; both fail the job otherwise |
| Globs match real files | `electron-builder.yml` targets (`nsis`, `dmg`+`zip`, `AppImage`+`deb`) and a local macOS build: `dist/Nexuus Bot-0.2.0-alpha.1-arm64-mac.zip` (version verbatim, space in name) | no zero-match risk; `zip` IS configured, so `dist/*.zip` matches |
| App reports the alpha version | extracted `package.json` from `dist/mac-arm64/Nexuus Bot.app/Contents/Resources/app.asar`; `src/main/index.ts:40` uses `app.getVersion()` | `0.2.0-alpha.1` |
| Version bump broke nothing | `corepack pnpm check` | 109 files / 1688 tests passed, 1 skipped; tsc + biome clean (1 pre-existing warning) |
| Version-sensitive units | `vitest run src/main/database/settings-repository.test.ts src/main/updater src/renderer/src/update-panel` | 17 files / 174 tests passed; alpha is already the default channel and the alpha-version tests were already written |
| Licence standard | `pnpm check:licenses` | "Licence policy and notices match 437 installed dependency entries" |
| Windows CI step fails loudly on a missing asar | ran `node scripts/check-packaged-licenses.mjs dist/win-unpacked/resources/app.asar` (absent path) | exit 1 with `Usage:` throw; runs after `pnpm dist:dir`, which is what creates the asar |

## Findings

### [P1] The SBOM inventories the repository, not the shipped application
**File:** `.github/workflows/release.yml:107-114`
**Issue:** `anchore/sbom-action` runs with `path: .` in the `publish` job. That job never runs `pnpm install` and never unpacks the downloaded installers, so syft scans the checkout: source files and `pnpm-lock.yaml`. It does not see `out/**`, the bundled `better-sqlite3`/`csv-parse` trees, or anything actually inside `app.asar`. The file is then attached to the release as `sbom.spdx.json`, so anyone triaging "what ships in 0.2.0-alpha.1" gets an inventory of the repo and believes it describes the binaries. Plan §8 promises a SBOM per release; this one does not answer the question a SBOM is attached to answer.
**Suggested Fix:** point the scan at the shipped tree (extract `app.asar` from the Linux artifact, or install prod dependencies in the publish job and scan `out` + the production node_modules), and if that is deferred, name the file for what it is (`sbom-repository.spdx.json`) and state the limitation in the release notes.

### [P1] Floating `v0` for an action inside the job that can create a release
**File:** `.github/workflows/release.yml:108` (job permissions at :79-80)
**Issue:** `anchore/sbom-action@v0` is a movable major tag, and it runs in the `publish` job, which has `contents: write` and `GH_TOKEN: ${{ github.token }}` in a later step. A retagged or compromised `v0` executes arbitrary code in a job that can create/move releases on a tag-triggered workflow. Every other action here is `@v4`, which is the same class of risk, but this is the one that is neither first-party nor pinned and it holds the write token for the whole job.
**Suggested Fix:** pin to a commit SHA, and move the SBOM step into a job without `contents: write` (or give the publish step its own job).

### [P2] `cancel-in-progress: true` on a publishing workflow
**File:** `.github/workflows/release.yml:13-15`
**Issue:** The concurrency group is `workflow + ref` with `cancel-in-progress: true`. Re-running the workflow (or pushing/force-pushing the same tag) cancels an in-flight publish. There is no point in the publish step where a cancel is safe: killed between `gh release create` and the asset uploads, you get a live release with partial assets and, because `gh release create` is not idempotent, the automatic retry dies with "release already exists".
**Suggested Fix:** `cancel-in-progress: false` for this workflow, and make the publish step tolerant of an existing release (`gh release view "$tag" && gh release upload ...` path).

### [P2] The release path runs no tests and no licence gate
**File:** `.github/workflows/release.yml:47-72`
**Issue:** The `package` job goes checkout → install → `pnpm run dist:*` → upload. Neither `pnpm check`, `pnpm check:licenses` nor `check-packaged-licenses` runs, so a tag pushed for a commit that never went through CI publishes an unverified build. The tag↔version and notes-file checks catch bookkeeping mistakes, not broken code or a newly added non-MIT dependency in the asar.
**Suggested Fix:** add `pnpm check:licenses` and the packaged-licence check per platform (the asar exists right after packaging in the same job), or gate on the CI run for that commit.

### [P2] Checksums cover the installers only
**File:** `.github/workflows/release.yml:103-106`
**Issue:** `SHA256SUMS-<platform>.txt` is produced from `downloaded/nexuus-bot-<platform>/` before `LICENSE`/`THIRD-PARTY-NOTICES.md` are copied and before the SBOM is generated, so the combined `SHA256SUMS` lists five installers and nothing else. Four of the nine attached files are unverifiable by the checksum file the release advertises.
**Suggested Fix:** build all assets first, then `(cd release-assets && sha256sum -- * > SHA256SUMS)` once (keeping the per-platform files if wanted).

### [P2] No updater metadata ships, so the "alpha channel" promise in §8 cannot be met from this release
**File:** `.github/workflows/release.yml:36-44`, `electron-builder.yml` (no `publish`/`channel`)
**Issue:** Only `*.exe`, `*.dmg`, `*.zip`, `*.AppImage`, `*.deb` are collected; any `latest*.yml`/`alpha.yml` the packager emits is dropped. `src/main/updater/updater.ts:172-173` sets channel `alpha` and fetches `alpha.yml`, so even on Windows and Linux — where in-app install *is* enabled (`src/shared/update-platform.ts`) — this release cannot feed the updater without hand-building the metadata.
**Suggested Fix:** either attach the packager's yml metadata for the alpha channel or say plainly that the alpha release is install-only and that updates are not yet served.

### [P3] Notes wording: "not notarised" on Windows and Linux
Notarisation is a macOS concept; harmless, but it reads as boilerplate in two of three sections. Lowercased priority because it misleads nobody about what to do.

### [P3] macOS packaging is never licence-checked
`ci.yml` checks `linux-unpacked` and (now) `win-unpacked`; a macOS-only packaging path that inlined a build-only package would pass. Pre-existing, not introduced here.

## Fixed in a19908a (minimal, notes only)
`docs/release-notes/0.2.0-alpha.1.md` had two provable defects:
1. The **Windows** and **Linux** sections both ended with "macOS in-app install is disabled until signing lands." `src/shared/update-platform.ts` disables in-app install on `darwin` only, so that sentence is wrong in two sections and told those readers nothing about their own platform. Removed.
2. The **macOS** section offered right-click → Open as an alternative to `xattr -dr com.apple.quarantine`. `spctl -a -vvv -t exec "dist/mac-arm64/Nexuus Bot.app"` exits 1 with "code has no resources but signature indicates they must be present" — Gatekeeper rejects the unnotarised bundle, so a quarantined copy is reported as damaged and right-click Open offers no "Open anyway". The same bundle launched fine when not quarantined (it stayed up for the 5s test window), so clearing quarantine is the working path. It is now the instruction, and right-click Open is no longer presented as equivalent.

## What's Good
- Version integrity is properly centralised: `package.json` is the single source, checked before packaging *and* re-checked in the publish step, with the notes file required to exist.
- `inputs.version` is routed through `env:` instead of being interpolated into `run:` — that is the one place user input could have injected shell, and it was done right. The only other `${{ }}` in a `run:` is `matrix.script`, whose values are static literals in the same file.
- The prepare step handles filenames with spaces correctly (arrays, quoted expansions, `nullglob`), which matters because the real macOS artifact is `Nexuus Bot-0.2.0-alpha.1-arm64-mac.zip`.
- `--prerelease` plus the `isPrerelease == true` assertion after creation is the right guard for keeping `releases/latest` where it is.
- Attaching `LICENSE` and a generated `THIRD-PARTY-NOTICES.md` (in sync with 437 dependency entries) alongside the installers is above the bar for an internal alpha.
