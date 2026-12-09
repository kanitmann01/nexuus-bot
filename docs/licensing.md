# Licensing

Engineering policy and working draft; not legal advice and not reviewed by counsel.
`LICENSE` contains unresolved `[COUNSEL: ...]` terms and is not a final EULA.

## Boundary

Nexuus Bot and its first-party source and documentation are proprietary, all
rights reserved. Third-party dependencies retain their own licences; see
`THIRD-PARTY-NOTICES.md`. `package.json` is private and UNLICENSED; this does
not change third-party rights.

For any future code adapted from MIT-licensed Hermes Agent, vendor its upstream
licence verbatim and add a source note to each adapted file naming the upstream
path and the vendored licence. No Hermes code is claimed by this policy.

## Dependency policy

The owner approved this policy for the existing dependency tree. The shipped
allowlist is MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, Python-2.0,
BlueOak-1.0.0 and 0BSD. WTFPL and CC0-1.0 may be selected only as a branch of
an OR expression. `AGENTS.md` retains the stricter requirement for **new**
direct dependencies: MIT, unless explicitly approved by the owner. Existing
approved Apache-2.0 direct dependencies are drizzle-orm (runtime), TypeScript
and @playwright/test (development).

GPL, LGPL, AGPL, SSPL, Commons Clause and unknown or missing licences always
fail, including in development dependencies and in any branch of an SPDX
expression. For AND, every term must pass; for OR, every branch must be
permitted under the allowlist and OR-only rules above. A mixed expression such
as `MPL-2.0 OR MIT` is rejected unless a matching exception is recorded; the
notice must include the selected branch's licence text. Unsupported or malformed
expressions fail closed.

Non-allowlisted licences require an owner-approved recorded exception with a
written rationale, exact dependency/version/licence and scope in
`licensing-exceptions.json`. Exceptions cannot waive the always-fail list.
Stale exceptions fail the gate. The owner approved lightningcss and its native
platform packages (MPL-2.0) solely as build tools for Tailwind 4 and Vite,
and caniuse-lite (CC-BY-4.0) solely as development browser data; neither may
be distributed. The existing truncate-utf8-bytes WTFPL build-tool dependency
is also recorded as an exception. These exceptions override the general
copyleft prohibition in AGENTS.md only for the recorded build-only packages.

Geist and Geist Mono, from [vercel/geist-font](https://github.com/vercel/geist-font),
are OFL-1.1 fonts. Today only their family names appear in CSS tokens with system
fallbacks; no font binaries or npm font package are present, and none is in the
packaged app. The owner pre-approves OFL-1.1 **only for these two fonts**, not
OFL generally. If they are installed or vendored later, record each exact
package version or font file version and SHA-256 in the asset pre-approval,
and ensure the upstream OFL text and per-file source note travel with the files.
A `packages` record has `name`, `version`, and `files` entries with `path`,
`sha256`, and `sourceNote`; a vendored `files` record also has `version` and
`licenseFile`. A source note must name the upstream URL, version, and file path.
The gate checks for the OFL text, but review must confirm its provenance and
that the text and notes actually travel with the distributed files. The asset
pre-approval does not become stale merely because no fonts are installed.
The gate matches vendored font files by Geist in their path or an explicitly
recorded path; it cannot identify a renamed, unrecorded font by its contents.

## Checks

`corepack pnpm check:licenses` checks the full installed dependency tree for
always-fail licences and unapproved licences, and the production dependency
tree against the allowlist. The check also builds the app and reads Vite's
pnpm module path comments to identify bundled JavaScript dependencies, including
React and Zod, which are currently development dependencies. It fails if no
module markers are found. `corepack pnpm check:licenses --write` regenerates
`THIRD-PARTY-NOTICES.md`; the default `--check` fails on stale notices and
exceptions. The notice covers pnpm's production dependencies and detected bundled
packages. Build output without module markers, non-JavaScript assets and
embedded dependencies require separate release review. It identifies packages
with no licence file in their published package; resolve these gaps before
distribution. An OR selection must carry its permitted text. The current
packaging configuration does not include the generated notices or the root
licence in the app; arrange distribution of the required notices and reviewed
terms before release.

After `corepack pnpm dist:dir`, run
`corepack pnpm check:packaged-licenses dist/linux-unpacked/resources/app.asar`
to check both app.asar and app.asar.unpacked for lightningcss and caniuse-lite
paths. This is a path guard, not a byte-level audit of bundled JavaScript or CSS.
