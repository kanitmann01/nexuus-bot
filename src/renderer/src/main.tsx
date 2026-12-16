import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { FirstRunGate } from './arrival-gate'
import { AuthGate } from './auth-gate'
import { applyTheme, storedTheme } from './theme'
import './index.css'

applyTheme(storedTheme())

const root = document.getElementById('root')
if (!root) {
  throw new Error('The renderer root element #root is missing from index.html')
}

createRoot(root).render(
  <StrictMode>
    <AuthGate>
      {(onLogout) => (
        <FirstRunGate>
          <App onLogout={onLogout} />
        </FirstRunGate>
      )}
    </AuthGate>
  </StrictMode>,
)
