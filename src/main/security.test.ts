// @vitest-environment node
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { isAllowedNavigationTarget, isHttpUrl } from './security'

const appFileUrl = pathToFileURL('C:/app/out/renderer/index.html').toString()
const devServerUrl = 'http://localhost:5173'

describe('isHttpUrl', () => {
  it.each(['https://example.com', 'http://localhost:5173/desk'])('accepts %s', (url) => {
    expect(isHttpUrl(url)).toBe(true)
  })

  it.each([
    'file:///C:/Windows/System32/calc.exe',
    'javascript:alert(1)',
    'mailto:someone@example.com',
    'not a url',
  ])('rejects %s', (url) => {
    expect(isHttpUrl(url)).toBe(false)
  })
})

describe('isAllowedNavigationTarget', () => {
  const targets = { devServerUrl, appFileUrl } as const

  it('allows the built app file', () => {
    expect(isAllowedNavigationTarget(appFileUrl, targets)).toBe(true)
  })

  it('allows pages on the dev server origin', () => {
    expect(isAllowedNavigationTarget(`${devServerUrl}/src/index.html`, targets)).toBe(true)
  })

  it('rejects another local file', () => {
    const otherFile = pathToFileURL('C:/Users/someone/secrets.txt').toString()
    expect(isAllowedNavigationTarget(otherFile, targets)).toBe(false)
  })

  it('rejects external and script URLs', () => {
    expect(isAllowedNavigationTarget('https://example.com', targets)).toBe(false)
    expect(isAllowedNavigationTarget('javascript:alert(1)', targets)).toBe(false)
  })

  it('allows only the app file when no dev server is running', () => {
    const production = { devServerUrl: undefined, appFileUrl } as const
    expect(isAllowedNavigationTarget(appFileUrl, production)).toBe(true)
    expect(isAllowedNavigationTarget('https://example.com', production)).toBe(false)
  })
})
