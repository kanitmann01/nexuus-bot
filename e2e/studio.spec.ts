import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page, type TestInfo, test } from '@playwright/test'
import { treeDigest, writeLock } from '../src/main/plugins/registry'
import type { DeskApi } from '../src/shared/desk-api'
import type {
  DataSourceGetResult,
  IpcResult,
  PluginRunIpcResult,
  SettingsSetResult,
} from '../src/shared/ipc-contract'
import type { PluginRunResult } from '../src/shared/plugins'
import type {
  StudioDeleteResult,
  StudioGetResult,
  StudioListResult,
  StudioPlugin,
  StudioPluginDraft,
} from '../src/shared/studio'
import { launch, startModelStub } from './ask-helpers'
import { enterDesk, passLocalProfileGate } from './onboarding'
import { makeUserDataDir, removeUserDataDir } from './packaged-executable'

type RendererGlobal = typeof globalThis & { readonly desk?: DeskApi }

const PLUGIN_ID = 'studio-authoring-e2e'
const STUB_REPLY = 'The brief is stubbed for this authoring run.'
const SAMPLE_FILE = 'sample.json'

/**
 * The authored artifact, in both its first and edited forms. Its manifest is a
 * real plugin manifest and its widget UI is a real ui-schema, so the stored
 * artifact's content can be run by the desk's plugin host, not only stored.
 */
const draftFor = (workspaceDir: string, edited: boolean): StudioPluginDraft => ({
  id: PLUGIN_ID,
  name: edited ? 'Studio authoring sample edited' : 'Studio authoring sample',
  version: '0.1.0',
  summary: 'Authored, edited and run by the packaged e2e.',
  category: 'reference',
  tags: ['e2e'],
  icon: 'plugin',
  license: 'MIT',
  manifest: {
    schemaVersion: 2,
    id: PLUGIN_ID,
    name: 'Studio authoring sample',
    version: '0.1.0',
    publisher: 'e2e',
    category: 'reference',
    risk: 'T0',
    permissions: { filesystem: { read: [], write: [] } },
    contributes: {
      widgets: [
        {
          id: PLUGIN_ID,
          dataSource: {
            type: 'json-watch',
            file: join(workspaceDir, SAMPLE_FILE),
            selector: '$.total',
          },
          render: { type: 'ui-schema', file: 'widget.ui.json' },
        },
      ],
    },
  },
  widgetUi: {
    elements: [
      { type: 'metric', label: edited ? 'Total edited' : 'Total', binding: 'value' },
      { type: 'text', text: 'authored in Studio' },
      { type: 'list', title: 'Rows', rowsBinding: 'rows' },
    ],
  },
  // The sample is the artifact's own data: the run step writes it to the
  // workspace file and asserts the card that comes back from it.
  sample: { bindings: { total: edited ? 43 : 42 }, state: 'ok' },
})

/** The exports the preload exposes are function properties of `window.desk`. */
const call = <T>(window: Page, method: keyof DeskApi, request?: unknown): Promise<T> =>
  window.evaluate(
    async ({ method, request }) => {
      const desk = (globalThis as RendererGlobal).desk
      if (!desk) throw new Error('window.desk is not exposed by the preload script')
      const invoke = desk[method as keyof DeskApi] as unknown as (
        input?: unknown,
      ) => Promise<unknown>
      return invoke(request)
    },
    { method, request },
  ) as Promise<T>

const ok = <T>(envelope: IpcResult<T>, what: string): T => {
  if (!envelope.ok) throw new Error(`${what} failed: ${envelope.error.code}`)
  return envelope.data
}

const code = <T>(envelope: IpcResult<T>): string => (envelope.ok ? 'ok' : envelope.error.code)

const summary = ({ id, name, revision }: StudioPlugin) => ({ id, name, revision })

const metricOf = (run: PluginRunResult) => run.elements.find((element) => element.kind === 'metric')

/**
 * Record one step as a JSON assertion log. The bridge-level test below drives
 * `window.desk` directly, so a screenshot would only ever show the desk
 * itself; the screen-level test at the end drives the real Studio UI.
 */
const assertStep = async (
  info: TestInfo,
  name: string,
  actual: unknown,
  expected: unknown,
): Promise<void> => {
  const log = info.outputPath(`${name}.json`)
  writeFileSync(log, `${JSON.stringify({ name, expected, actual }, null, 2)}\n`)
  await info.attach(`${name}.json`, { path: log, contentType: 'application/json' })
  expect(actual, name).toEqual(expected)
}

/**
 * Install the artifact as the registry would.
 *
 * Studio has no bridge to the plugin registry yet, so this is harness setup:
 * it proves the stored manifest and widget UI run in the desk, not that Studio
 * installed them. The missing bridge is stated in the PR rather than papered
 * over by this helper.
 */
const installArtifact = (userDataDir: string, plugin: StudioPlugin): void => {
  const installRoot = join(userDataDir, 'data', 'plugins')
  const versionDir = join(installRoot, `${plugin.id}-${plugin.version}`)
  mkdirSync(versionDir, { recursive: true })
  writeFileSync(join(versionDir, 'manifest.json'), JSON.stringify(plugin.manifest))
  writeFileSync(join(versionDir, 'widget.ui.json'), JSON.stringify(plugin.widgetUi))
  writeLock(installRoot, plugin.id, plugin.version, treeDigest(versionDir))
  // The local policy is the administrator's document; this run admits an
  // unsigned local artifact, as the plugin runner's own tests do.
  const marketplaceDir = join(userDataDir, 'data', 'marketplace')
  mkdirSync(marketplaceDir, { recursive: true })
  writeFileSync(
    join(marketplaceDir, 'policy.json'),
    JSON.stringify({ mode: 'curated', riskCeiling: 'T1', requireSignatures: false }),
  )
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('a Studio artifact is created and edited across a relaunch, and its stored widget runs in the desk', async ({}, info) => {
  const userDataDir = makeUserDataDir()
  const stub = await startModelStub({ reply: () => STUB_REPLY })

  try {
    const first = await launch(userDataDir)
    let workspaceDir: string
    try {
      const window = await first.firstWindow()
      const heading = window.getByRole('heading', { level: 1 })
      await enterDesk(window, 'sk-e2e-studio')
      await expect(heading).toHaveText('Desk')
      workspaceDir = ok(
        await call<DataSourceGetResult>(window, 'getDataSource'),
        'data-source:get',
      ).path

      const draft = draftFor(workspaceDir, false)
      const created = ok(
        await call<StudioGetResult>(window, 'createStudioPlugin', { draft }),
        'studio:create',
      ).plugin
      const duplicate = await call<StudioGetResult>(window, 'createStudioPlugin', { draft })
      const listed = ok(
        await call<StudioListResult>(window, 'listStudioPlugins'),
        'studio:list',
      ).plugins
      await assertStep(
        info,
        'create',
        { created: summary(created), listed: listed.map(summary), duplicate: code(duplicate) },
        {
          created: { id: PLUGIN_ID, name: 'Studio authoring sample', revision: 1 },
          listed: [{ id: PLUGIN_ID, name: 'Studio authoring sample', revision: 1 }],
          duplicate: 'STUDIO_DUPLICATE_ID',
        },
      )

      const edit = draftFor(workspaceDir, true)
      const edited = ok(
        await call<StudioGetResult>(window, 'updateStudioPlugin', { draft: edit, revision: 1 }),
        'studio:update',
      ).plugin
      const stale = await call<StudioGetResult>(window, 'updateStudioPlugin', {
        draft: edit,
        revision: 1,
      })

      // A stub endpoint makes the next launch's opening brief a local model
      // call, so CI proves the desk never reaches a real endpoint.
      ok(
        await call<SettingsSetResult>(window, 'setSetting', { key: 'llm_base', value: stub.url }),
        'settings:set',
      )
      await assertStep(
        info,
        'edit',
        { edited: summary(edited), stale: code(stale) },
        {
          edited: { id: PLUGIN_ID, name: 'Studio authoring sample edited', revision: 2 },
          stale: 'STUDIO_REVISION_CONFLICT',
        },
      )
    } finally {
      await first.close()
    }

    const second = await launch(userDataDir)
    try {
      const window = await second.firstWindow()
      await passLocalProfileGate(window)
      await expect(window.getByRole('heading', { level: 1 })).toHaveText('Desk')

      // The relaunch reads the same profile: the edit is on disk, and the
      // stubbed model can still write the brief when asked.
      const listed = ok(
        await call<StudioListResult>(window, 'listStudioPlugins'),
        'studio:list',
      ).plugins
      await window.getByRole('button', { name: 'Write AI summary' }).click()
      await expect(window.getByText(STUB_REPLY)).toBeVisible()
      await assertStep(
        info,
        'edit-relaunch',
        {
          listed: listed.map(summary),
          briefFromStub: await window.getByText(STUB_REPLY).isVisible(),
          stubRequests: stub.calls.length > 0,
        },
        {
          listed: [{ id: PLUGIN_ID, name: 'Studio authoring sample edited', revision: 2 }],
          briefFromStub: true,
          stubRequests: true,
        },
      )

      // Run the persisted artifact's stored content through the desk's plugin
      // host. The install is harness setup (see installArtifact): this asserts
      // the manifest and widget UI Studio stored produce the expected card.
      const artifact = ok(
        await call<StudioGetResult>(window, 'getStudioPlugin', { id: PLUGIN_ID }),
        'studio:get',
      ).plugin
      installArtifact(userDataDir, artifact)
      // The sample is a free-form JSON document on the wire; this run authored it.
      const sample = artifact.sample as { bindings: { total: number } }
      writeFileSync(
        join(workspaceDir, SAMPLE_FILE),
        JSON.stringify({ total: sample.bindings.total }),
      )
      const run = ok(
        await call<PluginRunIpcResult>(window, 'runPlugin', { pluginId: PLUGIN_ID }),
        'plugin:run',
      )
      await assertStep(
        info,
        'use',
        { state: run.state, source: run.source.state, elements: run.elements },
        {
          state: 'ok',
          source: 'ok',
          elements: [
            { kind: 'metric', state: 'ok', value: '43', label: 'Total edited' },
            { kind: 'text', state: 'ok', text: 'authored in Studio' },
            {
              kind: 'list',
              state: 'ok',
              title: 'Rows',
              rows: [{ primary: '$.total', secondary: '43', meta: '' }],
            },
          ],
        },
      )

      // Control for the card assertion: a different workspace value must
      // change the card, so the assertion above is not a constant.
      writeFileSync(join(workspaceDir, SAMPLE_FILE), JSON.stringify({ total: 42 }))
      const changed = ok(
        await call<PluginRunIpcResult>(window, 'runPlugin', { pluginId: PLUGIN_ID }),
        'plugin:run',
      )
      await assertStep(info, 'control-card', metricOf(changed), {
        kind: 'metric',
        state: 'ok',
        value: '42',
        label: 'Total edited',
      })

      // Control for the runner: with the install gone it refuses.
      rmSync(join(userDataDir, 'data', 'plugins', `${artifact.id}-${artifact.version}`), {
        recursive: true,
        force: true,
      })
      const uninstalled = await call<PluginRunIpcResult>(window, 'runPlugin', {
        pluginId: PLUGIN_ID,
      })
      await assertStep(info, 'control-run-refused', code(uninstalled), 'PLUGIN_NOT_INSTALLED')

      // Control for the Studio assertions: the predicates that just passed fail
      // once the artifact row is gone.
      const removed = await call<StudioDeleteResult>(window, 'deleteStudioPlugin', {
        id: PLUGIN_ID,
        revision: 2,
      })
      const afterDelete = ok(
        await call<StudioListResult>(window, 'listStudioPlugins'),
        'studio:list',
      ).plugins
      const gone = await call<StudioGetResult>(window, 'getStudioPlugin', { id: PLUGIN_ID })
      await assertStep(
        info,
        'control-row-deleted',
        {
          deleted: removed.ok,
          listContains: afterDelete.some((plugin) => plugin.id === PLUGIN_ID),
          get: code(gone),
        },
        { deleted: true, listContains: false, get: 'STUDIO_NOT_FOUND' },
      )
    } finally {
      await second.close()
    }
  } finally {
    await stub.close()
    removeUserDataDir(userDataDir)
  }
})

/**
 * The Studio screen itself, in the packaged app: the rail reaches it, the form
 * authors a plugin, a relaunch keeps it, and the publication queue decides it.
 * What is real: the packaged app, the disposable profile, the Studio store and
 * its JSON document, the preload bridge and the renderer. Nothing is stubbed.
 */
// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('the Studio screen authors, edits, publishes and approves a plugin across a relaunch', async ({}) => {
  const userDataDir = makeUserDataDir()
  const screenPluginId = 'studio-screen-e2e'
  try {
    const first = await launch(userDataDir)
    try {
      const window = await first.firstWindow()
      await enterDesk(window)
      await window.getByRole('button', { name: 'Studio' }).click()
      await expect(window.getByRole('heading', { level: 1, name: 'Studio' })).toBeVisible()
      await expect(window.getByText('Author plugins for this desk')).toBeVisible()

      await window.getByRole('button', { name: 'Start a plugin' }).click()
      await window.getByLabel('Id', { exact: true }).fill(screenPluginId)
      await window.getByLabel('Name', { exact: true }).fill('Studio screen sample')
      await window.getByLabel('Version', { exact: true }).fill('0.1.0')
      await window
        .getByLabel('Summary', { exact: true })
        .fill('Authored through the Studio screen.')
      await window.getByLabel('Category', { exact: true }).fill('reference')
      await window.getByLabel('Tags (comma separated)', { exact: true }).fill('e2e, screen')
      await window.getByLabel('Icon', { exact: true }).fill('plugin')
      await window.getByLabel('License', { exact: true }).fill('MIT')
      await window.getByLabel('Manifest (JSON)', { exact: true }).fill('{"schemaVersion":2}')
      await window.getByLabel('Widget UI (JSON)', { exact: true }).fill('{"elements":[]}')
      await window.getByLabel('Sample (JSON)', { exact: true }).fill('{"total":1}')
      await window.getByRole('button', { name: 'Save plugin' }).click()
      await expect(window.getByText('Saved as revision 1.')).toBeVisible()
      await window.getByRole('button', { name: 'Back to plugins' }).click()

      const row = window.locator(`[data-plugin-id="${screenPluginId}"]`)
      await expect(row).toContainText('Studio screen sample')
      await expect(row).toContainText('revision 1')

      await row.getByRole('button', { name: 'Edit' }).click()
      await window.getByLabel('Name', { exact: true }).fill('Studio screen sample edited')
      await window.getByRole('button', { name: 'Save plugin' }).click()
      await expect(window.getByText('Saved as revision 2.')).toBeVisible()

      await window
        .getByLabel('Changelog', { exact: true })
        .fill('First submission from the screen.')
      await window.getByLabel(/I grant this desk/).check()
      await window.getByRole('button', { name: 'Publish for review' }).click()
      await expect(window.getByText(/Submitted as pub-/)).toBeVisible()
      await window.getByRole('button', { name: 'Back to plugins' }).click()

      const queued = window.locator('[data-pending-id]').first()
      await expect(queued).toContainText('Pending review')
      await queued.getByRole('button', { name: 'Approve publication' }).click()
      await expect(queued).toContainText('Approved')
    } finally {
      await first.close()
    }

    const second = await launch(userDataDir)
    try {
      const window = await second.firstWindow()
      await passLocalProfileGate(window)
      await window.getByRole('button', { name: 'Studio' }).click()
      const row = window.locator(`[data-plugin-id="${screenPluginId}"]`)
      await expect(row).toContainText('Studio screen sample edited')
      await expect(row).toContainText('revision 2')
      await expect(window.locator('[data-pending-id]').first()).toContainText('Approved')
    } finally {
      await second.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
})
