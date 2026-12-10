// A real-install proof, separate from the fast stub-based statement-8 E2E.
//
// The statement-8 spec stubs only the final `quitAndInstall` launch. This script
// goes further: it builds two real NSIS installers, installs version A, runs the
// packaged app, lets the real electron-updater download and verify version B
// from the HTTPS stub feed, runs B's real NSIS installer, and then launches the
// installed app and reads `Version B` from the Update panel, then performs a
// real rollback to A and checks the installed and running versions. This is
// Windows-only evidence: neither the stubbed packaged spec nor macOS proves NSIS.
//
// Hermeticity: the installers are built with a test-only appId (separate
// registry keys from a real Nexuus Bot install), desktop/start-menu shortcuts
// are disabled, and the app installs into a throwaway directory. The profile,
// updater cache and data directory are all redirected to temp dirs. On a
// developer machine an explicit NEXUUS_REAL_INSTALL_CHECK=1 is required; the CI
// Windows runner is disposable.

import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { extractFile } from '@electron/asar'
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Locator,
  type Page,
} from '@playwright/test'
import Database from 'better-sqlite3'
import { sha512, startHttpsStub } from './update-feed-stub.ts'

const CURRENT = '2.0.0'
const NEXT = '2.0.1'
const NEXT_NOTES = 'What changed in 2.0.1:\n- A real NSIS installer replaces the app files'
const TEST_APP_ID = 'com.nexuus.bot.realinstallcheck'
const APP_IMAGE_NAME = 'Nexuus Bot.exe'
const EVIDENCE_DIR = resolve('test-results/real-install')

interface Step {
  readonly step: string
  readonly expected?: unknown
  readonly actual?: unknown
  readonly ok: boolean
  readonly detail?: string
}

const steps: Step[] = []
const log = (message: string): void => {
  process.stdout.write(`[real-install] ${message}\n`)
}

const record = (step: string, ok: boolean, detail?: string): void => {
  steps.push(detail === undefined ? { step, ok } : { step, ok, detail })
  log(`${ok ? 'ok' : 'FAIL'} - ${step}${detail ? ` (${detail})` : ''}`)
}

const check = (step: string, expected: unknown, actual: unknown): void => {
  const ok = JSON.stringify(expected) === JSON.stringify(actual)
  steps.push({ step, expected, actual, ok })
  log(
    `${ok ? 'ok' : 'FAIL'} - ${step}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  )
  if (!ok)
    throw new Error(`${step}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

const waitFor = async <T,>(what: string, read: () => T | null, timeoutMs: number): Promise<T> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = read()
    if (value !== null) return value
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((done) => setTimeout(done, 500))
  }
}

const findFile = (dir: string, matches: (name: string) => boolean): string | undefined =>
  readdirSync(dir).find(matches)

const installerName = (dir: string): string => {
  const name = findFile(dir, (entry) => entry.endsWith('.exe'))
  if (!name) throw new Error(`No NSIS installer in ${dir}`)
  return join(dir, name)
}

/** Builds one NSIS installer with the test appId and the requested app version. */
const buildInstaller = (version: string): string => {
  const outputDir = resolve('dist', 'real-install', version)
  rmSync(outputDir, { recursive: true, force: true })
  log(`building the NSIS installer for ${version} into ${outputDir}`)
  const result = spawnSync(
    process.execPath,
    [
      resolve('node_modules', 'electron-builder', 'cli.js'),
      '--win',
      'nsis',
      '--publish',
      'never',
      `--config.directories.output=${outputDir}`,
      `--config.appId=${TEST_APP_ID}`,
      `--config.extraMetadata.version=${version}`,
      '--config.nsis.createDesktopShortcut=false',
      '--config.nsis.createStartMenuShortcut=false',
    ],
    { stdio: 'inherit' },
  )
  if (result.status !== 0) {
    throw new Error(`electron-builder failed for ${version} with status ${String(result.status)}`)
  }
  return installerName(outputDir)
}

/** NSIS silent install. /D must be last and unquoted, so arguments are verbatim. */
const installSilently = (installer: string, installDir: string): void => {
  log(`installing ${installer} into ${installDir}`)
  const result = spawnSync(installer, ['/S', `/D=${installDir}`], {
    stdio: 'inherit',
    windowsVerbatimArguments: true,
  })
  if (result.status !== 0) {
    throw new Error(`NSIS install failed with status ${String(result.status)}`)
  }
}

const installedExecutable = (installDir: string): string => {
  const name = findFile(
    installDir,
    (entry) => entry.endsWith('.exe') && !entry.toLowerCase().startsWith('uninstall'),
  )
  if (!name) throw new Error(`No app executable in ${installDir}`)
  return join(installDir, name)
}

const asarVersion = (installDir: string): string | null => {
  try {
    const manifest = extractFile(join(installDir, 'resources', 'app.asar'), 'package.json')
    return (JSON.parse(manifest.toString('utf8')) as { version?: string }).version ?? null
  } catch {
    return null
  }
}

const enterDesk = async (window: Page): Promise<void> => {
  const dialog = window.getByRole('dialog')
  if (await dialog.count()) {
    await dialog.getByRole('button', { name: 'Continue' }).click()
    await dialog.getByLabel('AI key').fill('sk-e2e-real-install')
    await dialog.getByRole('button', { name: 'Continue' }).click()
    await dialog.getByRole('button', { name: 'Open my desk' }).click()
  }
  await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')
}

const openUpdatePanel = async (window: Page): Promise<Locator> => {
  await window.getByRole('button', { name: 'Settings' }).click()
  const panel = window.getByRole('region', { name: 'Updates' })
  await expect(panel).toBeVisible()
  return panel
}

const shownVersion = async (panel: Locator): Promise<string | null> => {
  const text = await panel
    .getByText(/^Version /)
    .first()
    .textContent()
  return text?.replace('Version ', '') ?? null
}

const readSetting = (databasePath: string, key: string): string | null => {
  if (!existsSync(databasePath)) return null
  try {
    const database = new Database(databasePath, { readonly: true, fileMustExist: true })
    try {
      const row = database.prepare('select value from meta where key = ?').get(key) as
        | { value: string }
        | undefined
      return row?.value ?? null
    } finally {
      database.close()
    }
  } catch {
    // The app may be mid-write; the caller polls.
    return null
  }
}

const powershell = (script: string, capture = false): string => {
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    capture ? { encoding: 'utf8' } : { stdio: 'ignore' },
  )
  return capture ? String(result.stdout ?? '') : ''
}

const lines = (output: string): string[] => output.split(/\r?\n/).filter(Boolean)

const processesUnder = (directory: string, action: 'list' | 'kill'): string[] => {
  const script = [
    `$root = ${JSON.stringify(directory)}`,
    'Get-CimInstance Win32_Process |',
    '  Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) } |',
    action === 'list'
      ? '  ForEach-Object { $_.ExecutablePath }'
      : '  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }',
  ].join('\n')
  if (action === 'list') return lines(powershell(script, true))
  powershell(script)
  return []
}

const processPathsUnder = (directory: string): string[] => processesUnder(directory, 'list')

const killProcessesUnder = (directory: string): void => {
  processesUnder(directory, 'kill')
}

/** Running Nexuus Bot processes whose executable is outside the throwaway work directory. */
const appProcessesOutside = (directory: string): string[] => {
  const script = [
    `$root = ${JSON.stringify(directory)}`,
    `$image = ${JSON.stringify(APP_IMAGE_NAME)}`,
    'Get-CimInstance Win32_Process |',
    '  Where-Object { $_.Name -eq $image -and (-not $_.ExecutablePath -or -not $_.ExecutablePath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) } |',
    '  ForEach-Object { "$($_.ProcessId) $($_.ExecutablePath)" }',
  ].join('\n')
  return lines(powershell(script, true))
}

/** HKCU uninstall entries whose InstallLocation is the throwaway install directory. */
const uninstallRegistryKeys = (installDir: string): string[] => {
  const script = [
    `$root = ${JSON.stringify(installDir)}`,
    "$uninstall = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'",
    'if (Test-Path $uninstall) {',
    '  Get-ChildItem $uninstall | Where-Object {',
    '    $location = (Get-ItemProperty -Path $_.PSPath -Name InstallLocation -ErrorAction SilentlyContinue).InstallLocation',
    '    $location -and $location.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)',
    '  } | ForEach-Object { $_.Name -replace "^HKEY_CURRENT_USER", "HKCU:" }',
    '}',
  ].join('\n')
  return lines(powershell(script, true))
}

const removeRegistryKeys = (keys: readonly string[]): void => {
  const all = new Set(keys)
  for (const key of keys) {
    const guid = key.split('\\').pop()
    if (guid) all.add(`HKCU:\\Software\\${guid}`)
  }
  if (all.size === 0) return
  const literals = [...all].map((key) => `'${key.replace(/'/g, "''")}'`).join(',')
  powershell(`Remove-Item -LiteralPath ${literals} -Recurse -Force -ErrorAction SilentlyContinue`)
}

const findDownloaded = (directory: string, name: string): string | undefined => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) {
      const found = findDownloaded(full, name)
      if (found) return found
    } else if (entry.name === name) {
      return full
    }
  }
  return undefined
}

const narrative = (): { real: string[]; notReal: string[] } => {
  const ran = (step: string): boolean => steps.some((entry) => entry.ok && entry.step === step)
  return {
    real: steps.filter((entry) => entry.ok).map((entry) => entry.step),
    notReal: [
      ...(ran('the stub feed offered version B')
        ? ['no update server: the feed is a local self-signed HTTPS stub']
        : []),
      ...(ran('built installers')
        ? ['no code signing: the installers are unsigned, like the alpha builds']
        : []),
      ...(ran('the app quit so the real installer could run')
        ? ['the installer is called with silent mode (true, false) instead of the UI default']
        : []),
    ],
  }
}

const writeEvidence = (detail: Record<string, unknown>): void => {
  mkdirSync(EVIDENCE_DIR, { recursive: true })
  writeFileSync(
    join(EVIDENCE_DIR, 'real-install.json'),
    `${JSON.stringify(
      {
        versions: { current: CURRENT, next: NEXT },
        testAppId: TEST_APP_ID,
        ...narrative(),
        steps,
        ...detail,
      },
      null,
      2,
    )}\n`,
  )
}

const main = async (): Promise<void> => {
  if (process.platform !== 'win32') {
    log('skipped: the real NSIS install check is Windows-only (macOS installs are refused, D22)')
    return
  }
  if (process.env.NEXUUS_REAL_INSTALL_CHECK !== '1') {
    log('skipped: set NEXUUS_REAL_INSTALL_CHECK=1 to opt in on a developer machine')
    return
  }

  // `realpathSync.native` expands Windows 8.3 short names (CI's TEMP contains
  // RUNNER~1). Chromium canonicalizes the file URL it loads, so a short-name
  // install path would make the renderer's sender URL differ from appFileUrl
  // and every IPC call would be rejected as UNTRUSTED_SENDER.
  const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'nexuus-real-install-')))
  const installDir = join(work, 'installed')
  const userDataDir = join(work, 'profile')
  const dataDir = join(work, 'data')
  const appDataDir = join(work, 'appdata')
  const localAppDataDir = join(work, 'localappdata')
  for (const dir of [userDataDir, dataDir, appDataDir, localAppDataDir]) mkdirSync(dir)

  let app: ElectronApplication | undefined
  let relaunched: ElectronApplication | undefined
  let feed: Awaited<ReturnType<typeof startHttpsStub>> | undefined
  let installerPath: string | undefined
  let failure: unknown = null

  try {
    const outsiders = appProcessesOutside(work)
    if (outsiders.length > 0) {
      record('no Nexuus Bot process outside the work directory', false, outsiders.join(', '))
      throw new Error(
        `refusing to run: a Nexuus Bot process is running outside ${work}: ${outsiders.join(', ')}. ` +
          'NSIS can taskkill it by image name, so close it first.',
      )
    }
    record('no Nexuus Bot process outside the work directory', true)

    const installerA = buildInstaller(CURRENT)
    const installerB = buildInstaller(NEXT)
    installerPath = installerB
    record('built installers', true, `${CURRENT} and ${NEXT}`)

    const artifactA = readFileSync(installerA)
    const artifactB = readFileSync(installerB)
    const artifactName = `Nexuus-Setup-${NEXT}.exe`
    const rollbackArtifactName = `Nexuus-Setup-${CURRENT}.exe`
    const metadata = (version: string, name: string, artifact: Buffer, notes: string): Buffer =>
      Buffer.from(
        [
          `version: ${version}`,
          'releaseNotes: |-',
          ...notes.split('\n').map((line) => `  ${line}`),
          'releaseDate: 2026-12-09T00:00:00Z',
          'files:',
          `  - url: ${name}`,
          `    sha512: ${sha512(artifact)}`,
          `    size: ${artifact.length}`,
          `path: ${name}`,
          `sha512: ${sha512(artifact)}`,
          '',
        ].join('\n'),
      )
    feed = await startHttpsStub((path) => {
      if (path === '/alpha.yml') return metadata(NEXT, artifactName, artifactB, NEXT_NOTES)
      if (path === `/${artifactName}`) return artifactB
      if (path === `/${CURRENT}/alpha.yml`)
        return metadata(CURRENT, rollbackArtifactName, artifactA, 'Previous working release')
      if (path === `/${CURRENT}/${rollbackArtifactName}`) return artifactA
      return undefined
    })

    installSilently(installerA, installDir)
    check('installer A installed version A', CURRENT, asarVersion(installDir))

    const executable = installedExecutable(installDir)
    const launch = async (): Promise<{ app: ElectronApplication; panel: Locator }> => {
      const launched = await electron.launch({
        executablePath: executable,
        args: [`--user-data-dir=${userDataDir}`, '--ignore-certificate-errors'],
        env: {
          ...process.env,
          NEXUUS_UPDATE_FEED_URL: feed?.url ?? '',
          NEXUUS_DATA_DIR: dataDir,
          APPDATA: appDataDir,
          LOCALAPPDATA: localAppDataDir,
        },
      })
      const window = await launched.firstWindow()
      await enterDesk(window)
      return { app: launched, panel: await openUpdatePanel(window) }
    }

    const first = await launch()
    app = first.app
    check('the installed app reports version A', CURRENT, await shownVersion(first.panel))

    await first.panel.getByRole('button', { name: 'Check for updates' }).click()
    await expect(first.panel).toHaveAttribute('data-update-state', 'available')
    await expect(first.panel.getByText(`New version ${NEXT}`)).toBeVisible()
    check('the stub feed offered version B', NEXT, await shownVersionOfUpdate(first.panel))

    await first.panel.getByRole('button', { name: 'Download' }).click()
    await expect(first.panel.getByText(`Update ${NEXT} downloaded.`)).toBeVisible()
    const downloaded = findDownloaded(localAppDataDir, artifactName)
    if (!downloaded) {
      throw new Error(`the updater cache under ${localAppDataDir} has no ${artifactName}`)
    }
    record(
      'electron-updater downloaded and verified B',
      true,
      `UI "Update ${NEXT} downloaded."; ${downloaded} sha512 ${sha512(readFileSync(downloaded))}`,
    )

    // Configure the real install call: silent + no auto-run. This does not
    // replace quitAndInstall; it calls the real implementation with arguments.
    await first.app.evaluate((_electron) => {
      const main = process.mainModule
      if (!main) throw new Error('main module is unavailable')
      const path = main.require('node:path') as typeof import('node:path')
      const updaterModule = main.require(
        path.join(process.resourcesPath, 'app.asar', 'node_modules', 'electron-updater'),
      ) as { autoUpdater: { quitAndInstall: (silent?: boolean, forceRun?: boolean) => void } }
      const updater = updaterModule.autoUpdater
      const realQuitAndInstall = updater.quitAndInstall.bind(updater)
      updater.quitAndInstall = () => realQuitAndInstall(true, false)
    })

    const exited = new Promise<void>((done) => {
      const child = first.app.process()
      if (child.exitCode !== null || child.signalCode !== null) return done()
      child.once('exit', () => done())
    })
    await first.panel
      .getByRole('button', { name: 'Install and restart' })
      .click({ timeout: 5_000 })
      .catch(() => {})
    app = undefined
    let quitTimer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        exited,
        new Promise((_, reject) => {
          quitTimer = setTimeout(
            () => reject(new Error('the app did not quit for the installer')),
            30_000,
          )
        }),
      ])
    } finally {
      if (quitTimer) clearTimeout(quitTimer)
    }
    record('the app quit so the real installer could run', true)
    // Electron child processes can outlive the main process and make the
    // installer wait on a locked executable. The installer itself lives in the
    // updater cache, so only the installed app directory is cleared.
    killProcessesUnder(installDir)

    // A brief 2.0.1 read can happen while NSIS copies files; require it to be
    // stable before treating the install as finished.
    let stableSince = 0
    await waitFor(
      'installer B to replace the app files',
      () => {
        if (asarVersion(installDir) !== NEXT) {
          stableSince = 0
          return null
        }
        stableSince ||= Date.now()
        return Date.now() - stableSince >= 3_000 ? true : null
      },
      180_000,
    )
    await waitFor(
      'the installer to exit',
      () => (processPathsUnder(localAppDataDir).length === 0 ? true : null),
      120_000,
    )
    check('the NSIS installer replaced the installed app with B', NEXT, asarVersion(installDir))
    record('the real NSIS installer ran', true, installerPath ?? '')

    const databasePath = join(dataDir, 'nexuus.db')
    const second = await launch()
    relaunched = second.app
    check('the relaunched installed app reports version B', NEXT, await shownVersion(second.panel))
    check(
      'the B app recorded itself as the last run version',
      NEXT,
      readSetting(databasePath, 'update_last_run_version'),
    )
    check(
      'the B app loaded a window and kept A as the good version',
      CURRENT,
      readSetting(databasePath, 'update_last_known_good_version'),
    )

    // Exercise the real rollback installer, not a prepared app copy. The silent
    // wrapper only supplies NSIS arguments; it still invokes quitAndInstall.
    await second.app.evaluate(() => {
      const main = process.mainModule
      if (!main) throw new Error('main module is unavailable')
      const path = main.require('node:path') as typeof import('node:path')
      const { autoUpdater } = main.require(
        path.join(process.resourcesPath, 'app.asar', 'node_modules', 'electron-updater'),
      ) as { autoUpdater: { quitAndInstall: (silent?: boolean, forceRun?: boolean) => void } }
      const realQuitAndInstall = autoUpdater.quitAndInstall.bind(autoUpdater)
      autoUpdater.quitAndInstall = () => realQuitAndInstall(true, false)
    })
    const rollbackExited = new Promise<void>((done) => {
      const child = second.app.process()
      if (child.exitCode !== null || child.signalCode !== null) return done()
      child.once('exit', () => done())
    })
    await second.panel
      .getByRole('button', { name: `Roll back to ${CURRENT}` })
      .click({ timeout: 5_000 })
      .catch(() => {})
    let rollbackTimer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        rollbackExited,
        new Promise((_, reject) => {
          rollbackTimer = setTimeout(
            () => reject(new Error('the app did not quit for the rollback installer')),
            60_000,
          )
        }),
      ])
    } finally {
      if (rollbackTimer) clearTimeout(rollbackTimer)
    }
    relaunched = undefined
    record('the B app quit for the real rollback installer', true)
    killProcessesUnder(installDir)
    let rollbackStableSince = 0
    await waitFor(
      'rollback installer A to replace the app files',
      () => {
        if (asarVersion(installDir) !== CURRENT) {
          rollbackStableSince = 0
          return null
        }
        rollbackStableSince ||= Date.now()
        return Date.now() - rollbackStableSince >= 3_000 ? true : null
      },
      180_000,
    )
    await waitFor(
      'the rollback installer to exit',
      () => (processPathsUnder(localAppDataDir).length === 0 ? true : null),
      120_000,
    )
    check('the real rollback installer restored A on disk', CURRENT, asarVersion(installDir))
    check(
      'rollback requested the pinned A feed',
      true,
      feed.requests.includes(`/${CURRENT}/alpha.yml`),
    )
    check(
      'rollback downloaded the A installer',
      true,
      feed.requests.includes(`/${CURRENT}/${rollbackArtifactName}`),
    )
    const restored = await launch()
    relaunched = restored.app
    check(
      'the relaunched installed app reports version A after rollback',
      CURRENT,
      await shownVersion(restored.panel),
    )
    check(
      'the running app reports version A after rollback',
      CURRENT,
      await restored.app.evaluate(({ app }) => app.getVersion()),
    )
    check('the installed app remains version A after relaunch', CURRENT, asarVersion(installDir))
  } catch (error) {
    failure = error
  } finally {
    for (const running of [relaunched, app]) {
      try {
        await running?.close()
      } catch {
        // Already closed by the installer.
      }
    }
    killProcessesUnder(work)
    const hadInstall = existsSync(installDir)
    const installedVersionNow = hadInstall ? asarVersion(installDir) : null
    const uninstaller = hadInstall
      ? findFile(
          installDir,
          (entry) => entry.toLowerCase().startsWith('uninstall') && entry.endsWith('.exe'),
        )
      : undefined
    let cleanupFailure: unknown = null
    if (uninstaller) {
      const uninstall = spawnSync(join(installDir, uninstaller), ['/S'], { stdio: 'ignore' })
      if (uninstall.status !== 0) {
        cleanupFailure = new Error(`the uninstaller exited with status ${String(uninstall.status)}`)
      }
      try {
        await waitFor(
          'the uninstaller to remove the install directory',
          () => (existsSync(installDir) ? null : true),
          60_000,
        )
      } catch (error) {
        cleanupFailure ??= error
      }
    } else if (hadInstall) {
      log('no uninstaller found; removing the install directory and its registry keys directly')
      rmSync(installDir, { recursive: true, force: true })
      removeRegistryKeys(uninstallRegistryKeys(installDir))
    }
    const leftoverKeys = uninstallRegistryKeys(installDir)
    if (hadInstall || leftoverKeys.length > 0) {
      record(
        'the uninstaller removed the test appId HKCU uninstall keys',
        leftoverKeys.length === 0,
        leftoverKeys.join(', ') || undefined,
      )
    }
    if (leftoverKeys.length > 0) {
      cleanupFailure ??= new Error(
        `HKCU uninstall keys remain for ${TEST_APP_ID}: ${leftoverKeys.join(', ')}`,
      )
      removeRegistryKeys(leftoverKeys)
    }
    await feed?.close()
    writeEvidence({
      installDir,
      installer: installerPath ?? null,
      installedVersionNow,
      feedRequests: feed?.requests ?? [],
    })
    let removalError: unknown = null
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      try {
        rmSync(work, { recursive: true, force: true })
        removalError = null
        break
      } catch (error) {
        removalError = error
        await new Promise((done) => setTimeout(done, 500))
      }
    }
    cleanupFailure ??= removalError
    if (failure === null) failure = cleanupFailure
  }
  if (failure !== null) throw failure
}

const shownVersionOfUpdate = async (panel: Locator): Promise<string | null> => {
  const text = await panel
    .getByText(/^New version /)
    .first()
    .textContent()
  return text?.replace('New version ', '') ?? null
}

await main()
