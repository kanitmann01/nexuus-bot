// @vitest-environment node
// The licence gate must fail a shipped package that carries no licence text, and no record in
// licensing-exceptions.json may waive that. This drives the REAL scripts/check-licenses.mjs in a
// temp project: `npm_execpath` points at a stub package manager that answers `licenses list` with
// a crafted inventory and treats `build` as a no-op (the fixture's `out/` is pre-made).
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const script = resolve('scripts/check-licenses.mjs')
const MIT = 'Permission is hereby granted, free of charge, to any person obtaining a copy'
const NO_TEXT = { name: 'no-text-pkg', version: '1.0.0' }
let root: string
afterEach(() => rmSync(root, { recursive: true, force: true }))

const write = (path: string, text: string) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

/** Builds a minimal project; `no-text-pkg` is shipped, declares MIT and has no LICENSE file. */
const project = (options: { withoutPackage?: boolean; exceptions?: unknown[] } = {}) => {
  root = mkdtempSync(join(tmpdir(), 'licence-gate-'))
  const packages = [{ name: 'ok-pkg', version: '1.0.0', text: true }]
  if (!options.withoutPackage) packages.push({ ...NO_TEXT, text: false })
  const inventory = packages.map(({ name, version, text }) => {
    const dir = join(root, 'node_modules/.pnpm', `${name}@${version}/node_modules`, name)
    write(join(dir, 'package.json'), JSON.stringify({ name, version }))
    if (text) write(join(dir, 'LICENSE'), `MIT License\n\n${MIT}\n`)
    return { name, license: 'MIT', paths: [dir], homepage: '' }
  })
  // The bundled-package marker the script looks for in the build output.
  write(
    join(root, 'out/main.js'),
    '// node_modules/.pnpm/ok-pkg@1.0.0/node_modules/ok-pkg/index.js\n',
  )
  write(join(root, 'LICENSE'), 'Project licence\n')
  mkdirSync(join(root, 'vendor'))
  write(join(root, 'licensing-exceptions.json'), JSON.stringify(options.exceptions ?? []))
  write(
    join(root, 'pnpm-stub.mjs'),
    `const args = process.argv.slice(2).join(' ')
if (args === 'build') process.exit(0)
if (/^licenses list( --prod)? --json$/.test(args)) {
  console.log(${JSON.stringify(JSON.stringify({ MIT: inventory }))})
  process.exit(0)
}
console.error('unexpected pnpm call: ' + args)
process.exit(2)
`,
  )
  spawnSync('git', ['init', '-q'], { cwd: root })
}

const run = (...args: string[]) =>
  spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, npm_execpath: join(root, 'pnpm-stub.mjs') },
  })

describe('licence gate', () => {
  it('passes the fixture without the unlicensed package, so the failure below is the licence text', () => {
    project({ withoutPackage: true })
    const write = run('--write')
    expect(write.stderr).toBe('')
    expect(write.status).toBe(0)
    const check = run()
    expect(check.stderr).toBe('')
    expect(check.status).toBe(0)
  })

  it.each(['--check', '--write'])('fails a shipped package with no licence text (%s)', (mode) => {
    project()
    const result = run(mode)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`${NO_TEXT.name}@${NO_TEXT.version}: licence text is missing`)
  })

  it('cannot be waived by a missing-licence-text record or an ordinary package exception', () => {
    project({
      exceptions: [
        {
          kind: 'missing-licence-text',
          ...NO_TEXT,
          license: 'MIT',
          scope: 'shipped',
          rationale: 'no text upstream',
          decision: 'ship anyway',
          approvedBy: 'someone',
        },
      ],
    })
    const result = run('--write')
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('Wrote notices')

    rmSync(root, { recursive: true, force: true })
    project({
      exceptions: [
        {
          ...NO_TEXT,
          license: 'MIT',
          scope: 'development-only',
          approvedBy: 'someone',
          rationale: 'no text upstream',
        },
      ],
    })
    const ordinaryResult = run('--write')
    // Fails (as a stale record, since MIT is allowed) rather than excusing the missing text.
    expect(ordinaryResult.status).toBe(1)
    expect(ordinaryResult.stdout).not.toContain('Wrote notices')
  })

  it('fails a vendored package whose LICENSE is missing or differs from the project licence', () => {
    project({ withoutPackage: true })
    write(join(root, 'vendor/own/package.json'), '{"name":"own"}')
    const missing = run('--write')
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain('vendor/own: licence file is missing')
    write(join(root, 'vendor/own/LICENSE'), 'something else\n')
    expect(run('--write').stderr).toContain('vendor/own: licence text does not match root LICENSE')
    write(join(root, 'vendor/own/LICENSE'), 'Project licence\n')
    expect(run('--write').status).toBe(0)
  })
})
