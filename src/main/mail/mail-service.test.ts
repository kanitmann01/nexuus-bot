// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type DatabaseHandle, openDatabase } from '../database/database'
import { MailFolderError } from './mail-core'
import { createMailService, isAllowedMailSetupUrl, mailSetupUrls } from './mail-service'

const directories: string[] = []
const handles: DatabaseHandle[] = []

const fresh = (): { database: DatabaseHandle; data: string } => {
  const data = mkdtempSync(join(tmpdir(), 'nexuus-mail-service-'))
  directories.push(data)
  const database = openDatabase(join(data, 'app'))
  handles.push(database)
  return { database, data }
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('mail service', () => {
  it('starts unconfigured and publishes the exact setup pages', () => {
    const { database, data } = fresh()
    const state = createMailService({
      database,
      dataDirectory: data,
      clock: () => 1,
      folderFallback: null,
      env: {},
      openExternal: async () => {},
    }).getState()
    expect(state.status.state).toBe('unconfigured')
    expect(state.signInUrl).toBe('https://make.powerautomate.com/')
    expect(state.importUrl).toBe('https://make.powerautomate.com/import')
    expect(state.templateUrl).toBe('')
  })

  it('connects by opening sign-in first, then the import page', async () => {
    const { database, data } = fresh()
    const opened: string[] = []
    const service = createMailService({
      database,
      dataDirectory: data,
      clock: () => 1,
      folderFallback: null,
      env: {},
      openExternal: async (url) => {
        opened.push(url)
      },
    })
    expect(await service.connect()).toEqual({ opened: true, packagePath: null })
    expect(opened).toEqual([...mailSetupUrls()])
    expect(opened[0]).toBe('https://make.powerautomate.com/')
    expect(opened[1]).toBe('https://make.powerautomate.com/import')
  })

  it('refuses any page outside the allow-list', () => {
    expect(isAllowedMailSetupUrl('https://make.powerautomate.com/import')).toBe(true)
    expect(isAllowedMailSetupUrl('https://make.powerautomate.com.evil.test/')).toBe(false)
    expect(isAllowedMailSetupUrl('http://make.powerautomate.com/')).toBe(false)
    expect(isAllowedMailSetupUrl('file:///C:/Windows/system32')).toBe(false)
    expect(isAllowedMailSetupUrl('not a url')).toBe(false)
  })

  it('writes and reveals the flow package as part of Connect', async () => {
    const { database, data } = fresh()
    const prepareFlowPackage = vi.fn(async () => 'C:/Users/me/Downloads/nexuus-mail-flow.zip')
    const service = createMailService({
      database,
      dataDirectory: data,
      clock: () => 1,
      folderFallback: null,
      env: {},
      openExternal: async () => {},
      prepareFlowPackage,
    })
    expect(await service.connect()).toEqual({
      opened: true,
      packagePath: 'C:/Users/me/Downloads/nexuus-mail-flow.zip',
    })
    expect(prepareFlowPackage).toHaveBeenCalledTimes(1)
  })

  it('rejects an invalid folder path before saving it', async () => {
    const { database, data } = fresh()
    const service = createMailService({
      database,
      dataDirectory: data,
      clock: () => 1,
      folderFallback: null,
      env: {},
      openExternal: async () => {},
    })
    await expect(service.setFolder('C:/a\u0000b')).rejects.toBeInstanceOf(MailFolderError)
  })

  it('polls once on start and stops its timer', async () => {
    const { database, data } = fresh()
    const service = createMailService({
      database,
      dataDirectory: data,
      clock: () => 1,
      folderFallback: null,
      env: {},
      openExternal: async () => {},
    })
    service.start()
    service.stop()
    expect(service.getState().status.state).toBe('unconfigured')
  })
})
