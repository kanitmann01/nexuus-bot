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
