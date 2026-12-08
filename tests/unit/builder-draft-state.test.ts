import { expect, it } from 'vitest'
import { compareBuilderDrafts } from '@/modules/public/builder-draft-state'
import type { LayoutBlock } from '@/modules/public/page-builder'

const block = (id: string, title: string): LayoutBlock => ({
  id,
  component: 'publisher.hero',
  componentVersion: 1,
  props: { title },
})

it('distinguishes conflicting content and additions without altering either draft', () => {
  const local = [block('same', 'Edited'), block('local', 'Only in tab')]
  const server = [block('same', 'Existing'), block('server', 'Only on server')]
  expect(compareBuilderDrafts(local, server)).toEqual({
    localOnly: ['Only in tab'],
    serverOnly: ['Only on server'],
    changed: ['Edited'],
  })
  expect(server[0].props.title).toBe('Existing')
})

it('reports reordering, not a new or removed block', () => {
  const a = block('a', 'First')
  const b = block('b', 'Second')
  expect(compareBuilderDrafts([a, b], [b, a])).toEqual({
    localOnly: [],
    serverOnly: [],
    changed: ['First', 'Second'],
  })
})
