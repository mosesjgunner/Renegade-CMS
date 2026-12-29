/**
 * EXTENSION-PRO A07: the built-in view renderers for protocol v1.
 *
 * Contributions are declarative view trees (A01 freeze §7): the host —
 * never the plugin — renders them, with exactly the eight frozen
 * primitives. This module is the rendering boundary: it sanitizes a
 * (possibly prop-bound) view tree against the frozen budgets and safety
 * rules, then renders the sanitized tree to deterministic HTML with
 * every text and attribute value escaped. Plugin code never runs here
 * and no markup a descriptor carries can reach the output unescaped.
 */
import {
  PROTOCOL_BUDGETS_V1,
  UI_PRIMITIVES_V1,
  UI_PRIMITIVE_REQUIRED_PROPS_V1,
  type UiPrimitiveV1,
  type ViewNodeV1,
} from './contract-v1'

export type ViewRenderIssue = { code: string; path: string; message: string }

export type SanitizedViewNode = {
  primitive: UiPrimitiveV1
  props: Record<string, unknown>
  children: readonly SanitizedViewNode[]
}

/** Text-bearing props are bounded well under the protocol message budget. */
const MAX_TEXT_LENGTH = 2_000
const MAX_CELL_LENGTH = 1_000
const MAX_TOTAL_NODES = 128
const MAX_CHILDREN = 64
const MAX_TABLE_COLUMNS = 16
const MAX_TABLE_ROWS = 100
const MAX_FORM_FIELDS = 32
const MAX_FIELD_OPTIONS = 32

export const VIEW_FORM_FIELD_TYPES_V1 = [
  'text',
  'email',
  'number',
  'date',
  'textarea',
  'select',
  'radio',
  'checkbox',
] as const
export type ViewFormFieldTypeV1 = (typeof VIEW_FORM_FIELD_TYPES_V1)[number]

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * Allowlisted link destinations (A01 freeze §7): host-relative paths and
 * https only. Protocol-relative URLs, plain http, script schemes and
 * data URLs can never become an href.
 */
export function isAllowlistedHref(href: string): boolean {
  if (href.startsWith('#')) return href.length > 1
  if (href.startsWith('/')) return !href.startsWith('//')
  return href.startsWith('https://')
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

type SanitizeState = { nodes: number }

function sanitizeNode(
  node: unknown,
  path: string,
  depth: number,
  declaredActions: ReadonlySet<string> | undefined,
  issues: ViewRenderIssue[],
  state: SanitizeState,
): SanitizedViewNode | null {
  if (depth > PROTOCOL_BUDGETS_V1.maxViewDepth) {
    issues.push({
      code: 'descriptor.oversized',
      path,
      message: `view tree exceeds depth ${PROTOCOL_BUDGETS_V1.maxViewDepth}`,
    })
    return null
  }
  state.nodes += 1
  if (state.nodes > MAX_TOTAL_NODES) {
    issues.push({
      code: 'descriptor.oversized',
      path,
      message: `view tree exceeds ${MAX_TOTAL_NODES} nodes`,
    })
    return null
  }
  if (!isRecord(node) || typeof node.primitive !== 'string' || !isRecord(node.props)) {
    issues.push({
      code: 'descriptor.malformed',
      path,
      message: 'a view node needs a primitive and a props object',
    })
    return null
  }
  if (!(UI_PRIMITIVES_V1 as readonly string[]).includes(node.primitive)) {
    issues.push({
      code: 'descriptor.malformed',
      path,
      message: `unknown UI primitive ${JSON.stringify(node.primitive)}`,
    })
    return null
  }
  const primitive = node.primitive as UiPrimitiveV1
  const props: Record<string, unknown> = { ...node.props }
  for (const required of UI_PRIMITIVE_REQUIRED_PROPS_V1[primitive]) {
    if (!(required in props))
      issues.push({
        code: 'descriptor.malformed',
        path: `${path}.props`,
        message: `${primitive} view requires prop ${JSON.stringify(required)}`,
      })
  }

  const textProp = (name: string, max = MAX_TEXT_LENGTH): string | null => {
    const value = props[name]
    if (typeof value !== 'string') {
      issues.push({
        code: 'descriptor.malformed',
        path: `${path}.props.${name}`,
        message: `${primitive} prop ${JSON.stringify(name)} must be text`,
      })
      return null
    }
    if (value.length > max) {
      issues.push({
        code: 'descriptor.oversized',
        path: `${path}.props.${name}`,
        message: `${primitive} prop ${JSON.stringify(name)} exceeds ${max} characters`,
      })
      return null
    }
    return value
  }

  switch (primitive) {
    case 'heading': {
      textProp('text')
      if (props.level !== undefined) {
        if (
          !Number.isInteger(props.level) ||
          (props.level as number) < 1 ||
          (props.level as number) > 6
        )
          issues.push({
            code: 'descriptor.malformed',
            path: `${path}.props.level`,
            message: 'heading level must be an integer between 1 and 6',
          })
      }
      break
    }
    case 'link': {
      const href = textProp('href', MAX_TEXT_LENGTH)
      textProp('label')
      if (href !== null && !isAllowlistedHref(href))
        issues.push({
          code: 'descriptor.malformed',
          path: `${path}.props.href`,
          message: `link destination is not allowlisted: ${JSON.stringify(href)}`,
        })
      break
    }
    case 'action': {
      const action = textProp('action', PROTOCOL_BUDGETS_V1.maxIdLength)
      textProp('label')
      if (action !== null && declaredActions && !declaredActions.has(action))
        issues.push({
          code: 'descriptor.undeclared_command',
          path: `${path}.props.action`,
          message: `view references undeclared command ${JSON.stringify(action)}`,
        })
      break
    }
    case 'error': {
      textProp('code', PROTOCOL_BUDGETS_V1.maxIdLength)
      textProp('message')
      break
    }
    case 'progress': {
      const { value, max } = props
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        typeof max !== 'number' ||
        !Number.isFinite(max) ||
        max <= 0
      ) {
        issues.push({
          code: 'descriptor.malformed',
          path: `${path}.props`,
          message: 'progress requires finite numeric value and a positive max',
        })
      } else {
        props.value = Math.min(Math.max(value, 0), max)
      }
      break
    }
    case 'price': {
      const { amount, currency } = props
      if (typeof amount !== 'number' || !Number.isFinite(amount))
        issues.push({
          code: 'descriptor.malformed',
          path: `${path}.props.amount`,
          message: 'price amount must be a finite number',
        })
      if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency))
        issues.push({
          code: 'descriptor.malformed',
          path: `${path}.props.currency`,
          message: 'price currency must be an ISO 4217 code',
        })
      break
    }
    case 'table': {
      const { columns, rows } = props
      if (
        !Array.isArray(columns) ||
        columns.length > MAX_TABLE_COLUMNS ||
        columns.some((column) => typeof column !== 'string' || column.length > MAX_CELL_LENGTH)
      ) {
        issues.push({
          code: 'descriptor.malformed',
          path: `${path}.props.columns`,
          message: `table columns must be at most ${MAX_TABLE_COLUMNS} text values`,
        })
        break
      }
      if (!Array.isArray(rows) || rows.length > MAX_TABLE_ROWS) {
        issues.push({
          code: 'descriptor.malformed',
          path: `${path}.props.rows`,
          message: `table rows must be an array of at most ${MAX_TABLE_ROWS} rows`,
        })
        break
      }
      const sanitizedRows: string[][] = []
      let rowsOk = true
      rows.forEach((row, rowIndex) => {
        if (!Array.isArray(row) || row.length > MAX_TABLE_COLUMNS) {
          issues.push({
            code: 'descriptor.malformed',
            path: `${path}.props.rows[${rowIndex}]`,
            message: 'table row must be an array of cells',
          })
          rowsOk = false
          return
        }
        const cells: string[] = []
        for (const cell of row) {
          if (cell === null || cell === undefined) cells.push('')
          else if (typeof cell === 'string') {
            if (cell.length > MAX_CELL_LENGTH) {
              issues.push({
                code: 'descriptor.oversized',
                path: `${path}.props.rows[${rowIndex}]`,
                message: `table cell exceeds ${MAX_CELL_LENGTH} characters`,
              })
              rowsOk = false
            }
            cells.push(cell)
          } else if (typeof cell === 'number' || typeof cell === 'boolean') cells.push(String(cell))
          else {
            issues.push({
              code: 'descriptor.malformed',
              path: `${path}.props.rows[${rowIndex}]`,
              message: 'table cells must be text, numbers, booleans or null',
            })
            rowsOk = false
          }
        }
        sanitizedRows.push(cells)
      })
      if (rowsOk) props.rows = sanitizedRows
      break
    }
    case 'form': {
      const fields = props.fields
      if (!Array.isArray(fields) || fields.length === 0 || fields.length > MAX_FORM_FIELDS) {
        issues.push({
          code: 'descriptor.malformed',
          path: `${path}.props.fields`,
          message: `form requires between 1 and ${MAX_FORM_FIELDS} fields`,
        })
        break
      }
      const sanitizedFields: Record<string, unknown>[] = []
      let fieldsOk = true
      fields.forEach((field, index) => {
        const fieldPath = `${path}.props.fields[${index}]`
        if (
          !isRecord(field) ||
          typeof field.name !== 'string' ||
          !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(field.name)
        ) {
          issues.push({
            code: 'descriptor.malformed',
            path: fieldPath,
            message: 'form field needs a valid name',
          })
          fieldsOk = false
          return
        }
        if (
          typeof field.type !== 'string' ||
          !(VIEW_FORM_FIELD_TYPES_V1 as readonly string[]).includes(field.type)
        ) {
          issues.push({
            code: 'descriptor.malformed',
            path: fieldPath,
            message: `form field type must be one of ${VIEW_FORM_FIELD_TYPES_V1.join(', ')}`,
          })
          fieldsOk = false
          return
        }
        const clean: Record<string, unknown> = { name: field.name, type: field.type }
        if (field.label !== undefined) {
          if (typeof field.label !== 'string' || field.label.length > MAX_CELL_LENGTH) {
            issues.push({
              code: 'descriptor.malformed',
              path: fieldPath,
              message: 'form field label must be bounded text',
            })
            fieldsOk = false
            return
          }
          clean.label = field.label
        }
        if (field.required !== undefined) {
          if (typeof field.required !== 'boolean') {
            issues.push({
              code: 'descriptor.malformed',
              path: fieldPath,
              message: 'form field required must be boolean',
            })
            fieldsOk = false
            return
          }
          clean.required = field.required
        }
        if (field.type === 'select' || field.type === 'radio') {
          if (
            !Array.isArray(field.options) ||
            field.options.length === 0 ||
            field.options.length > MAX_FIELD_OPTIONS ||
            field.options.some(
              (option) => typeof option !== 'string' || option.length > MAX_CELL_LENGTH,
            )
          ) {
            issues.push({
              code: 'descriptor.malformed',
              path: fieldPath,
              message: 'select and radio fields require a bounded options list',
            })
            fieldsOk = false
            return
          }
          clean.options = [...(field.options as string[])]
        }
        if (field.value !== undefined) {
          if (
            typeof field.value !== 'string' &&
            typeof field.value !== 'number' &&
            typeof field.value !== 'boolean'
          ) {
            issues.push({
              code: 'descriptor.malformed',
              path: fieldPath,
              message: 'form field value must be a scalar',
            })
            fieldsOk = false
            return
          }
          clean.value = field.value
        }
        sanitizedFields.push(clean)
      })
      if (fieldsOk) props.fields = sanitizedFields
      if (props.submitAction !== undefined) {
        const submit = textProp('submitAction', PROTOCOL_BUDGETS_V1.maxIdLength)
        if (submit !== null && declaredActions && !declaredActions.has(submit))
          issues.push({
            code: 'descriptor.undeclared_command',
            path: `${path}.props.submitAction`,
            message: `form references undeclared command ${JSON.stringify(submit)}`,
          })
      }
      break
    }
  }

  let children: SanitizedViewNode[] = []
  if (node.children !== undefined) {
    if (!Array.isArray(node.children)) {
      issues.push({
        code: 'descriptor.malformed',
        path: `${path}.children`,
        message: 'children must be an array of view nodes',
      })
    } else if (node.children.length > MAX_CHILDREN) {
      issues.push({
        code: 'descriptor.oversized',
        path: `${path}.children`,
        message: `a view node may carry at most ${MAX_CHILDREN} children`,
      })
    } else {
      children = node.children
        .map((child, index) =>
          sanitizeNode(
            child,
            `${path}.children[${index}]`,
            depth + 1,
            declaredActions,
            issues,
            state,
          ),
        )
        .filter((child): child is SanitizedViewNode => child !== null)
    }
  }

  if (issues.length > 0) return null
  return { primitive, props, children }
}

/**
 * Validate and normalize a view tree for rendering. Sanitization runs at
 * render time — not only at descriptor validation — because stored
 * instance props are merged into the tree first (see bindStoredProps),
 * and stored props are operator data, not reviewed descriptor data.
 */
export function sanitizeViewNodeV1(
  node: unknown,
  options: { declaredActions?: ReadonlySet<string> } = {},
): { ok: true; node: SanitizedViewNode } | { ok: false; issues: readonly ViewRenderIssue[] } {
  const issues: ViewRenderIssue[] = []
  const sanitized = sanitizeNode(node, '$', 1, options.declaredActions, issues, { nodes: 0 })
  if (!sanitized || issues.length > 0) return { ok: false, issues }
  return { ok: true, node: sanitized }
}

/**
 * Stored instance props parameterize a contribution's view: they merge
 * into the root node's props, stored values winning. Keys the view does
 * not declare ride along untouched in the merged props (renderers read
 * only their own props) — and, more importantly, in the stored record
 * itself, which is never rewritten by rendering.
 */
export function bindStoredProps(view: ViewNodeV1, props: Record<string, unknown>): ViewNodeV1 {
  return { ...view, props: { ...view.props, ...props } }
}

/**
 * Form views take their field values from the stored instance props by
 * field name: a stored `{ strictness: 'strict' }` renders the select
 * with that option selected. Values already declared on the field win
 * only when the stored props do not name the field.
 */
export function bindFormValues(view: ViewNodeV1, props: Record<string, unknown>): ViewNodeV1 {
  if (view.primitive !== 'form' || !Array.isArray(view.props.fields)) return view
  const fields = (view.props.fields as unknown[]).map((field) => {
    if (!isRecord(field) || typeof field.name !== 'string') return field
    if (!(field.name in props)) return field
    return { ...field, value: props[field.name] }
  })
  return { ...view, props: { ...view.props, fields } }
}

function formatPrice(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount)
  } catch {
    return `${amount.toFixed(2)} ${currency}`
  }
}

function renderFormField(field: Record<string, unknown>): string {
  const name = escapeHtml(String(field.name))
  const label = typeof field.label === 'string' ? field.label : String(field.name)
  const required = field.required === true ? ' required' : ''
  const value = field.value
  let control: string
  switch (field.type) {
    case 'select': {
      const options = (field.options as string[])
        .map(
          (option) =>
            `<option value="${escapeHtml(option)}"${String(value ?? '') === option ? ' selected' : ''}>${escapeHtml(option)}</option>`,
        )
        .join('')
      control = `<select name="${name}"${required}>${options}</select>`
      break
    }
    case 'radio': {
      control = (field.options as string[])
        .map(
          (option) =>
            `<label><input type="radio" name="${name}" value="${escapeHtml(option)}"${String(value ?? '') === option ? ' checked' : ''}/>${escapeHtml(option)}</label>`,
        )
        .join('')
      break
    }
    case 'checkbox':
      control = `<input type="checkbox" name="${name}"${value === true ? ' checked' : ''}${required}/>`
      break
    case 'textarea':
      control = `<textarea name="${name}"${required}>${escapeHtml(typeof value === 'string' ? value : '')}</textarea>`
      break
    default:
      control = `<input type="${escapeHtml(String(field.type))}" name="${name}"${value !== undefined ? ` value="${escapeHtml(String(value))}"` : ''}${required}/>`
  }
  return `<label>${escapeHtml(label)}${control}</label>`
}

function renderOwn(node: SanitizedViewNode): string {
  const { props } = node
  switch (node.primitive) {
    case 'heading': {
      const level = Number.isInteger(props.level) ? (props.level as number) : 2
      return `<h${level}>${escapeHtml(String(props.text))}</h${level}>`
    }
    case 'link':
      return `<a href="${escapeHtml(String(props.href))}">${escapeHtml(String(props.label))}</a>`
    case 'action':
      return `<button type="button" data-extension-action="${escapeHtml(String(props.action))}">${escapeHtml(String(props.label))}</button>`
    case 'error':
      return `<div role="alert" data-error-code="${escapeHtml(String(props.code))}">${escapeHtml(String(props.message))}</div>`
    case 'progress':
      return `<progress value="${escapeHtml(String(props.value))}" max="${escapeHtml(String(props.max))}"></progress>`
    case 'price':
      return `<span class="ext-price" data-currency="${escapeHtml(String(props.currency))}">${escapeHtml(formatPrice(props.amount as number, String(props.currency)))}</span>`
    case 'table': {
      const head = (props.columns as string[])
        .map((column) => `<th>${escapeHtml(column)}</th>`)
        .join('')
      const body = (props.rows as string[][])
        .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`)
        .join('')
      return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
    }
    case 'form': {
      const fields = (props.fields as Record<string, unknown>[]).map(renderFormField).join('')
      const submit =
        typeof props.submitAction === 'string'
          ? ` data-submit-action="${escapeHtml(props.submitAction)}"`
          : ''
      return `<form data-extension-form${submit}>${fields}</form>`
    }
  }
}

/** Render a sanitized view tree to deterministic, fully escaped HTML. */
export function renderViewNodeHtml(node: SanitizedViewNode): string {
  const own = renderOwn(node)
  if (node.children.length === 0) return own
  const children = node.children.map(renderViewNodeHtml).join('')
  return `${own}<div class="ext-children">${children}</div>`
}
