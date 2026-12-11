import {
  INTERACTION_ACTIONS,
  INTERACTION_DURATIONS,
  INTERACTION_TRIGGERS,
  MAX_INTERACTIONS_PER_BLOCK,
  type BlockInteraction,
} from '../public/page-builder'
import { INTERACTION_RECIPES } from './interaction-engine'

const TRIGGER_LABELS: Record<string, string> = {
  load: 'When the page loads',
  'viewport-enter': 'When scrolled into view',
  click: 'When clicked',
  focus: 'When focused',
  hover: 'While hovered or focused',
  'scroll-progress': 'With page scroll progress',
}
const ACTION_LABELS: Record<string, string> = {
  show: 'Show',
  hide: 'Hide',
  toggle: 'Toggle visibility',
  animate: 'Animate',
  'scroll-to-anchor': 'Scroll to',
  'open-overlay': 'Open as overlay',
}

/**
 * The visual controls for revision-R1 interaction declarations
 * (SITE-02 PX-06), surfaced in the Puck editor as the `__interactions`
 * custom field — the interaction sibling of the StyleInspector.
 *
 * Every control is a closed select over the exact vocabularies
 * `validateLayout` enforces (imported from page-builder, one source
 * of truth): trigger, action, target ('self' or another block in the
 * same layout — the caller supplies the layout's block ids), recipe
 * (the engine's registry; "Default" omits the key), and duration (the
 * motion token scale; "Default" omits the key). The list is capped at
 * MAX_INTERACTIONS_PER_BLOCK in the UI just as the validator caps it
 * in data. Removing every row calls onChange(undefined) — absence is
 * the cleared state, mirroring the style overrides' reset semantics.
 * The canvas never executes these declarations (click/hover triggers
 * would fight Puck's own selection); the builder preview and the
 * public page execute them through the PX-06 runtime.
 */
export function InteractionsInspector({
  value,
  onChange,
  targets,
}: {
  value?: readonly BlockInteraction[]
  onChange: (value: readonly BlockInteraction[] | undefined) => void
  targets: readonly string[]
}) {
  const declarations = value ?? []
  const emit = (next: BlockInteraction[]) => onChange(next.length > 0 ? next : undefined)
  const update = (index: number, patch: Partial<BlockInteraction>) =>
    emit(
      declarations.map((entry, i) => {
        if (i !== index) return entry
        // An undefined patch value removes the key — absence is the
        // vocabulary's "unset" state, never an explicit undefined.
        const next: Record<string, unknown> = { ...entry, ...patch }
        for (const [key, patchValue] of Object.entries(patch))
          if (patchValue === undefined) delete next[key]
        return next as unknown as BlockInteraction
      }),
    )
  const targetOptions = ['self', ...targets]
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {declarations.map((declaration, index) => (
        <fieldset
          key={index}
          aria-label={`Interaction ${index + 1}`}
          style={{ display: 'grid', gap: 6 }}
        >
          <legend>Interaction {index + 1}</legend>
          <label style={{ display: 'grid', gap: 2 }}>
            Trigger
            <select
              aria-label={`Interaction ${index + 1} trigger`}
              value={declaration.trigger}
              onChange={(event) =>
                update(index, { trigger: event.target.value as BlockInteraction['trigger'] })
              }
            >
              {INTERACTION_TRIGGERS.map((trigger) => (
                <option key={trigger} value={trigger}>
                  {TRIGGER_LABELS[trigger] ?? trigger}
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'grid', gap: 2 }}>
            Action
            <select
              aria-label={`Interaction ${index + 1} action`}
              value={declaration.action}
              onChange={(event) =>
                update(index, { action: event.target.value as BlockInteraction['action'] })
              }
            >
              {INTERACTION_ACTIONS.map((action) => (
                <option key={action} value={action}>
                  {ACTION_LABELS[action] ?? action}
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'grid', gap: 2 }}>
            Target
            <select
              aria-label={`Interaction ${index + 1} target`}
              value={declaration.target}
              onChange={(event) => update(index, { target: event.target.value })}
            >
              {targetOptions.map((target) => (
                <option key={target} value={target}>
                  {target === 'self' ? 'This block' : target}
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'grid', gap: 2 }}>
            Motion recipe
            <select
              aria-label={`Interaction ${index + 1} motion recipe`}
              value={declaration.recipe ?? ''}
              onChange={(event) =>
                update(index, {
                  recipe: event.target.value === '' ? undefined : event.target.value,
                })
              }
            >
              <option value="">Default</option>
              {Object.entries(INTERACTION_RECIPES).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'grid', gap: 2 }}>
            Duration
            <select
              aria-label={`Interaction ${index + 1} duration`}
              value={declaration.duration ?? ''}
              onChange={(event) =>
                update(index, {
                  duration:
                    event.target.value === ''
                      ? undefined
                      : (event.target.value as BlockInteraction['duration']),
                })
              }
            >
              <option value="">Default</option>
              {INTERACTION_DURATIONS.map((duration) => (
                <option key={duration} value={duration}>
                  {duration}
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={() => emit(declarations.filter((_, i) => i !== index))}>
            Remove interaction {index + 1}
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        disabled={declarations.length >= MAX_INTERACTIONS_PER_BLOCK}
        onClick={() =>
          emit([...declarations, { trigger: 'viewport-enter', action: 'animate', target: 'self' }])
        }
      >
        Add interaction
      </button>
      {declarations.length >= MAX_INTERACTIONS_PER_BLOCK ? (
        <p>At most {MAX_INTERACTIONS_PER_BLOCK} interactions per block.</p>
      ) : null}
    </div>
  )
}
