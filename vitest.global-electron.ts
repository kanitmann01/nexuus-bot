import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

/** Resolve Electron once before Vitest workers start; its lazy installer is not concurrent-safe. */
export default function setupElectron(): void {
  if (process.platform === 'linux' && !process.env.DISPLAY) {
    const result = spawnSync('xvfb-run', ['--help'], { stdio: 'ignore' })
    if (result.error) {
      throw new Error('xvfb-run required on headless Linux; install xvfb', { cause: result.error })
    }
  }
  createRequire(import.meta.url)('electron')
}
