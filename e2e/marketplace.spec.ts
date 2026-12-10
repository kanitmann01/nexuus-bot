// Marketplace, proven in the packaged app: browse a local catalog, install a
// plugin, enable it, run its action from the desk and see the card it returns;
// then install a plugin while the trust corpus is tampered with and see the
// refusal leave it disabled.
//
// What is real: the packaged Electron app, the disposable profile, the registry
// parser, the install digest check, the Ed25519 trust chain, the plugin runner
// and its data source read, and the renderer that shows all of it.
// What is stubbed: the catalog. The test writes a local index and one local
// release per plugin into the profile, so nothing is downloaded.
import { createHash, createPrivateKey, createPublicKey, sign as cryptoSign } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join, relative, sep } from 'node:path'
import { type ElectronApplication, expect, type Page, test } from '@playwright/test'
import { launch } from './brief-fixtures'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

const NOW = new Date().toISOString()
const NOT_BEFORE = new Date(Date.now() - 86_400_000).toISOString()
const EXPIRES = new Date(Date.now() + 365 * 86_400_000).toISOString()
const PUBLISHER_ID = 'acme'

interface Step {
  readonly step: string
  readonly expected: unknown
  readonly actual: unknown
  readonly ok: boolean
}

interface Key {
  readonly keyId: string
  readonly seed: Buffer
  readonly publicKey: Buffer
}

const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex')

const makeKey = (keyId: string): Key => {
  const seed = createHash('sha256').update(`nexuus-marketplace-e2e:${keyId}`).digest()
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519, seed]),
    format: 'der',
    type: 'pkcs8',
  })
  const publicKey = createPublicKey(privateKey).export({ format: 'der', type: 'spki' })
  return { keyId, seed, publicKey: Buffer.from(publicKey.subarray(-32)) }
}

const ROOT_KEYS = [makeKey('root-1'), makeKey('root-2')] as const
const PUBLISHER = makeKey('publisher-1')

/** The trust chain's canonical JSON: sorted keys, compact separators. */
const canonical = (value: unknown): string => {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
    .join(',')}}`
}

const sign = (key: Key, payload: unknown): string => {
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519, key.seed]),
    format: 'der',
    type: 'pkcs8',
  })
  return cryptoSign(null, Buffer.from(canonical(payload)), privateKey).toString('base64url')
}

const signatures = (payload: unknown, keys: readonly Key[]) =>
  keys.map((key) => ({ keyId: key.keyId, signature: sign(key, payload) }))

const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')

const writeJson = (path: string, value: unknown): void => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2))
}

/** The registry's tree digest: sorted relative paths, then each file's bytes. */
const treeDigest = (directory: string): string => {
  const hash = createHash('sha256')
  const files: string[] = []
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      const full = join(current, name)
      if (statSync(full).isDirectory()) walk(full)
      else files.push(full)
    }
  }
  walk(directory)
  files.sort((left, right) =>
    relative(directory, left)
      .split(sep)
      .join('/')
      .localeCompare(relative(directory, right).split(sep).join('/')),
  )
  for (const file of files) {
    const rel = relative(directory, file).split(sep).join('/')
    hash.update(`${rel}\n`, 'utf8')
    hash.update(readFileSync(file))
  }
  return hash.digest('hex')
}

interface CatalogPlugin {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly digest: string
  readonly summary: string
  /** The catalog marks this release yanked: install must refuse it. */
  readonly yanked?: boolean
}

/** Writes one local release and returns the digest the registry will pin. */
const writeRelease = (
  marketplaceDir: string,
  id: string,
  name: string,
  metricLabel: string,
): CatalogPlugin => {
  const version = '1.0.0'
  const dir = join(marketplaceDir, 'plugins', id, version)
  writeJson(join(dir, 'manifest.json'), {
    schemaVersion: 2,
    id,
    name,
    version,
    publisher: PUBLISHER_ID,
    category: 'demo',
    risk: 'T1',
    contributes: {
      widgets: [
        {
          id,
          title: name,
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the manifest carries the runner's literal placeholder.
          dataSource: { type: 'manual-metric', file: '${pluginData}/manual.json' },
          render: { type: 'ui-schema', file: 'widget.ui.json' },
        },
      ],
    },
  })
  writeJson(join(dir, 'widget.ui.json'), {
    elements: [{ type: 'metric', label: metricLabel, binding: 'value' }],
  })
  return { id, name, version, digest: treeDigest(dir), summary: `${name} for the packaged e2e` }
}

const releasePayload = (plugin: CatalogPlugin) => ({
  pluginId: plugin.id,
  version: plugin.version,
  digest: plugin.digest,
  category: 'demo',
  changelog: plugin.summary,
  minHost: '0.1.0',
  releasedAt: NOW,
  expiresAt: EXPIRES,
})

/** A complete trust directory: anchor, root, one publisher and one release each. */
const writeTrustCorpus = (trustDir: string, plugins: readonly CatalogPlugin[]): void => {
  mkdirSync(trustDir, { recursive: true })
  const rootPayload = {
    threshold: 2,
    keys: ROOT_KEYS.map((key) => ({
      keyId: key.keyId,
      publicKey: key.publicKey.toString('base64url'),
    })),
    epoch: 1,
    expiresAt: EXPIRES,
  }
  const rootDocument = { payload: rootPayload, signatures: signatures(rootPayload, ROOT_KEYS) }
  const rootText = JSON.stringify(rootDocument, null, 2)
  writeFileSync(join(trustDir, 'root.json'), rootText)
  writeJson(join(trustDir, 'anchor.json'), { sha256: sha256(rootText), epoch: 1 })

  const publisherPayload = {
    publisherId: PUBLISHER_ID,
    keyId: PUBLISHER.keyId,
    publicKey: PUBLISHER.publicKey.toString('base64url'),
    provenance: { kind: 'manual', value: 'packaged e2e' },
    notBefore: NOT_BEFORE,
    expiresAt: EXPIRES,
  }
  writeJson(join(trustDir, 'publishers', `${PUBLISHER_ID}.json`), {
    payload: publisherPayload,
    signatures: signatures(publisherPayload, ROOT_KEYS),
  })

  for (const plugin of plugins) {
    const payload = releasePayload(plugin)
    writeJson(join(trustDir, 'releases', plugin.id, `${plugin.version}.json`), {
      payload,
      signature: {
        keyId: PUBLISHER.keyId,
        algorithm: 'ed25519',
        signature: sign(PUBLISHER, payload),
        digest: sha256(canonical(payload)),
        signedAt: NOW,
      },
    })
  }

  writeRevocations(trustDir, revocationPayload(NOW))
}

const revocationPayload = (
  issuedAt: string,
  releases: readonly (readonly [string, string])[] = [],
) => ({
  epoch: 1,
  issuedAt,
  expiresAt: EXPIRES,
  revoked: { publishers: [], keys: [], releases },
})

/** A validly signed revocation list, so enforcement is not just JSON parsing. */
const writeRevocations = (trustDir: string, payload: unknown): void => {
  writeJson(join(trustDir, 'revocations.json'), {
    payload,
    signatures: signatures(payload, ROOT_KEYS),
  })
}

/** The stubbed catalog: local releases with detached pins the trust store verifies. */
const writeCatalog = (marketplaceDir: string, plugins: readonly CatalogPlugin[]): void => {
  writeJson(join(marketplaceDir, 'index.json'), {
    schemaVersion: 2,
    version: 1,
    generatedAt: NOW,
    publishers: {
      [PUBLISHER_ID]: {
        keyId: PUBLISHER.keyId,
        provenance: { kind: 'manual', value: 'packaged e2e' },
      },
    },
    plugins: plugins.map((plugin) => ({
      id: plugin.id,
      name: plugin.name,
      publisher: PUBLISHER_ID,
      category: 'demo',
      tags: [],
      latest: plugin.version,
      risk: 'T1',
      class: 'declarative',
      releases: [
        {
          version: plugin.version,
          sha256: plugin.digest,
          digest: plugin.digest,
          signature: sign(PUBLISHER, {
            pluginId: plugin.id,
            version: plugin.version,
            digest: plugin.digest,
          }),
          source: 'local',
          changelog: plugin.summary,
          ...(plugin.yanked ? { yanked: true } : {}),
        },
      ],
    })),
  })
}

const enterDesk = async (window: Page): Promise<void> => {
  const heading = window.getByRole('heading', { level: 1 })
  await expect(heading).toHaveText(/^(Arrival|Desk)$/)
  if ((await heading.textContent()) === 'Arrival') {
    await window.getByLabel('AI key').fill('sk-e2e-marketplace')
    await window.getByRole('button', { name: 'Enter the desk' }).click()
  }
  await expect(heading).toHaveText('Desk')
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('marketplace: browse, install, enable, run; a tampered corpus refuses the next install', async ({}, testInfo) => {
  const steps: Step[] = []
  const assertStep = (step: string, expected: unknown, actual: unknown): void => {
    steps.push({ step, expected, actual, ok: JSON.stringify(expected) === JSON.stringify(actual) })
  }
  const userDataDir = makeUserDataDir()
  const dataDir = join(userDataDir, 'data')
  const marketplaceDir = join(dataDir, 'marketplace')
  const installRoot = join(dataDir, 'plugins')
  const trustDir = join(installRoot, 'trust')
  const widget = writeRelease(marketplaceDir, 'e2e-widget', 'E2E widget', 'Widget count')
  const broken = writeRelease(marketplaceDir, 'e2e-broken', 'E2E broken', 'Broken count')
  const revoked = writeRelease(marketplaceDir, 'e2e-revoked', 'E2E revoked', 'Revoked count')
  const yanked = {
    ...writeRelease(marketplaceDir, 'e2e-yanked', 'E2E yanked', 'Yanked count'),
    yanked: true,
  }
  writeTrustCorpus(trustDir, [widget, broken, revoked, yanked])
  writeCatalog(marketplaceDir, [widget, broken, revoked, yanked])
  mkdirSync(join(installRoot, 'data', widget.id), { recursive: true })
  writeFileSync(
    join(installRoot, 'data', widget.id, 'manual.json'),
    JSON.stringify({ value: 42, unit: 'widgets' }),
  )
  let app: ElectronApplication | undefined
  try {
    app = await launch(userDataDir)
    const window = await app.firstWindow()
    await enterDesk(window)

    // --- Browse the catalog and install the widget.
    const marketplace = window.getByRole('region', { name: 'Marketplace' })
    const widgetCard = marketplace.locator(`[data-plugin-id="${widget.id}"]`)
    await expect(widgetCard).toHaveAttribute('data-plugin-status', 'Not installed')
    assertStep(
      'the catalog lists the widget before install',
      'Not installed',
      await widgetCard.getAttribute('data-plugin-status'),
    )
    await widgetCard.getByRole('button', { name: 'Install' }).click()
    await expect(widgetCard).toHaveAttribute('data-plugin-status', 'Installed, disabled')
    assertStep(
      'installing leaves it disabled until enabled',
      'Installed, disabled',
      await widgetCard.getAttribute('data-plugin-status'),
    )

    // --- Enable it, then run its action from the desk.
    await widgetCard.getByRole('button', { name: 'Enable' }).click()
    await expect(widgetCard).toHaveAttribute('data-plugin-status', 'Enabled')
    assertStep(
      'enabling reports the plugin enabled',
      'Enabled',
      await widgetCard.getAttribute('data-plugin-status'),
    )

    // The desk's action list refreshes from the enable, with no remount.
    const actions = window.getByRole('region', { name: 'Plugin actions' })
    await actions.getByRole('button', { name: 'Run E2E widget' }).click()
    const output = window.locator(`[data-plugin-output="${widget.id}"]`)
    await expect(output).toHaveAttribute('data-plugin-state', 'ok')
    await expect(output).toContainText('Widget count: 42')
    assertStep(
      'the enabled action runs and its output is visible',
      'Widget count: 42',
      (await output.textContent())?.trim(),
    )

    const enabledShot = testInfo.outputPath('marketplace-enabled.png')
    await window.screenshot({ path: enabledShot })
    await testInfo.attach('marketplace-enabled.png', {
      path: enabledShot,
      contentType: 'image/png',
    })

    // --- Safety controls: quarantine, yank and the kill switch.
    const runItem = actions.locator(`[data-plugin-run="${widget.id}"]`)
    // Yank after install: the catalog flag reaches the runner through the
    // index wiring, so an already-installed release stops running.
    writeCatalog(marketplaceDir, [{ ...widget, yanked: true }, broken, revoked, yanked])
    await runItem.getByRole('button', { name: 'Run E2E widget' }).click()
    const yankedRun = runItem.locator('[data-error-code]')
    await expect(yankedRun).toHaveAttribute('data-error-code', 'PLUGIN_INELIGIBLE')
    assertStep(
      'a release yanked after install stops running',
      'PLUGIN_INELIGIBLE',
      await yankedRun.getAttribute('data-error-code'),
    )
    writeCatalog(marketplaceDir, [widget, broken, revoked, yanked])

    // Quarantine: the plugin stays installed, cannot be enabled, and says why.
    writeJson(join(marketplaceDir, 'governance.json'), {
      plugins: {
        [widget.id]: { quarantined: { version: widget.version, reason: 'security review' } },
      },
    })
    await widgetCard.getByRole('button', { name: 'Disable' }).click()
    await expect(widgetCard).toHaveAttribute('data-plugin-status', 'Installed, disabled')
    await expect(widgetCard.locator('[data-reason-code="policy:quarantined"]')).toBeVisible()
    assertStep(
      'a quarantined plugin is reported disabled and stays installed',
      'Installed, disabled',
      await widgetCard.getAttribute('data-plugin-status'),
    )
    await widgetCard.getByRole('button', { name: 'Enable' }).click()
    const quarantineRefusal = widgetCard.locator('[data-error-code]')
    await expect(quarantineRefusal).toHaveAttribute('data-error-code', 'PLUGIN_INELIGIBLE')
    assertStep(
      'a quarantined plugin cannot be enabled',
      'PLUGIN_INELIGIBLE',
      await quarantineRefusal.getAttribute('data-error-code'),
    )
    rmSync(join(marketplaceDir, 'governance.json'))
    await widgetCard.getByRole('button', { name: 'Enable' }).click()
    await expect(widgetCard).toHaveAttribute('data-plugin-status', 'Enabled')

    // Yank: installing a yanked version is refused and leaves nothing installed.
    const yankedCard = marketplace.locator(`[data-plugin-id="${yanked.id}"]`)
    await yankedCard.getByRole('button', { name: 'Install' }).click()
    const yankedRefusal = yankedCard.locator('[data-error-code]')
    await expect(yankedRefusal).toHaveAttribute('data-error-code', 'PLUGIN_INELIGIBLE')
    assertStep(
      'a yanked version is refused',
      'PLUGIN_INELIGIBLE',
      await yankedRefusal.getAttribute('data-error-code'),
    )
    assertStep(
      'a refused yanked plugin is not installed',
      'Not installed',
      await yankedCard.getAttribute('data-plugin-status'),
    )

    // Kill switch: every new install is blocked and an enabled plugin stops
    // running; removing it restores the run without re-enabling anything.
    writeJson(join(marketplaceDir, 'kill-switch.json'), { plugins: ['*'] })
    const brokenCard = marketplace.locator(`[data-plugin-id="${broken.id}"]`)
    await brokenCard.getByRole('button', { name: 'Install' }).click()
    const killedInstall = brokenCard.locator('[data-error-code]')
    await expect(killedInstall).toHaveAttribute('data-error-code', 'PLUGIN_INELIGIBLE')
    assertStep(
      'the kill switch blocks a new install',
      'PLUGIN_INELIGIBLE',
      await killedInstall.getAttribute('data-error-code'),
    )
    const killedRun = runItem.locator('[data-error-code]')
    await runItem.getByRole('button', { name: 'Run E2E widget' }).click()
    await expect(killedRun).toHaveAttribute('data-error-code', 'PLUGIN_INELIGIBLE')
    assertStep(
      'the kill switch stops an enabled plugin running',
      'PLUGIN_INELIGIBLE',
      await killedRun.getAttribute('data-error-code'),
    )
    rmSync(join(marketplaceDir, 'kill-switch.json'))
    await runItem.getByRole('button', { name: 'Run E2E widget' }).click()
    await expect(window.locator(`[data-plugin-output="${widget.id}"]`)).toHaveAttribute(
      'data-plugin-state',
      'ok',
    )
    assertStep(
      'the run resumes when the kill switch is turned back on',
      'ok',
      await window.locator(`[data-plugin-output="${widget.id}"]`).getAttribute('data-plugin-state'),
    )

    // --- Negative control 1: a validly signed revocation is enforced.
    // The same install path worked a moment ago, so a refusal now can only come
    // from the trust decision, not from an install that never worked.
    writeRevocations(trustDir, revocationPayload(NOW, [[revoked.id, revoked.version]]))
    const revokedCard = marketplace.locator(`[data-plugin-id="${revoked.id}"]`)
    await revokedCard.getByRole('button', { name: 'Install' }).click()
    const revokedRefusal = revokedCard.locator('[data-error-code]')
    await expect(revokedRefusal).toHaveAttribute('data-error-code', 'PLUGIN_UNTRUSTED')
    assertStep(
      'a valid signed revocation refuses the install',
      'PLUGIN_UNTRUSTED',
      await revokedRefusal.getAttribute('data-error-code'),
    )
    assertStep(
      'the revoked plugin stays disabled',
      'Not installed',
      await revokedCard.getAttribute('data-plugin-status'),
    )

    // --- Negative control 2: a malformed corpus fails closed too.
    writeFileSync(join(trustDir, 'revocations.json'), '{"payload":{},"signatures":[]}')
    await expect(brokenCard).toHaveAttribute('data-plugin-status', 'Not installed')
    await brokenCard.getByRole('button', { name: 'Install' }).click()
    const refusal = brokenCard.locator('[data-error-code]')
    await expect(refusal).toHaveAttribute('data-error-code', 'PLUGIN_UNTRUSTED')
    assertStep(
      'the tampered corpus refuses the install',
      'PLUGIN_UNTRUSTED',
      await refusal.getAttribute('data-error-code'),
    )
    assertStep(
      'the refused plugin stays disabled',
      'Not installed',
      await brokenCard.getAttribute('data-plugin-status'),
    )
    const state = existsSync(join(installRoot, 'plugin-state.json'))
      ? (JSON.parse(readFileSync(join(installRoot, 'plugin-state.json'), 'utf8')) as {
          plugins?: Record<string, { enabled?: boolean }>
        })
      : {}
    assertStep(
      'the refused plugin is not enabled',
      false,
      state.plugins?.[broken.id]?.enabled ?? false,
    )

    const refusedShot = testInfo.outputPath('marketplace-refused.png')
    await window.screenshot({ path: refusedShot })
    await testInfo.attach('marketplace-refused.png', {
      path: refusedShot,
      contentType: 'image/png',
    })

    expect(steps.filter((step) => !step.ok)).toEqual([])
  } finally {
    try {
      await app?.close()
    } catch {
      // The app is already closed.
    }
    const log = {
      ticket: 71,
      platform: process.platform,
      arch: process.arch,
      recordedAt: new Date().toISOString(),
      real: [
        'packaged Electron app on a disposable profile',
        'registry index parsing, install digest and Ed25519 trust chain',
        'plugin runner with a manual-metric data source',
        'the marketplace and desk renderer',
      ],
      stubbed: ['the catalog: a local index and local releases written into the profile'],
      negativeControls: [
        'the same install path succeeds for the widget, then a validly signed revocation refuses another plugin',
        'a malformed revocations file refuses the next install and leaves no enabled state',
        'a quarantined plugin stays installed, cannot be enabled and shows its reason',
        'a yanked catalog release is refused and is not installed',
        'the kill switch blocks a new install and stops an enabled plugin running, and the run resumes when it is removed',
      ],
      steps,
    }
    const logPath = testInfo.outputPath('marketplace.json')
    writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`)
    removeUserDataDir(userDataDir)
  }
})
