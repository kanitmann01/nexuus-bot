import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { FirstRunGate } from './arrival-gate'
import './index.css'

const root = document.getElementById('root')
if (!root) {
  throw new Error('The renderer root element #root is missing from index.html')
}

createRoot(root).render(
  <StrictMode>
    <FirstRunGate>
      <App />
    </FirstRunGate>
  </StrictMode>,
)
