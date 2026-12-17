import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import type { Plugin } from 'vite'

// React Fast Refresh injects an inline preamble in dev, so the dev server needs
// 'unsafe-inline' for scripts. The built renderer keeps the strict policy.
const contentSecurityPolicy = (): Plugin => {
  let isDev = false
  return {
    name: 'nexuus:content-security-policy',
    configResolved(config) {
      isDev = config.command === 'serve'
    },
    transformIndexHtml() {
      const directives = [
        "default-src 'self'",
        isDev ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
      ]
      return [
        {
          tag: 'meta',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: directives.join('; '),
          },
          injectTo: 'head-prepend',
        },
      ]
    },
  }
}

export default defineConfig({
  main: {
    // Worker module comments include the absolute path of the build account.
    // Disable Rolldown's debug labels, not the code or its licence notices.
    build: { rolldownOptions: { experimental: { attachDebugInfo: 'none' } } },
    plugins: [externalizeDepsPlugin()],
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
  },
  renderer: {
    plugins: [react(), tailwindcss(), contentSecurityPolicy()],
  },
})
