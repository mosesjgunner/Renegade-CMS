import type {
  BlockStyleOverrides,
  ComponentDefinition,
  StyleProperty,
} from '../public/page-builder'
import {
  STYLE_BREAKPOINTS,
  STYLE_STATES,
  resetBlockStyle,
  styleableProperties,
  withStyleOverride,
  type StyleGroup,
} from './style-engine'

const GROUP_LABELS: Record<StyleGroup, string> = {
  mobile: 'Mobile',
  tablet: 'Tablet',
  desktop: 'Desktop',
  hover: 'Hover',
  'focus-visible': 'Focus',
  active: 'Active',
  disabled: 'Disabled',
}
const PROPERTY_LABELS: Record<StyleProperty, string> = {
  background: 'Background',
  spacing: 'Spacing',
  alignment: 'Alignment',
  width: 'Width',
  emphasis: 'Emphasis',
}

function groupValue(
  style: BlockStyleOverrides | undefined,
  group: StyleGroup,
  property: StyleProperty,
): string {
  const map = (STYLE_BREAKPOINTS as readonly string[]).includes(group)
    ? style?.breakpoints?.[group as keyof NonNullable<BlockStyleOverrides['breakpoints']>]
    : style?.states?.[group as keyof NonNullable<BlockStyleOverrides['states']>]
  return map?.[property] ?? ''
}

/**
 * The shared style inspector (SITE-02 PX-02): per-component editing of
 * the revision-R1 style overrides inside the existing Puck editor, as
 * the `__style` custom field. One select per property per breakpoint /
 * state group; "Inherit" is the absence of an override, and the reset
 * buttons restore inheritance per group or in full — the engine's
 * reset semantics, never a hard-coded fallback value. Only properties
 * the component itself declares are offered.
 */
export function StyleInspector({
  definition,
  value,
  onChange,
}: {
  definition: ComponentDefinition
  value?: BlockStyleOverrides
  onChange: (value: BlockStyleOverrides | undefined) => void
}) {
  const properties = styleableProperties(definition)
  if (properties.length === 0) return null
  const groups: StyleGroup[] = [...STYLE_BREAKPOINTS, ...STYLE_STATES]
  const optionsFor = (property: StyleProperty): string[] => {
    const field = definition.fields[property]
    return field && 'options' in field ? [...field.options] : []
  }
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {groups.map((group) => (
        <fieldset
          key={group}
          aria-label={`${GROUP_LABELS[group]} styles`}
          style={{ display: 'grid', gap: 6 }}
        >
          <legend>{GROUP_LABELS[group]}</legend>
          {properties.map((property) => (
            <label key={property} style={{ display: 'grid', gap: 2 }}>
              {PROPERTY_LABELS[property]}
              <select
                aria-label={`${GROUP_LABELS[group]} ${PROPERTY_LABELS[property]}`}
                value={groupValue(value, group, property)}
                onChange={(event) => {
                  const next = event.target.value
                  onChange(
                    next === ''
                      ? resetBlockStyle(value, { scope: 'property', group, property })
                      : withStyleOverride(value, group, property, next),
                  )
                }}
              >
                <option value="">Inherit</option>
                {optionsFor(property).map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <button
            type="button"
            onClick={() => onChange(resetBlockStyle(value, { scope: 'group', group }))}
          >
            Reset {GROUP_LABELS[group]} styles
          </button>
        </fieldset>
      ))}
      <button type="button" onClick={() => onChange(resetBlockStyle(value, { scope: 'all' }))}>
        Reset all styles
      </button>
    </div>
  )
}
