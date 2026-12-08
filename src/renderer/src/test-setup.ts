import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'
import { resetFaceStore } from './face/store'

// Unmount first (cleanup releases any open claim), then empty the module-level face store so a
// claim or a done-hold timer from one test cannot show up in the next.
afterEach(() => {
  cleanup()
  resetFaceStore()
})
