// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { isInstallTargetSupported } from './install-target'

const dirs: string[] = []
const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), 'nexuus-install-target-'))
  dirs.push(root)
  const resourcesPath = join(root, 'resources')
  const execPath = join(root, 'nexuus')
  mkdirSync(resourcesPath)
  writeFileSync(execPath, '')
  return { root, resourcesPath, execPath, isPackaged: true, env: {} }
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it('refuses a Windows portable directory and recognizes an exact installed NSIS marker', () => {
  const f = fixture()
  const win = { ...f, platform: 'win32' as const }
  writeFileSync(join(f.root, 'Uninstall Nexuus Bot.exe'), '')
  expect(isInstallTargetSupported(win)).toBe(false)
  const marker = join(f.resourcesPath, 'nexuus-updater-target')
  writeFileSync(marker, 'unknown')
  expect(isInstallTargetSupported(win)).toBe(false)
  writeFileSync(marker, 'nexuus-nsis-v1')
  expect(isInstallTargetSupported(win)).toBe(true)
  expect(isInstallTargetSupported({ ...win, isPackaged: false })).toBe(false)
  expect(isInstallTargetSupported({ ...win, env: { PORTABLE_EXECUTABLE_FILE: 'synthetic' } })).toBe(
    false,
  )
  expect(isInstallTargetSupported({ ...win, platform: 'darwin' })).toBe(false)
})

it('refuses symlink and over-size target markers', () => {
  const f = fixture()
  const win = { ...f, platform: 'win32' as const }
  const other = join(f.root, 'other')
  writeFileSync(other, 'nexuus-nsis-v1')
  const marker = join(f.resourcesPath, 'nexuus-updater-target')
  if (process.platform !== 'win32') {
    symlinkSync(other, marker)
    expect(isInstallTargetSupported(win)).toBe(false)
    rmSync(marker)
  }
  writeFileSync(marker, 'nexuus-nsis-v1'.padEnd(60_000))
  expect(isInstallTargetSupported(win)).toBe(false)
})

it('uses the builder-produced Debian target marker, not arbitrary package names', () => {
  const f = fixture()
  const linux = { ...f, platform: 'linux' as const }
  expect(isInstallTargetSupported(linux)).toBe(false)
  writeFileSync(join(f.resourcesPath, 'package-type'), 'unknown')
  expect(isInstallTargetSupported(linux)).toBe(false)
  writeFileSync(join(f.resourcesPath, 'package-type'), 'deb\n')
  expect(isInstallTargetSupported(linux)).toBe(true)
})

it('does not confuse inherited APPIMAGE with a launch inside that payload mount', () => {
  const f = fixture()
  const other = fixture()
  const linux = { ...f, platform: 'linux' as const }
  const path = join(other.root, 'fixture.AppImage')
  const env = { APPIMAGE: path, APPDIR: f.root }
  writeFileSync(path, 'not an AppImage')
  expect(isInstallTargetSupported({ ...linux, env })).toBe(false)
  writeFileSync(path, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0, 0x41, 0x49, 2]))
  expect(isInstallTargetSupported({ ...linux, env: { APPIMAGE: path } })).toBe(false)
  expect(isInstallTargetSupported({ ...linux, env: { ...env, APPDIR: other.root } })).toBe(false)
  expect(isInstallTargetSupported({ ...linux, env })).toBe(true)
})
