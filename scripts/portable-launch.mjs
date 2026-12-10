#!/usr/bin/env node
// Proves the no-install launch: build, package unpacked, then run the packaged
// executable directly with a throwaway profile. It never runs an installer,
// uninstaller or elevation, and reads nothing from a system-wide location
// (docs/agents/rules/release.md).
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { _electron as electron } from '@playwright/test'

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'dist')

if (process.platform !== 'win32' && process.platform !== 'darwin') {
  throw new Error('portable-launch proves the Windows and macOS launch only')
}

const productName = (() => {
  const config = readFileSync(join(root, 'electron-builder.yml'), 'utf8')
  const name = /^productName:\s*(.+)$/m.exec(config)?.[1]?.trim()
  if (!name) throw new Error('electron-builder.yml has no productName')
  return name
})()

const firstDirectory = (dir, matches) => {
  const name = readdirSync(dir).find(
    (entry) => matches(entry) && statSync(join(dir, entry)).isDirectory(),
  )
  if (!name) throw new Error(`no matching directory in ${dir}`)
  return name
}

const packagedExecutable = () => {
  if (process.platform === 'darwin') {
    const bundle = firstDirectory(dist, (name) => name.startsWith('mac'))
    const app = firstDirectory(join(dist, bundle), (name) => name.endsWith('.app'))
    const macos = join(dist, bundle, app, 'Contents', 'MacOS')
    const executable =
      readdirSync(macos).find((name) => name === productName) ?? readdirSync(macos)[0]
    if (!executable) throw new Error(`no executable in ${macos}`)
    return join(macos, executable)
  }
  const unpacked = join(
    dist,
    firstDirectory(dist, (name) => name.startsWith('win') && name.endsWith('-unpacked')),
  )
  const executable = join(unpacked, `${productName}.exe`)
  if (!existsSync(executable)) throw new Error(`no ${productName}.exe in ${unpacked}`)
  return executable
}

// cmd.exe splits its command line on spaces, so an argument containing one is
// quoted; an embedded quote or trailing backslash is escaped the way Windows
// argv expects. Bare arguments stay bare: a .cmd shim such as pnpm passes the
// surrounding quotes through to the program, which then sees them as part of
// the argument.
const quoteForCmd = (value) =>
  /[\s"&|<>^]/.test(value)
    ? `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
    : value

const run = (command, args) => {
  // Windows .cmd shims such as pnpm need cmd.exe; POSIX runs the command directly.
  const result =
    process.platform === 'win32'
      ? spawnSync(
          'cmd.exe',
          ['/d', '/s', '/c', [command, ...args.map(quoteForCmd)].join(' ')],
          { cwd: root, stdio: 'inherit' },
        )
      : spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited with ${String(result.status)}`)
  }
}

run('pnpm', ['build'])
run('pnpm', ['exec', 'electron-builder', '--dir', '--publish', 'never'])

const executable = packagedExecutable()
const userDataDir = mkdtempSync(join(tmpdir(), 'nexuus-portable-'))
const profileRelative = relative(tmpdir(), userDataDir)
if (profileRelative.startsWith('..') || isAbsolute(profileRelative)) {
  throw new Error(`profile is outside ${tmpdir()}: ${userDataDir}`)
}

let app
let launched = false
try {
  app = await electron.launch({
    executablePath: executable,
    args: [`--user-data-dir=${userDataDir}`],
  })
  const window = await app.firstWindow()
  const firstScreen = window
    .getByRole('heading', { level: 1, name: /^(Set up your desk|Desk)$/ })
    .first()
  await firstScreen.waitFor({ state: 'visible', timeout: 60_000 })
  const text = (await firstScreen.textContent())?.replace(/\s+/g, ' ').trim()
  if (!text || !/^(Set up your desk|Desk)$/.test(text)) {
    throw new Error(`unexpected first screen: "${text ?? ''}"`)
  }
  const alerts = window.locator('[role="alert"]:visible')
  if ((await alerts.count()) > 0) {
    const alertText = (await alerts.first().textContent())?.replace(/\s+/g, ' ').trim()
    throw new Error(`first screen shows an alert: "${alertText ?? ''}"`)
  }
  launched = true
  console.log(`PASS: launched ${executable} and rendered "${text}" with profile ${userDataDir}`)
} finally {
  if (app) await app.close().catch(() => {})
  try {
    // Electron may hold profile files briefly on Windows; retry, and never turn
    // a successful launch red for a cleanup error the OS owns.
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch (error) {
    const code = error?.code
    if (launched && code !== 'EBUSY' && code !== 'EPERM') throw error
    console.warn(`WARN: left profile ${userDataDir} in place (${code ?? error})`)
  }
}
