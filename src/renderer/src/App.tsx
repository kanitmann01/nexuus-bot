import { type JSX, useState } from 'react'
import './styles.css'

const VIEWS = {
  desk: { label: 'Desk', hint: 'What needs you now' },
  inbox: { label: 'Inbox', hint: 'Messages and requests' },
  calendar: { label: 'Calendar', hint: 'Your day, read locally' },
  memory: { label: 'Memory', hint: 'What Nexuus knows about you' },
  settings: { label: 'Settings', hint: 'Local data and models' },
} as const

type ViewId = keyof typeof VIEWS

const VIEW_ORDER: readonly ViewId[] = ['desk', 'inbox', 'calendar', 'memory', 'settings']

export function App(): JSX.Element {
  const [active, setActive] = useState<ViewId>('desk')
  const view = VIEWS[active]

  return (
    <div className="shell">
      <aside className="rail">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <span className="brand-name">Nexuus</span>
        </div>

        <nav className="rail-nav" aria-label="Desk navigation">
          {VIEW_ORDER.map((id) => (
            <button
              key={id}
              type="button"
              className={id === active ? 'rail-item rail-item-active' : 'rail-item'}
              aria-current={id === active ? 'page' : undefined}
              onClick={() => setActive(id)}
            >
              {VIEWS[id].label}
            </button>
          ))}
        </nav>

        <p className="rail-foot">Local only. Nothing leaves this machine.</p>
      </aside>

      <main className="content">
        <header className="content-head">
          <div>
            <h1>{view.label}</h1>
            <p>{view.hint}</p>
          </div>
          <span className="status">Ready</span>
        </header>

        <section className="panel" aria-live="polite">
          <h2>{view.label} is yours to shape</h2>
          <p>
            This is the desk shell: a rail for the places you work and a content area for each one.
            Every feature lands here as its own view.
          </p>
        </section>
      </main>
    </div>
  )
}
