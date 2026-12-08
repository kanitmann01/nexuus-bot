# #106 face port: what is not carried, and why

Owner-facing list, required by the ticket ("anything dropped is listed in an owner-approved
exception file"). Approve or reject each line; nothing here is silently omitted.

| Item | Where it exists in v0.1.2 | Decision | Reason |
|---|---|---|---|
| `sheet.tsx` + `sheet.css` (the personality review sheet) | `frontend/src/face/sheet.*` | not carried | dev-only review harness; the four presets ship as data and a picker is not in alpha scope (D28: picker stays dev-only) |
| `face-pass.test.ts` | `frontend/src/test/` | not carried | tests the source dashboard's pass wiring (`Dashboard`), which does not exist in the target yet; port with the desk surfaces ticket (#16) |
| `face-memory-waits.test.tsx` | `frontend/src/test/` | not carried | tests source memory flows (`MemoryGraph`, `feedback`) absent from the target; port with the memory surface |
| Phone-strip rules (no face on the phone bar) | `shell.css:110-112`, `Shell.tsx` | not carried | the target has no phone strip |
| Collapsed-rail rules | `shell.css:94-95` | carried in C | same class behaviour, rewritten for the target rail |
| Coforge and Momentuum themes | `frontend/src/index.css:53-...` | not carried | the target ships one dark theme; tokens come from Unkey (D29) |
| Geist / Geist Mono self-hosted fonts | source sheets and `tokens.test.ts` | not carried | the target uses a system font stack; adding font files is a separate licence and CSP ticket |
| `Button` / `useBusy` as wait sources | `components/{Button,useBusy}.ts` | deferred to C | the target has no shared busy primitive yet; C lights the face from `use-ipc-result` instead |
| Blocked at rest ("a broken desk shows blocked at rest") | design-language.md, `Shell.tsx` background truth | **owner decision needed** | the target has no desk health signal yet; recommended: defer to the desk-health ticket rather than fake it from one failed IPC call |
| Window icon on Linux/macOS dev | `BrowserWindow` | **kept in scope** | A5 sets it from `resources/icon.png` on linux/win32; macOS uses the bundle icon |
| Accent repaint of the existing UI | target `App.tsx` hard-coded hex | deferred, follow-up ticket | #106 defines `--accent` but does not repaint the shell (D30); a warm-vs-Unkey palette choice belongs to the owner |
