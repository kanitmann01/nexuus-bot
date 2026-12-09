# TypeScript docstrings

Document exported functions with a JSDoc `/** ... */` block. Start with a
one-line imperative summary ending in a period. Add a short contract paragraph
only when useful: side effects, ordering, units, failure conditions or other
facts the signature cannot communicate. Use `@param`, `@returns` and `@throws`
only when types and names do not already express the relevant contract.

Do not restate the signature or types, narrate implementation steps, name
callers, or pad trivial accessors with a tautology.

```ts
/**
 * Return a stable hash of a row's values.
 *
 * Values use canonical serialization so the hash is stable across machines.
 */
export function rowHash(row: Row): string { /* ... */ }
```

Tests (`*.test.ts` and `*.test.tsx`), generated files and migrations are exempt.
`corepack pnpm check:docstrings` compares undocumented exported functions in
`src/` with `docs/docstring-baseline.txt`; it fails on both new gaps and stale
baseline lines. Run `corepack pnpm check:docstrings --write` to regenerate the
baseline when deliberately updating it. Do not use the baseline to avoid
reviewing new functions.
