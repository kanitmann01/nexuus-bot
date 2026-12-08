# Nexuus Bot

A personal agent that lives on your machine: it reads the work you already have (workbook, calendar, mail), tells you what changed and what matters, acts on your approval, and gets better at understanding you.

Desktop app: Electron + React 19 renderer, a TypeScript main process as the backend, typed IPC between them, SQLite via better-sqlite3 + Drizzle, everything local.

The alpha transition spec (Python -> TypeScript) lives in this repo's GitHub issues.

## Development

```sh
pnpm install
pnpm dev      # Electron app with the Vite dev server
pnpm check    # tsc --noEmit (main/preload + renderer) + Biome + Vitest
pnpm test     # Vitest
pnpm build    # main, preload and renderer bundles in out/
```

Entry points: `src/main` (backend), `src/preload` (the narrow `window.desk` API), `src/renderer` (React 19 desk shell), with shared contract types in `src/shared`.

## Updates

Set `NEXUUS_UPDATE_FEED_URL` to an HTTPS generic electron-builder feed base URL before launching the app. With no configured feed, an explicit check returns an error. No check or download runs at startup. The updater channel is stored locally in `meta` and defaults to `alpha`; `stable` uses the `latest` feed channel. The preload exposes named check, download, install, state and channel methods; no update UI is included yet. Install requires an explicitly downloaded update. Actual unsigned installer behavior remains to be verified on each platform.

## Packaging

The desk shell is packaged with electron-builder (`electron-builder.yml`). Builds are unsigned alpha builds: no code signing and no notarization.

```sh
pnpm dist:dir   # unpacked app in dist/<platform>-unpacked, for a quick launch check
pnpm dist       # installers for the current OS
pnpm dist:win   # NSIS installer
pnpm dist:mac   # dmg + zip
pnpm dist:linux # AppImage + deb
```

`.github/workflows/package.yml` builds installers on Windows, macOS and Linux and uploads them as workflow artifacts.

Because the builds are unsigned, the OS will warn on first launch:

- **Windows**: SmartScreen shows "Windows protected your PC" - choose **More info** then **Run anyway**.
- **macOS**: Gatekeeper blocks the app - right-click the app and choose **Open**, or clear the quarantine flag: `xattr -dr com.apple.quarantine "/Applications/Nexuus Bot.app"`.
- **Linux**: make the AppImage executable (`chmod +x Nexuus-Bot-*.AppImage`) before running it; the `.deb` installs normally with `apt install ./Nexuus-Bot-*.deb`.
