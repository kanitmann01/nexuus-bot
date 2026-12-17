import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { DeskApi } from '../src/shared/desk-api'
import { enterDesk } from './onboarding'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

test('packaged workbook and updater run while YAML works without its CLI dependency', async () => {
  const userDataDir = makeUserDataDir()
  const source = mkdtempSync(join(tmpdir(), 'nexuus-packaged-workbook-'))
  writeFileSync(
    join(source, 'workbook.csv'),
    'id,text,amount_cents,updated_at\na,hello,100,2026-03-01T00:00:00Z\n',
  )
  try {
    const app = await electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`],
    })
    try {
      const window = await app.firstWindow()
      await enterDesk(window)
      // The opening brief reads the workbook and captures its first snapshot. Let
      // it settle before switching folders, so the explicit inspection below is
      // the first reader of the new source instead of racing the brief.
      await expect(window.locator('[data-brief-state]')).toHaveAttribute(
        'data-brief-state',
        /^(?!loading$).+/,
      )
      const dependencies = await app.evaluate(({ app: electronApp }) => {
        const { readFileSync, readdirSync } = process.getBuiltinModule(
          'node:fs',
        ) as typeof import('node:fs')
        const { join } = process.getBuiltinModule('node:path') as typeof import('node:path')
        const { createRequire } = process.getBuiltinModule(
          'node:module',
        ) as typeof import('node:module')
        const root = electronApp.getAppPath()
        const requireFromApp = createRequire(join(root, 'package.json'))
        const yaml = requireFromApp('js-yaml') as { load(input: string): unknown }
        const files = readdirSync(root, {
          recursive: true,
          encoding: 'utf8',
        }).map((file) => file.replaceAll('\\', '/'))
        const resolveOptional = (name: string) => {
          try {
            return requireFromApp.resolve(name)
          } catch {
            return ''
          }
        }
        return {
          root,
          // Return only the result. A failed test must not print the build account's path.
          exposesBuildPath: readFileSync(join(root, 'out', 'main', 'index.js'), 'utf8').includes(
            'nodeWorker&importer=',
          ),
          forbidden: files.filter((file) =>
            /(^|\/)argparse(\/|$)|(^|\/)js-yaml\/bin(\/|$)/.test(file),
          ),
          yaml: yaml.load('version: 0.2.0-alpha.2\n'),
          updaterPath: resolveOptional('electron-updater'),
          csvPath: resolveOptional('csv-parse'),
        }
      })
      expect(dependencies.root).toContain('app.asar')
      expect(dependencies.exposesBuildPath).toBe(false)
      expect(dependencies.forbidden).toEqual([])
      expect(dependencies.yaml).toEqual({ version: '0.2.0-alpha.2' })
      expect(dependencies.updaterPath).toContain('app.asar')
      expect(dependencies.csvPath).toContain('app.asar')
      const results = await window.evaluate(async (folder) => {
        const desk = (globalThis as typeof globalThis & { desk: DeskApi }).desk
        return [
          await desk.setDataSource(folder),
          await desk.getWorkbookDelta(),
          // A second inspection proves the first one did not capture a baseline.
          await desk.getWorkbookDelta(),
          await desk.getUpdateState(),
        ]
      }, source)
      expect(results[0]).toMatchObject({ ok: true, data: { path: source } })
      expect(results[1]).toMatchObject({ ok: true, data: { status: 'no-baseline' } })
      expect(results[2]).toMatchObject({ ok: true, data: { status: 'no-baseline' } })
      expect(results[3]).toEqual({ ok: true, data: { status: 'idle', version: null } })
    } finally {
      await app.close()
    }
  } finally {
    rmSync(source, { recursive: true, force: true })
    removeUserDataDir(userDataDir)
  }
})
