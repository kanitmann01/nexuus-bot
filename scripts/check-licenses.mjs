import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'

const mode = process.argv[2] ?? '--check'
if (!['--check', '--write'].includes(mode) || process.argv.length > 3) {
  throw new Error('Usage: check-licenses.mjs [--check|--write]')
}
const allowed = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'Python-2.0',
  'BlueOak-1.0.0',
  '0BSD',
])
const orOnly = new Set(['WTFPL', 'CC0-1.0'])
const exceptions = JSON.parse(readFileSync('licensing-exceptions.json', 'utf8'))
const assetExceptions = exceptions.filter((entry) => entry.kind === 'asset-preapproval')
const packageExceptions = exceptions.filter((entry) => !entry.kind)
const usedExceptions = new Set()
const failures = []

function runPnpm(args, options) {
  const execPath = process.env.npm_execpath
  const shell = !execPath && process.platform === 'win32'
  return execFileSync(
    execPath ? process.execPath : shell ? 'corepack.cmd' : 'corepack',
    execPath ? [execPath, ...args] : ['pnpm', ...args],
    { ...options, shell },
  )
}

function inventory(production) {
  const args = ['licenses', 'list', ...(production ? ['--prod'] : []), '--json']
  const groups = JSON.parse(runPnpm(args, { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }))
  return Object.values(groups)
    .flat()
    .flatMap((item) =>
      item.paths.map((path) => {
        const manifest = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
        if (!item.name || !manifest.version || manifest.name !== item.name || !item.license)
          throw new Error(`Invalid licence metadata: ${path}`)
        return {
          name: item.name,
          version: manifest.version,
          license: item.license,
          path,
          homepage: item.homepage ?? '',
        }
      }),
    )
}
function key(item) {
  return `${item.name}@${item.version}`
}
function expression(text) {
  const tokens = text.match(/\(|\)|[A-Za-z0-9.+-]+/g) ?? []
  if (!tokens.length || tokens.join('') !== text.replace(/\s+/g, ''))
    throw new Error('malformed SPDX expression')
  let i = 0
  function primary() {
    const token = tokens[i++]
    if (token === '(') {
      const result = or()
      if (tokens[i++] !== ')') throw new Error('unclosed parenthesis')
      return result
    }
    if (!token || ['AND', 'OR', ')', 'WITH'].includes(token))
      throw new Error('expected SPDX identifier')
    return { id: token }
  }
  function and() {
    let node = primary()
    while (tokens[i] === 'AND') {
      i++
      node = { op: 'AND', left: node, right: primary() }
    }
    return node
  }
  function or() {
    let node = and()
    while (tokens[i] === 'OR') {
      i++
      node = { op: 'OR', left: node, right: and() }
    }
    return node
  }
  const result = or()
  if (i !== tokens.length) throw new Error('unsupported SPDX syntax')
  return result
}
function identifiers(node) {
  return node.id ? [node.id] : [...identifiers(node.left), ...identifiers(node.right)]
}
function select(node, withinOr = false) {
  if (node.id) return allowed.has(node.id) || (withinOr && orOnly.has(node.id)) ? [node.id] : null
  const left = select(node.left, withinOr || node.op === 'OR')
  const right = select(node.right, withinOr || node.op === 'OR')
  if (node.op === 'OR') return left ?? right
  return left && right ? [...left, ...right] : null
}
function exceptionFor(item) {
  return packageExceptions.find(
    (entry) =>
      (entry.name === item.name || entry.platformPackages?.includes(item.name)) &&
      entry.version === item.version &&
      entry.license === item.license,
  )
}
function licenseFiles(path) {
  return readdirSync(path)
    .filter((name) => /^(?:licen[cs]e|copying)(?:[._-].*)?$/i.test(name))
    .sort()
    .map((name) => ({ name, text: readFileSync(join(path, name), 'utf8').trim() }))
}
function containsLicense(text, id) {
  const lower = text.toLowerCase()
  if (id === 'MIT') return lower.includes('permission is hereby granted, free of charge')
  if (id === 'ISC') return lower.includes('permission to use, copy, modify, and/or distribute')
  if (id === 'Apache-2.0') return lower.includes('apache license') && lower.includes('version 2.0')
  if (id === 'BSD-2-Clause' || id === 'BSD-3-Clause')
    return lower.includes('redistribution and use in source and binary forms')
  if (id === 'CC0-1.0') return lower.includes('cc0 1.0 universal')
  if (id === 'WTFPL') return lower.includes('do what the fuck you want to public license')
  return lower.includes(id.toLowerCase())
}

function safePath(base, path) {
  if (typeof path !== 'string' || !path || isAbsolute(path)) throw new Error('Invalid asset path')
  const absolute = resolve(base, path)
  const local = relative(resolve(base), absolute)
  if (
    !local ||
    local === '..' ||
    local.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
  ) {
    throw new Error(`Asset path escapes its root: ${path}`)
  }
  return absolute
}
function verifyFont(font, base, asset, version) {
  if (!version || !/^[a-f0-9]{64}$/.test(font.sha256 ?? ''))
    throw new Error('Font version and SHA-256 are required')
  const data = readFileSync(safePath(base, font.path))
  if (createHash('sha256').update(data).digest('hex') !== font.sha256)
    throw new Error(`Font hash mismatch: ${font.path}`)
  const note = readFileSync(safePath('.', font.sourceNote), 'utf8')
  if (!note.includes(asset.upstream) || !note.includes(version) || !note.includes(font.path)) {
    throw new Error(`Source note must identify upstream, version and file: ${font.sourceNote}`)
  }
}
function verifyOfl(text) {
  const required = [
    /SIL OPEN FONT LICENSE/i,
    /version\s+1\.1/i,
    /PREAMBLE/i,
    /DEFINITIONS/i,
    /PERMISSION\s*&\s*CONDITIONS/i,
    /TERMINATION/i,
    /DISCLAIMER/i,
  ]
  if (required.some((pattern) => !pattern.test(text))) {
    throw new Error('Upstream OFL-1.1 licence text is missing or incomplete')
  }
}
function packageFontPaths(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(prefix, entry.name)
    if (entry.isSymbolicLink()) throw new Error(`Symlink in font package: ${path}`)
    if (entry.isDirectory()) return packageFontPaths(join(dir, entry.name), path)
    return /\.(?:woff2?|ttf|otf)$/i.test(entry.name) ? [path.split('\\').join('/')] : []
  })
}
function isGeistPackage(name) {
  return /(?:^|\/)geist(?:-|$)/i.test(name)
}
function verifyAssetPackage(item, asset, record) {
  if (!isGeistPackage(item.name)) throw new Error('Asset approval is restricted to Geist packages')
  if (!Array.isArray(record.files) || !record.files.length)
    throw new Error('Font package needs exact file records')
  const paths = packageFontPaths(item.path).sort()
  const recorded = record.files.map((font) => font.path).sort()
  if (JSON.stringify(paths) !== JSON.stringify(recorded))
    throw new Error('Font package file list differs from its approval')
  for (const font of record.files) verifyFont(font, item.path, asset, record.version)
  if (
    !licenseFiles(item.path).some((file) => {
      try {
        verifyOfl(file.text)
        return true
      } catch {
        return false
      }
    })
  )
    throw new Error('Font package lacks upstream OFL-1.1 licence text')
}

const all = inventory(false)
const prod = inventory(true)
// The renderer and main bundles also contain packages declared as dev dependencies.
// Vite emits pnpm module path comments in the current unminified build.
runPnpm(['build'], { stdio: 'inherit' })
function javascriptFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? javascriptFiles(path) : path.endsWith('.js') ? [path] : []
  })
}
const bundledKeys = new Set()
for (const file of javascriptFiles('out')) {
  const text = readFileSync(file, 'utf8')
  for (const match of text.matchAll(
    /^\/\/ node_modules\/\.pnpm\/([^/]+)\/node_modules\/((?:@[^/]+\/)?[^/]+)\//gm,
  )) {
    const manifest = JSON.parse(
      readFileSync(
        join('node_modules/.pnpm', match[1], 'node_modules', match[2], 'package.json'),
        'utf8',
      ),
    )
    bundledKeys.add(key(manifest))
  }
}
if (!bundledKeys.size)
  throw new Error('No pnpm module markers found in build output; review bundled licence detection')
const byKey = new Map(all.map((item) => [key(item), item]))
for (const name of bundledKeys)
  if (!byKey.has(name)) throw new Error(`Bundled package missing from licence inventory: ${name}`)
const shipped = [...prod, ...[...bundledKeys].map((name) => byKey.get(name))]
const production = new Set(shipped.map(key))
for (const entry of packageExceptions) {
  if (
    !entry.name ||
    !entry.version ||
    !entry.license ||
    entry.scope !== 'development-only' ||
    !entry.approvedBy ||
    !entry.rationale
  )
    throw new Error('Invalid licensing exception')
}
for (const entry of assetExceptions) {
  if (
    !entry.name ||
    !entry.upstream ||
    entry.license !== 'OFL-1.1' ||
    !entry.approvedBy ||
    !entry.rationale ||
    !Array.isArray(entry.packages) ||
    !Array.isArray(entry.files)
  ) {
    throw new Error('Invalid asset pre-approval')
  }
}
if (exceptions.length !== packageExceptions.length + assetExceptions.length)
  throw new Error('Unknown exception kind')
const trackedPaths = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
  { encoding: 'utf8' },
)
  .split('\0')
  .filter(Boolean)
for (const asset of assetExceptions) {
  const candidates = new Set([
    ...trackedPaths.filter((path) => /geist/i.test(path) && /\.(?:woff2?|ttf|otf)$/i.test(path)),
    ...asset.files.map((font) => font.path),
  ])
  for (const path of candidates) {
    try {
      const font = asset.files.find((item) => item.path === path)
      if (!font) throw new Error('Vendored font has no exact asset approval')
      if (!/geist/i.test(path) || !/\.(?:woff2?|ttf|otf)$/i.test(path)) {
        throw new Error('Asset approval is restricted to Geist font files')
      }
      verifyFont(font, '.', asset, font.version)
      verifyOfl(readFileSync(safePath('.', font.licenseFile), 'utf8'))
    } catch (error) {
      failures.push(`${path}: ${error.message}`)
    }
  }
}
for (const item of all) {
  try {
    const geistAsset = assetExceptions.find(
      (entry) =>
        isGeistPackage(item.name) || entry.packages.some((record) => record.name === item.name),
    )
    if (geistAsset) {
      const record = geistAsset.packages.find(
        (entry) => entry.name === item.name && entry.version === item.version,
      )
      if (!record || item.license !== geistAsset.license)
        throw new Error('Geist package version and licence require an exact asset approval')
      verifyAssetPackage(item, geistAsset, record)
    }
    const tree = expression(item.license)
    const ids = identifiers(tree)
    if (
      ids.some((id) =>
        /^(?:GPL|LGPL|AGPL|SSPL)(?:-|$)|commons.?clause|^(?:unknown|unlicensed|none|noassertion)$/i.test(
          id,
        ),
      )
    )
      throw new Error('always-fail licence')
    const exception = exceptionFor(item)
    const selected = select(tree)
    const unknown = ids.filter((id) => !allowed.has(id) && !orOnly.has(id))
    if (!selected || unknown.length) {
      if (exception) {
        if (production.has(key(item)))
          throw new Error('development-only exception is a production dependency')
        usedExceptions.add(exception)
      } else {
        const asset = assetExceptions.find(
          (entry) =>
            entry.license === item.license &&
            entry.packages.some(
              (record) => record.name === item.name && record.version === item.version,
            ),
        )
        if (!asset) throw new Error(`unapproved licence: ${item.license}`)
        const record = asset.packages.find(
          (entry) => entry.name === item.name && entry.version === item.version,
        )
        if (!geistAsset) verifyAssetPackage(item, asset, record)
      }
    }
  } catch (error) {
    failures.push(`${key(item)} (${item.license}): ${error.message}`)
  }
}
for (const exception of packageExceptions) {
  if (!usedExceptions.has(exception))
    failures.push(`Stale exception: ${exception.name}@${exception.version} (${exception.license})`)
}
if (failures.length) {
  console.error(`Licence policy failures:\n${[...new Set(failures)].sort().join('\n')}`)
  process.exit(1)
}
const unique = new Map(shipped.map((item) => [key(item), item]))
const sections = []
for (const item of [...unique.values()].sort((a, b) => key(a).localeCompare(key(b), 'en'))) {
  const tree = expression(item.license)
  const chosen = select(tree)
  const files = licenseFiles(item.path)
  if (
    item.license.includes(' OR ') &&
    (!chosen || chosen.some((id) => !files.some((file) => containsLicense(file.text, id))))
  ) {
    failures.push(`${key(item)}: selected OR branch text is missing`)
    continue
  }
  const headings = [
    `## ${key(item)}`,
    '',
    `Declared licence: ${item.license}`,
    ...(chosen ? [`Selected terms: ${chosen.join(' AND ')}`] : []),
    ...(item.homepage ? [`Source: ${item.homepage}`] : []),
    '',
  ]
  if (!files.length)
    headings.push(
      'No licence text was included in the published package; obtain and review it before distribution.',
      '',
    )
  for (const file of files)
    headings.push(
      `### ${file.name}`,
      '',
      '```text',
      file.text.replace(/```/g, '``\u200b`'),
      '```',
      '',
    )
  sections.push(headings.join('\n'))
}
if (failures.length) {
  console.error(`Notice failures:\n${failures.join('\n')}`)
  process.exit(1)
}
const assetNotices = assetExceptions
  .map((asset) => {
    const installed = all.some(
      (item) =>
        isGeistPackage(item.name) ||
        asset.packages.some(
          (record) => record.name === item.name && record.version === item.version,
        ),
    )
    const status =
      !installed && !asset.files.length
        ? 'Only the Geist and Geist Mono family names are referenced in CSS tokens with system fallbacks; no Geist font binaries or npm font package are present, and none is in the packaged app.'
        : 'A recorded Geist package or font file is present; review the distribution and its attribution before release.'
    const texts = [
      ...new Set(
        asset.files.map((font) => readFileSync(safePath('.', font.licenseFile), 'utf8').trim()),
      ),
    ]
    return [
      `## ${asset.name} (asset pre-approval)`,
      '',
      `Upstream: ${asset.upstream}`,
      `Licence: ${asset.license}`,
      '',
      status,
      'The owner pre-approves OFL-1.1 only for Geist and Geist Mono, not other OFL fonts; if added, the upstream OFL text and a per-file source note must travel with the files.',
      '',
      ...texts.flatMap((text) => ['```text', text.replace(/```/g, '``\u200b`'), '```', '']),
    ].join('\n')
  })
  .join('\n')
const notice =
  '# Third-party notices\n\nGenerated by `corepack pnpm check:licenses --write`. Production dependencies and detected bundled packages; see docs/licensing.md.\n\n' +
  assetNotices +
  '\n' +
  sections.join('\n')
const noticePath = 'THIRD-PARTY-NOTICES.md'
if (mode === '--write') {
  writeFileSync(noticePath, notice)
  console.log(`Wrote notices for ${unique.size} production and bundled packages`)
} else {
  let actual = ''
  try {
    actual = readFileSync(noticePath, 'utf8')
  } catch {}
  if (actual !== notice) {
    console.error(
      'THIRD-PARTY-NOTICES.md is missing or stale; run corepack pnpm check:licenses --write',
    )
    process.exitCode = 1
  } else console.log(`Licence policy and notices match ${all.length} installed dependency entries`)
}
