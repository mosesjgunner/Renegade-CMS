# Cassiopeia fixture — provenance

Vendored byte-for-byte (verified against a second independent fetch, 15/15
files identical) from the official Joomla CMS repository:

- Repository: https://github.com/joomla/joomla-cms
- Pinned tag: `5.4.12` (newest 5.x release tag; published 2026-12-01)
- Source directory: `templates/cassiopeia/`
- Fetch date: 2026-12-02

Cassiopeia is Joomla's default frontend (site) template. It is part of
Joomla CMS, licensed under the GNU General Public License version 2 or
later (see the license header in each PHP file).

## Files

- `index.php` — main template layout (module positions via `jdoc:include`)
- `component.php` — component-only layout (print/pop-up rendering)
- `error.php` — error page layout
- `offline.php` — offline page layout
- `templateDetails.xml` — template manifest (name, positions, params)
- `html/layouts/chromes/card.php`, `html/layouts/chromes/noCard.php` —
  module chrome overrides
- `html/mod_custom/banner.php` — custom module override
- `html/mod_menu/collapse-metismenu.php`,
  `html/mod_menu/dropdown-metismenu.php`,
  `html/mod_menu/dropdown-metismenu_component.php`,
  `html/mod_menu/dropdown-metismenu_heading.php`,
  `html/mod_menu/dropdown-metismenu_separator.php`,
  `html/mod_menu/dropdown-metismenu_url.php` — menu module overrides
- `html/tinymce/index.html` — editor placeholder

Used by `tests/unit/rc404-joomla-cassiopeia.test.ts` as the real input for
`src/modules/portability/legacy-migration/joomla-cassiopeia.ts`. This
fixture is part of the separable Joomla leg of RC4-04: deleting it together
with the converter and its test removes the leg without touching any
other part of the pass.
