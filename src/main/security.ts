const HTTP_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:'])

/** True for well-formed http(s) URLs - the only links the app hands to the OS browser. */
export const isHttpUrl = (url: string): boolean => {
  if (!URL.canParse(url)) {
    return false
  }
  return HTTP_PROTOCOLS.has(new URL(url).protocol)
}

export interface NavigationTargets {
  readonly devServerUrl: string | undefined
  readonly appFileUrl: string
}

/**
 * Navigation is allowed only to the renderer the app itself loaded: the exact
 * built index.html file, or any page on the Vite dev server's origin.
 */
export const isAllowedNavigationTarget = (url: string, targets: NavigationTargets): boolean => {
  if (url === targets.appFileUrl) {
    return true
  }

  const { devServerUrl } = targets
  if (!devServerUrl || !URL.canParse(url) || !URL.canParse(devServerUrl)) {
    return false
  }
  return new URL(url).origin === new URL(devServerUrl).origin
}
