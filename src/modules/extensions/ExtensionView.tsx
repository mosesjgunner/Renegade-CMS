/**
 * EXTENSION-PRO A07: the React half of the built-in view renderers.
 *
 * Renders a sanitized protocol-v1 view tree (see view-render.ts) with
 * React — text is escaped by construction, destinations and action
 * IDs were allowlist-checked at sanitize time, and no plugin code or
 * plugin-supplied markup ever executes. The same sanitized tree the
 * HTML renderer serializes is what this component draws, so the admin
 * preview, the account surface and the public theme all show the one
 * frozen rendering.
 */
import type { ReactNode } from 'react'

import type { SanitizedViewNode } from './view-render'

function formatPrice(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount)
  } catch {
    return `${amount.toFixed(2)} ${currency}`
  }
}

function FormField({ field }: { field: Record<string, unknown> }): ReactNode {
  const name = String(field.name)
  const label = typeof field.label === 'string' ? field.label : name
  const required = field.required === true
  const value = field.value
  let control: ReactNode
  switch (field.type) {
    case 'select':
      control = (
        <select
          name={name}
          required={required}
          defaultValue={typeof value === 'string' ? value : ''}
        >
          {(field.options as string[]).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      )
      break
    case 'radio':
      control = (field.options as string[]).map((option) => (
        <label key={option}>
          <input
            type="radio"
            name={name}
            value={option}
            defaultChecked={String(value ?? '') === option}
          />
          {option}
        </label>
      ))
      break
    case 'checkbox':
      control = (
        <input type="checkbox" name={name} required={required} defaultChecked={value === true} />
      )
      break
    case 'textarea':
      control = (
        <textarea
          name={name}
          required={required}
          defaultValue={typeof value === 'string' ? value : ''}
        />
      )
      break
    default:
      control = (
        <input
          type={String(field.type)}
          name={name}
          required={required}
          defaultValue={value !== undefined ? String(value) : undefined}
        />
      )
  }
  return (
    <label>
      {label}
      {control}
    </label>
  )
}

function OwnNode({ node }: { node: SanitizedViewNode }): ReactNode {
  const { props } = node
  switch (node.primitive) {
    case 'heading': {
      const level = Number.isInteger(props.level) ? (props.level as number) : 2
      const Tag = `h${Math.min(Math.max(level, 1), 6)}` as 'h2'
      return <Tag>{String(props.text)}</Tag>
    }
    case 'link':
      return <a href={String(props.href)}>{String(props.label)}</a>
    case 'action':
      return (
        <button type="button" data-extension-action={String(props.action)}>
          {String(props.label)}
        </button>
      )
    case 'error':
      return (
        <div role="alert" data-error-code={String(props.code)}>
          {String(props.message)}
        </div>
      )
    case 'progress':
      return <progress value={props.value as number} max={props.max as number} />
    case 'price':
      return (
        <span className="ext-price" data-currency={String(props.currency)}>
          {formatPrice(props.amount as number, String(props.currency))}
        </span>
      )
    case 'table':
      return (
        <table>
          <thead>
            <tr>
              {(props.columns as string[]).map((column, index) => (
                <th key={index}>{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(props.rows as string[][]).map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, cellIndex) => (
                  <td key={cellIndex}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )
    case 'form':
      return (
        <form
          data-extension-form
          data-submit-action={
            typeof props.submitAction === 'string' ? props.submitAction : undefined
          }
        >
          {(props.fields as Record<string, unknown>[]).map((field) => (
            <FormField key={String(field.name)} field={field} />
          ))}
        </form>
      )
  }
}

export function ExtensionView({ node }: { node: SanitizedViewNode }): ReactNode {
  return (
    <>
      <OwnNode node={node} />
      {node.children.length > 0 ? (
        <div className="ext-children">
          {node.children.map((child, index) => (
            <ExtensionView key={index} node={child} />
          ))}
        </div>
      ) : null}
    </>
  )
}

/**
 * The `extension.contribution` layout block. Three states, by design:
 *  - hydrated with a resolved view (the public pipeline and previews
 *    resolve before render): draw the view.
 *  - hydrated with a non-rendered resolution (missing / unmigratable /
 *    invalid): draw nothing — public surfaces omit the node, and the
 *    code was logged at resolution time.
 *  - never hydrated (the editor canvas): draw the safe fallback
 *    representation — a labelled placeholder naming the stable
 *    contribution ID, so the block stays visible and editable without
 *    pretending to be the real rendering.
 */
export function ExtensionContributionBlock({
  props,
}: {
  props: Record<string, unknown>
}): ReactNode {
  const resolvedView = props.resolvedView as SanitizedViewNode | undefined
  if (resolvedView) return <ExtensionView node={resolvedView} />
  if (typeof props.resolution === 'string') return null
  const contributionId =
    typeof props.contributionId === 'string' ? props.contributionId : 'unknown contribution'
  return (
    <section data-extension-contribution={contributionId}>
      <p>
        Extension contribution <code>{contributionId}</code> — its live rendering appears in preview
        and on the published page.
      </p>
    </section>
  )
}
