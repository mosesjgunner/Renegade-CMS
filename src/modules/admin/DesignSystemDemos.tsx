'use client'

import { useState } from 'react'
import { ConfirmDestructive, SaveStateIndicator, SurfaceStatePanel } from './forms'

/** Local, discardable examples. This component does not call any API. */
export function DesignSystemDemos() {
  const [restored, setRestored] = useState(false)
  const [retries, setRetries] = useState(0)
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
      <section aria-labelledby="design-surface-states">
        <h2 id="design-surface-states">Surface states (UX2-02 kit)</h2>
        <p>
          Local fixtures for the shared actionable state panel. The retry buttons here only update
          this example counter — real surfaces wire retry to their actual refetch or action.
        </p>
        <p role="status">Example retries tried: {retries}</p>
        <SurfaceStatePanel kind="loading" message="Loading the example list…" />
        <SurfaceStatePanel
          kind="empty"
          message="No examples yet. Create the first one to see it here."
          actionHref="/admin/design-system"
          actionLabel="Back to the design system"
        />
        <SurfaceStatePanel
          kind="not-configured"
          message="This example capability is not set up yet. Finish setup before using it."
          actionHref="/admin/design-system"
          actionLabel="Open setup"
        />
        <SurfaceStatePanel
          kind="access-denied"
          message="Your session has ended, so this example cannot be shown."
          requiresSignIn
        />
        <SurfaceStatePanel
          kind="access-denied"
          message="This example is limited to site administrators."
        />
        <SurfaceStatePanel
          kind="unavailable"
          message="The example service did not answer. Your saved work is unchanged."
          onRetry={() => setRetries((count) => count + 1)}
          retryLabel="Retry the example load"
        />
        <SurfaceStatePanel
          kind="stale"
          message="This example was loaded a while ago and may have changed since."
          onRetry={() => setRetries((count) => count + 1)}
          retryLabel="Reload the example"
        />
        <SurfaceStatePanel
          kind="partial-success"
          message="2 of 3 example items updated. The one that failed is still in its previous state."
          onRetry={() => setRetries((count) => count + 1)}
          retryLabel="Retry the failed item"
        />
        <SurfaceStatePanel
          kind="error"
          message="The example list could not be loaded. Nothing was changed."
          onRetry={() => setRetries((count) => count + 1)}
          retryLabel="Retry loading the example list"
        />
        <SaveStateIndicator state={{ status: 'dirty' }} />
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
