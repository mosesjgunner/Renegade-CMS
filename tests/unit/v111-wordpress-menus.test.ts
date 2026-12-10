import { describe, expect, it } from 'vitest'
import { parseWxr } from '../../src/modules/portability/legacy-migration/parser'

const term = (slug: string, name: string) =>
  `<wp:term><wp:term_taxonomy>nav_menu</wp:term_taxonomy><wp:term_slug>${slug}</wp:term_slug><wp:term_name><![CDATA[${name}]]></wp:term_name></wp:term>`
const membership = (slug: string, name = slug) =>
  `<category nicename="${slug}" domain="nav_menu"><![CDATA[${name}]]></category>`
const item = (id: number, order: number, categories = '', parent = 0) =>
  `<item><title>Item ${id}</title><wp:post_id>${id}</wp:post_id><wp:post_type>nav_menu_item</wp:post_type><wp:menu_order>${order}</wp:menu_order>
  ${categories}<wp:postmeta><wp:meta_key>_menu_item_menu_item_parent</wp:meta_key><wp:meta_value>${parent}</wp:meta_value></wp:postmeta></item>`
const wxr = (body: string) =>
  `<rss><channel><wp:wxr_version>1.2</wp:wxr_version>${body}</channel></rss>`

describe('WordPress export navigation', () => {
  it('preserves named and empty menus, shared source IDs, order, and nesting', () => {
    const xml = wxr(
      term('empty', 'Empty') +
        term('primary', 'News & More') +
        term('flat', 'Flat navigation') +
        item(11, 20, membership('primary'), 10) +
        item(10, 10, membership('primary') + membership('flat')) +
        item(11, 5, membership('flat')),
    )
    const menus = parseWxr(xml).menus
    expect(
      menus.map(({ name, slug, items }) => [
        name,
        slug,
        items.map(({ id, order, parentId }) => [id, order, parentId]),
      ]),
    ).toEqual([
      ['Empty', 'empty', []],
      [
        'News & More',
        'primary',
        [
          ['10', 10, undefined],
          ['11', 20, '10'],
        ],
      ],
      [
        'Flat navigation',
        'flat',
        [
          ['11', 5, undefined],
          ['10', 10, undefined],
        ],
      ],
    ])
    expect(parseWxr(xml).menus).toEqual(menus)
  })

  it('retains undeclared memberships and keeps unassigned links separate', () => {
    const menus = parseWxr(
      wxr(
        term('main-menu', 'Real main menu') + item(1, 1, membership('extra', 'Extra')) + item(2, 1),
      ),
    ).menus
    expect(menus.map(({ name, slug, items }) => [name, slug, items.map(({ id }) => id)])).toEqual([
      ['Real main menu', 'main-menu', []],
      ['Extra', 'extra', ['1']],
      ['Main Navigation', 'main-menu-2', ['2']],
    ])
  })

  it('keeps the historical fallback for exports without menu membership', () => {
    const menus = parseWxr(wxr(item(1, 2) + item(2, 1))).menus
    expect(menus.map(({ name, slug, items }) => [name, slug, items.map(({ id }) => id)])).toEqual([
      ['Main Navigation', 'main-menu', ['2', '1']],
    ])
  })
})
