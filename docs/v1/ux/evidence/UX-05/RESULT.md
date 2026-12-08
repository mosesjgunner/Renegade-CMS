# UX-05: operator design-system implementation

The work extends the existing operator primitives, not the public theme contract. It does not introduce a separate component library or change operator permissions.

| Pattern | Shared owner | Adopters in this change |
| --- | --- | --- |
| Operation confirmation and focus | `src/modules/admin/forms/index.tsx` | Redirect deletion; existing callers inherit the keyboard behavior |
| Save feedback and actionable errors | `src/modules/admin/forms/useSaveState.ts`, `src/modules/admin/forms/index.tsx` | Redirect rule editing; saved only after acknowledgment |
| Short-form muted text on fixed surfaces | `src/modules/admin/operator-palette.ts` | Social and email light panels; Audience dark panels; redirect table |
| Adaptive foreground on responsive operator pages | Existing stone palette, with paired light and dark shades | Calendar, Catalog and Editorial Workflow |
| Gallery | `/admin/design-system` | Read-only status examples and local confirmation/undo demo |

Use “unsaved” for local edits, “saving” while a request is in flight, and “saved” only after acknowledgment. An offline or conflicting save is not a success. Confirmation identifies the item and consequence, has a safe default focus target, and offers undo only when a caller supplies a real undo operation.

The palette test checks 4.5:1 against the documented fixed backgrounds. It is not a page-wide accessibility claim. The Chromium regression covers keyboard focus, Escape, confirmation and Undo in the gallery. Wider coverage across real screen readers, dark-mode operator journeys, non-default themes, localization, the remaining moderation workflow, and PERF-09 is not certified by these tests. No public theme tokens were changed.
