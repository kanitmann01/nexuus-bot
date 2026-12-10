import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach } from 'vitest'
import { resetFaceStore } from './face/store'

// The 1s default is too tight for a loaded CI runner: an immediately mocked IPC
// call once took 1015ms under jsdom (PR #184 check job). This is a wait ceiling,
// not a product deadline, so a slow machine gets room without hiding a hang.
configure({ asyncUtilTimeout: 3_000 })

// Unmount first (cleanup releases any open claim), then empty the module-level face store so a
// claim or a done-hold timer from one test cannot show up in the next.
afterEach(() => {
  cleanup()
  resetFaceStore()
})
