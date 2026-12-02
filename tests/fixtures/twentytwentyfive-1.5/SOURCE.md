# Twenty Twenty-Five 1.5 — vendored fixture

- Source theme: Twenty Twenty-Five, version 1.5 (WordPress default theme, 1M+ active installs)
- Download URL: https://downloads.wordpress.org/theme/twentytwentyfive.1.5.zip
- Zip SHA-256: `f333ce53aaa4049639298247d03480a4bd9b56fa8f0fea0440da262d7d595ba4`
- Extracted / vendored: 2026-12-02
- theme.json version: 3

Vendored byte-for-byte from the extracted zip (no hand edits):

- `theme.json`
- `templates/*.html` (404, archive, home, index, page-no-title, page, search, single)
- `parts/*.html` (footer-columns, footer-newsletter, footer, header-large-title, header, sidebar, vertical-header)
- `styles/**/*.json` (top-level variations plus blocks/, colors/, sections/, typography/ presets)

Excluded: all binary assets (fonts under `assets/fonts/`, images, `screenshot.png`) and
PHP/CSS/code files (`functions.php`, `patterns/*.php`, `style.css`, …). The conversion
under test consumes markup + design tokens only; pattern PHP files are accounted for in
the conversion report as not converted rather than vendored.
