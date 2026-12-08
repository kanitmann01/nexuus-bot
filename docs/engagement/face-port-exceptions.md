# #106 face port: what is not carried, and why

Owner-facing list, required by the ticket ("anything dropped is listed in an owner-approved
exception file"). Approve or reject each line; nothing here is silently omitted.

| Item | Where it exists in v0.1.2 | Decision | Reason |
|---|---|---|---|
| `sheet.tsx` + `sheet.css` (the personality review sheet) | `frontend/src/face/sheet.*` | not carried | dev-only review harness; the four presets ship as data and a picker is not in alpha scope (D28: picker stays dev-only) |
| `face-pass.test.ts` | `frontend/src/test/` | not carried | tests the source dashboard's pass wiring (`Dashboard`), which does not exist in the target yet; port with the desk surfaces ticket (#16) |
| `face-memory-waits.test.tsx` | `frontend/src/test/` | not carried | tests source memory flows (`MemoryGraph`, `feedback`) absent from the target; port with the memory surface |
| Phone-strip rules (no face on the phone bar) | `shell.css:110-112`, `Shell.tsx` | not carried | the target has no phone strip |
| Collapsed-rail rules | `shell.css:94-95` | not carried | the target rail is a fixed 232 px column with no collapse state; nothing to hide the wordmark for. If a collapse feature ever lands, these rules come with it. |
| Coforge and Momentuum themes | `frontend/src/index.css:53-...` | not carried | the target ships one dark theme; tokens come from Unkey (D29) |
| Geist / Geist Mono self-hosted fonts | source sheets and `tokens.test.ts` | not carried | the target uses a system font stack; adding font files is a separate licence and CSP ticket |
| `Button` / `useBusy` as wait sources | `components/{Button,useBusy}.ts` | replaced in C | the target has no shared busy primitive; C lights the face at the three places the target's waits live: `use-ipc-result`, `DeskView` (brief load) and `UpdatePanel` (check/download) |
| Blocked at rest ("a broken desk shows blocked at rest") | design-language.md, `Shell.tsx` background truth | **dropped from alpha.1 by owner decision (D34)**; followed up in #113 | the target has no desk health signal yet, and faking it from one failed IPC call would claim the whole desk is broken |
| Window icon on Linux/macOS dev | `BrowserWindow` | **done in slice A** | A5 sets it from `resources/icon.png` on linux/win32 with an `existsSync` guard; macOS uses the bundle icon. Windows/Linux runtime rendering is unverified (no machine). |
| `brain.ts` size and shape (802 lines, functions over 50 lines, mutable local state) | `frontend/src/face/brain.ts` | **kept verbatim; split deferred to #115** | The ticket requires a verbatim port and the 479,282-byte brain-trace golden is the drift guard; splitting during the port would void the "normalised-identical to source" check. Two lines over the repo's 800-line limit. Recorded here, not just in the PR body, so the owner approves it where exceptions live. |
| `store.releaseWait` ignores `info.quiet` | `frontend/src/face/store.ts` | **one-line fix (D46)** | The oracle's callers knew their quiet-ness at claim time, so reading `entry.quiet` was safe there. Nexuus-bot decides quiet-ness when a request *fails*, so a failed call flashed `done` for 1.6 s (12 slice-C RED tests). The fix is `if (info.quiet) entry.quiet = true` next to `failedSeen`, matching the function's own comment that the outcome is the entry's decision, not the last claim's. All parity tests stay green. |
| `AgentFace.tsx` suppression comment on the brain-lifecycle effect | source `AgentFace.tsx` | **replaced with a props ref (same behaviour)** | Biome's `useExhaustiveDependencies` rejects the source's eslint suppression and `biome-ignore` is forbidden. The ref is written every render and read only inside the `[clock]` effect after commit; proven equivalent by `agent-face-props-ref.review.test.tsx`. Caveat: the ref is written during render, so a discarded concurrent render could briefly hold uncommitted props; the effect only reads it right after commit, so there is no practical impact. |
| Accent repaint of the existing UI | target `App.tsx` hard-coded hex | deferred to #109 | #106 defines `--accent` but does not repaint the shell (D30); a warm-vs-Unkey palette choice belongs to the owner |

### Accepted: a rare done pulse from the first-run key check (D56)

`FirstRunGate`'s `secret:has` goes through `useIpcResult`, so a key check lasting over the 100 ms gate registers a face claim while the arrival screen (which has no rail) is mounted. When it resolves, the desk mounts and the just-released claim can show the `done` mood for 1.6 s. Normal checks take a few milliseconds, so this is rare in practice; the claim is provably released with no `done` flash on error, no `blocked`, and no leftover timers (`first-run-gate.face.review.test.tsx`, plain and StrictMode). Removing the claim would mean amending those tests, so it stays and is recorded here instead.

### Accepted: `brain.ts` stays at 802 lines (D60)

`src/renderer/src/face/brain.ts` is the verbatim v0.1.2 port and is 802 lines, above the repo's general file-length guidance. The split into seven modules was built and independently verified as behaviour-preserving (differential fuzz of 240,000 seeded operations against the pre-split brain, no divergence in state, DOM styles or clock calls; byte-identical golden trace) and was then **discarded by manager direction on 2026-12-08**: the alpha takes no further face work beyond what is merged. The file therefore stays as it is, and this row is the exception rather than a deferral. PR #124 (closed) holds the evidence if the question is ever reopened.
