'use client'

import { useState } from 'react'
import { ConfirmDestructive, SaveStateIndicator } from './forms'

/** Local, discardable examples. This component does not call any API. */
export function DesignSystemDemos() {
  const [restored, setRestored] = useState(false)
  return (
    <>
      <section aria-labelledby="design-save-states">
        <h2 id="design-save-states">Interrupted saves</h2>
        <SaveStateIndicator
          state={{
            status: 'offline',
            attemptedAt: 0,
            message: 'Offline. Reconnect to save your changes.',
          }}
        />
        <SaveStateIndicator state={{ status: 'conflict', message: 'A newer version exists.' }} />
      </section>
      <section aria-labelledby="design-confirmation">
        <h2 id="design-confirmation">Review before deleting</h2>
        <p>Practice example only. No records are changed.</p>
        <ConfirmDestructive
          triggerLabel="Try delete confirmation"
          scope="Example redirect"
          consequence="Visitors would stop being redirected."
          confirmLabel="Confirm example delete"
          onConfirm={() => setRestored(false)}
          undo={{ label: 'Undo example delete', onUndo: () => setRestored(true) }}
        />
        {restored ? <p role="status">Example restored.</p> : null}
      </section>
    </>
  )
}
