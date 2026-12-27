import type { Payload } from 'payload'
import type { PageLayout } from '../public/page-builder'
import { resolveTheme } from './registry'

const relationId = (value: unknown) =>
  typeof value === 'string' ? value : String((value as { id?: unknown } | undefined)?.id ?? '')

/** Canonical native draft save boundary. New proposal paths use the same checks
 * as the builder; provider output cannot select arbitrary records or URLs. */
export async function assertCanonicalLayoutReferences(
  payload: Payload,
  layout: PageLayout,
  existingSite: string,
) {
  const theme = resolveTheme(layout.themeId)
  for (const block of layout.blocks) {
    const definition = theme.componentRegistry[block.component]
    for (const [name, field] of Object.entries(definition.fields)) {
      const value = block.props[name] as { id?: string; href?: string } | undefined
      if (!value?.id || (field.type !== 'media' && field.type !== 'link')) continue
      const collection = field.type === 'media' ? 'media-assets' : value.id.split(':', 1)[0]
      const reference = field.type === 'media' ? value.id : value.id.slice(collection.length + 1)
      if (field.type === 'link' && collection === 'route') {
        const expectedHref = reference === 'home' ? '/' : `/${reference}`
        if (value.href !== expectedHref)
          throw new Error(`${name} does not match its canonical record.`)
        continue
      }
      if (collection !== 'media-assets' && collection !== 'content')
        throw new Error(`${name} uses an unsupported reference.`)
      const target = await payload
        .findByID({
          collection: collection as never,
          id: reference,
          depth: 0,
          overrideAccess: true,
        } as never)
        .catch(() => null)
      if (!target || relationId((target as { site?: unknown }).site) !== existingSite)
        throw new Error(`${name} must reference this site.`)
      const canonical = target as unknown as Record<string, unknown>
      const expectedHref =
        field.type === 'media' ? `/media/${canonical.id}` : canonical.canonicalPath
      if (typeof expectedHref !== 'string' || value.href !== expectedHref)
        throw new Error(`${name} does not match its canonical record.`)
    }
  }
}
