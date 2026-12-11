# SITE-02 PX-01 — Contract Revision R1 (revision document)

**Packet:** V1-SITE-02.PX-01 — Contract revision and architecture
(SITE-internal slices), per the SITE-02 draft §8 PX-01 row as scoped by
PX-00's execution reconciliation §2/§4.
**Base:** `dc545d841d3b004a03f10983ecbfc1a23cc898cd` (GitHub main, fetched
2026-12-11). **Branch:** `v1-site-02-px01-contract-revision`.
**Disposition of the draft row:** the draft's PX-01 says "Reconcile
CAT-01/02, MIG and module owners. Record versioned typed
style/binding/interaction and capability contract, nesting decision,
snapshot/migration/rollback fixtures, ownership and ADR. Prove old
fixtures round trip. No parallel renderer." This delivery does all of
that for the SITE-internal scope. The MIG reconciliation is **held**
(§7 below): the counterparty's capacity past V1-17 is the owner's call,
and no MIG agreement is claimed anywhere in this document. No parallel
renderer, editor, registry, or lifecycle is introduced — every change
lands inside the existing seams the freeze cites.

## 1. Where the revision is recorded

Two places, deliberately:

1. **The freeze itself** — `docs/v1/site/evidence/SITE-01-PHASE-0/CAT-01/CONTRACT-FREEZE.md`
   gains a "Revision R1" section written under the freeze's own revision
   rule (change + reason + new base). §§1–13 are untouched.
2. **This evidence directory** — `docs/v1/site/evidence/SITE-02-PX-01/`
   holds this document, `ADR-001.md` (the decision record), and
   `RESULT.md` (the run record). Fixtures live in
   `tests/unit/site02-px01-contract-revision.test.ts`.

## 2. The revision, section by section

### 2.1 Capability declaration (freeze §3 revised)

- `ComponentDefinition.requiresModules?: readonly string[]`
  (`src/modules/public/page-builder.tsx`) — optional installation
  modules the component cannot function without.
- `validateManifest` (`src/modules/presentation/registry.tsx`) validates
  each declaration against `OPTIONAL_MODULES`
  (`src/modules/module-registry.ts`): unknown id, empty list, or
  duplicates fail the manifest.
- Annotations (evidence in the freeze's R1.1): `commerce.*` ×8 +
  `publisher.product-showcase` → `['commerce']`; `publisher.form` →
  `['forms']`. Recorded non-annotations: `publisher.donation`,
  `publisher.album-and-gallery`, all generic query blocks.
- Package schema: **unchanged key set** — see ADR D2.

### 2.2 Typed vocabulary (new surface under freeze §§6/7)

On `LayoutBlock`, all optional, all data-only, all validated by
`validateLayout` for known components at top level and in slot
children, and preserved verbatim on unknown blocks:

| Key            | Type                  | Bounds                                                                                                                                                                                                                                                 |
| -------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `style`        | `BlockStyleOverrides` | groups `breakpoints` (mobile/tablet/desktop) + `states` (hover/focus-visible/active/disabled); properties ⊆ `background, spacing, alignment, width, emphasis`; each value must be an option of the component's same-named token/select/alignment field |
| `binding`      | `BlockBinding`        | `{kind:'reference', reference}` (same-site canonical reference) or `{kind:'query', query}` (bounded content query, CAT-01 §3 bounds); closed shape                                                                                                     |
| `interactions` | `BlockInteraction[]`  | ≤ 4/block (`MAX_INTERACTIONS_PER_BLOCK`); closed trigger/action sets; target `'self'` or an in-layout block id (layout-wide check); recipe a bounded identifier; duration on the `motion.duration` token scale                                         |

Application is **not** in this packet: renderers preserve the
vocabulary losslessly (validation, snapshots, the Puck adapter's
previous-block carry-over) and ignore it semantically until PX-02
(style, under policy v2) and PX-06 (interactions) land. That staging is
stated in the type comments so no reader mistakes presence for
execution.

### 2.3 Named variants (freeze §7 revised)

- `ComponentDefinition.variants?: readonly string[]` — declared names
  (1–16, unique, bounded identifiers), enforced by `validateManifest`.
- The `simple()` factory derives the declaration from the shared
  `variant` field's options (`default|split|contained`); the four
  bespoke definitions carrying that field declare the same list
  explicitly.
- `validatePackage` (`src/modules/presentation/packages.ts`) now
  refuses `componentVariants` approvals naming undeclared variants.
- Selection mechanism unchanged (the typed `variant` prop). See ADR D3.

### 2.4 Responsive policy v2 (freeze §10 revised)

- `RESPONSIVE_POLICIES` (`src/modules/presentation/contracts.ts`) is now
  `['core-responsive-v1', 'core-responsive-v2']`.
- v2 semantics: v1's breakpoints and visibility, exactly, plus R1 style
  overrides apply. v1 is never narrowed; packages opt into v2 through
  the existing `responsivePolicy` key.

### 2.5 Nesting ruling (freeze §7 affirmed)

Limits preserved verbatim — one child level; 20/slot; 150 total; 100
top-level; 256 KB. Rationale and the proof burden for any future raise:
ADR D5. The PX-01 fixtures pin the three numeric bounds behaviorally
(container-in-container, 21 children, 168-block layout).

### 2.6 Version bump

`RENEGADE_PRESENTATION_VERSION`: 1.0.0 → **1.1.0**, with the revision
noted at the constant. Layout and document IR versions stay 1 (ADR D1).
Both consumers of the constant are semver `satisfies` checks against
`^1.0.0` ranges, so every shipped manifest and package remains
compatible — proven by the fixtures, not just argued.

## 3. Compatibility proof (fixtures)

`tests/unit/site02-px01-contract-revision.test.ts` pins:

- Contract version 1.1.0; layout IR still version 1.
- Both bundled manifests validate; all three shipped packages discover
  as compatible with digests; shipped-package validation unchanged.
- The `requiresModules` annotation set, exactly as §2.1 records
  (including the deliberate absences).
- Manifest rejection of an unknown-module declaration, an empty
  declaration, and a malformed variant name; acceptance of valid ones.
- Variant declarations on the seven components carrying the variant
  field; package approval of declared names; refusal of undeclared
  names and of any approval for an undeclaring component.
- Policy registration: v1 and v2 both validate on a package; v3 is
  refused as unregistered.
- **Old-document round-trip:** a shipped starter layout
  (`previewRecipe('writer-blogger')`) validates with zero errors,
  survives a JSON serialize/parse cycle and `migrateLayout` with blocks
  deep-equal; the CAT-01 unknown-component fixture behaves exactly as
  frozen (verbatim preservation — including an R1 vocabulary key riding
  on the unknown block — and non-fatal publish).
- **New-vocabulary round-trip:** a block carrying style + binding +
  interactions validates, publishes, and survives
  `snapshotLayout` → JSON → `readPublishedPresentation` with blocks
  deep-equal.
- Vocabulary rejection: unknown style property, unapproved style value,
  override of an unexposed property, out-of-set binding collection,
  foreign-site binding reference, unknown binding kind, unknown
  interaction trigger, off-scale duration, dangling interaction target,
  and the 5-interaction overflow — each producing exactly its named
  error.
- Nesting bounds: container-in-container, 21-child slot, and
  168-block layout each rejected with the frozen messages.

Adjacent suites re-run with this delivery (see RESULT.md): CAT-01's
freeze fixtures, PRE-00/01/03/04 presentation suites, S2-09
compatibility, and the RC4-04 converter-targeting suite — the revision
must not move any behavior they pin.

## 4. What did not change

- No renderer, editor, registry, or lifecycle was added or forked.
- No package key was added or removed; no shipped package file changed.
- No token schema, contrast gate, or migration step changed; the
  1.0.0 → 1.1.0 token migration behaves as frozen.
- No failure semantics changed (freeze R1.7): vocabulary errors on
  known components are ordinary validation errors; unknown blocks keep
  the preservation path.
- No converter code, staging, or targeting changed; obligations G2/G3
  stand exactly as CAT-01 §12 records them.
- Rollback paths (theme `changeTheme`, layout `rollbackLayout`, starter
  refresh safety) are untouched code; the snapshot fixtures above pin
  the published-snapshot half of the story at unit level, and the
  integration rollback coverage is cited in RESULT.md with its run
  status stated honestly.

## 5. Ownership after R1

- SITE (Harbor) owns the revised contract for the native presentation
  surface, as it owned the freeze.
- PX-02 builds the v2 style application + inspector on §2.2/§2.4.
- PX-03 builds composition against the §2.5 ruling.
- PX-08 consumes `BlockBinding`; widening the bounded set is a new
  recorded revision (joint where the converter is affected).
- PX-11 derives starter capability preflight from §2.1 declarations.
- PX-06 executes §2.2 interactions as recorded data.

## 6. Known base status (recorded, not chased)

Main's `verify` is red at the base for a known, separately-owned
reason — the HARD-12 upgrade-rehearsal defect, with a fix lane in
flight. PX-01 does not touch that surface; RESULT.md records the base
status and proves PX-01's own seams green locally. No PX-01 push should
be attempted until main's verify is green again (PX-00 §3's standing
note), which is also why this delivery parks as a local commit.

## 7. Pending counterparty (held, verbatim scope)

Recorded in the freeze as R1.6 and held out of this delivery:

- The converter-targeting subset of the §2.2 vocabulary (which bindings,
  styles, interactions converted layouts may emit).
- Bounded-query widening beyond CAT-01 §3's frozen set, if PX-08 wants it.
- Obligations G2 (converter production wiring) and G3 (converted-theme
  token activation).

When the owner re-tasks the MIG side, its signature in COUNTERPARTY.md
must name Revision R1 as the accepted contract text.
