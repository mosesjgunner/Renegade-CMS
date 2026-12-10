# PERF-07 — Bundle inventory: heavy libraries, import sites, route reachability

Plan: `v1-performance-master-plan-adopted-2026-12-05.md`, PERF-07
(§"PERF-07"). Tree `45c499e` (fresh main: PERF-06 via #240, format fix
via #246). Method note: route-level size attribution from build output
is **NOT RUN** on this rig (one solo production build attempted; it
died at the optimization phase — see BENCH.md). This inventory is
therefore a **source-level import-graph audit**: for each heavy library
the plan names, every import site in `src/` is enumerated (grep over
all `.ts`/`.tsx`, static + dynamic imports), and reachability is traced
through the importing modules to the route files that consume them.
For inclusion questions ("can library X reach route Y at all") the
import graph is decisive: a library with no import path into a route's
module graph cannot be in that route's bundle.

## 1. Heavy-library import sites (complete for src/)

| Library            | Declared                                  | Import sites in `src/`                                                                                                                 | Reaches                                                          |
| ------------------ | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `@puckeditor/core` | `^0.23.0` (direct)                        | `src/modules/presentation/VisualEditor.tsx` (static); `src/modules/presentation/puck-adapter.ts` (type-only)                           | Builder route only — chain below                                 |
| `monaco-editor`    | `0.57.0` (direct)                         | **none**                                                                                                                               | Payload admin only, transitively — §2                            |
| `yjs`              | `13.6.33` (direct)                        | **none** (one test utility: `tests/rc1-18a/operator.mjs`, not shipped)                                                                 | Payload admin only, transitively — §2                            |
| Lexical editor     | via `@payloadcms/richtext-lexical 3.90.2` | `src/payload.config.ts`, `src/collections/Publishing.ts` (both server-side Payload configuration)                                      | Payload admin surface (the editor ships with Payload's admin UI) |
| `hls.js`           | `^1.7.4` (direct)                         | `src/modules/community/RoomView.tsx:268` — **dynamic** `import('hls.js')` only                                                         | Community rooms surface, loaded on demand — §3                   |
| `harper.js` (WASM) | `^3.2.0` (direct)                         | `src/modules/editorial/grammar.ts` — dynamic `import('harper.js')` + `import('harper.js/binary')`; sole importer is a server API route | Never reaches a browser bundle — §3                              |

The Puck chain, verified link by link:

- `VisualEditor.tsx` is imported by exactly one file:
  `src/modules/public/BuilderShell.tsx`.
- `BuilderShell` is imported by exactly one file:
  `src/app/(frontend)/builder/[id]/page.tsx`.
- `puck-adapter.ts` is imported only by `VisualEditor.tsx`, and its
  `@puckeditor/core` import is `import type` (erased at compile time).

So at source level Puck reaches the builder route and no other route.
Build-manifest confirmation of the same fact is the extended gate's
job (SCOPE.md §4); running it against a full build is NOT RUN here
(BENCH.md).

## 2. Monaco and Yjs are Payload-admin pins, not first-party usage

`npm ls` on this tree:

```
@payloadcms/richtext-lexical@3.90.2
└─┬ @lexical/react@0.50.0
  ├─┬ @lexical/yjs@0.50.0
  │ └── yjs@13.6.33 deduped
  └── yjs@13.6.33 deduped
@payloadcms/ui@3.90.2
└─┬ @monaco-editor/react@4.7.0
  └── monaco-editor@0.57.0 deduped
```

The root `package.json` direct entries for `monaco-editor` and `yjs`
(plus the `overridden` markers npm reports for `@payloadcms/*` and
`@puckeditor/core`) are version pins that dedupe Payload's transitive
requirements to exactly one copy each — the duplicate-library-version
review finds **one version of every heavy library in the tree**, and
the copies that exist ship inside the Payload admin surface
(`(payload)` route group), where a code editor and a collaborative
rich-text stack are the sanctioned tooling. No first-party module
imports either package, so neither can appear in a `(frontend)` or
`(embed)` bundle.

## 3. Lazy boundaries that already exist

- **HLS.js** — `RoomView.tsx` calls `void import('hls.js')` when a
  room's playback activates. Rooms (`(frontend)/rooms/**`) are the one
  surface with a legitimate public HLS need (live/premiere playback),
  and the library is interaction-loaded, never initial. The extended
  gate therefore allows HLS fingerprints on the rooms class only.
- **Image editor** — `src/modules/creator-studio/MediaEditWorkspace.tsx`
  uses `next/dynamic` for `ImageEditorModal`, so the media-edit surface
  loads the editor on demand.
- **Grammar WASM** — `harper.js` and its binary are dynamically
  imported server-side by `src/modules/editorial/grammar.ts`, whose
  only importer is `src/app/(frontend)/api/admin/editorial/grammar/route.ts`.
- Remaining dynamic imports in `src/` are server-side (collection
  hooks, API routes, task handlers) and do not create client chunks.

## 4. Route surface map (classes used by the extended gate)

Page/layout files under `src/app` (~110): three root groups.

| Class             | Routes (app-dir paths)                                                                                                                                                                                                                                                                                                                                                             | Rule summary                                                              |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `public`          | `(frontend)` root + layout, `[...path]`, `articles/**`, `store/**`, `cart`, `checkout/**`, `community`, `forums/**`, `podcasts/**`, `videos/**`, `events`, `calendar`, `browse`, `search`, `market`, `donate/**`, `subscribe/**`, `members/[handle]`, `affiliate/**`, `referrals/**`, `forms/**`, `policies/**`, `network`, `connections`, `login`, `member-auth/**`, `(embed)/**` | No Puck, Monaco, Lexical editor, Yjs, HLS.js                              |
| `app`             | `(frontend)/admin/**`, `studio/**`, `graphics-studio`, `social-studio`, `messages`, `notifications`, `preferences`, `moderation`, `pos`, `creator-release/**`, `setup`, `guided-setup`, `enroll`, `preview/**`, `members/settings/**`, `members/[handle]/studio`                                                                                                                   | Same forbiddens as public (authenticated tooling carries no editor stack) |
| `builder`         | `(frontend)/builder/[id]`                                                                                                                                                                                                                                                                                                                                                          | Puck **required**; Monaco/Lexical/Yjs/HLS forbidden                       |
| `builder-preview` | `(frontend)/builder/[id]/preview`                                                                                                                                                                                                                                                                                                                                                  | No Puck (preview renders the published presentation, not the editor)      |
| `rooms`           | `(frontend)/rooms/**`                                                                                                                                                                                                                                                                                                                                                              | HLS.js allowed (dynamic playback); editor stack forbidden                 |
| `payload-admin`   | `(payload)/admin/**`, `(payload)` layout                                                                                                                                                                                                                                                                                                                                           | Monaco/Lexical/Yjs allowed (Payload's own stack); Puck forbidden          |

Client components shipped on ordinary public routes are first-party:
the `(frontend)` layout pulls `ConsentManager` (analytics consent) and
the presentation runtime; home and the `[...path]` canonical route
render first-party components (`PresentationSurface`, `PublicLayout`,
`HierarchyView`, `EditorialArticleView`, `CommentSection`,
`ProductDetail`, …). No third-party heavy library is imported by any of
them (the §1 enumeration is exhaustive for the named libraries).

## 5. Barrels, providers, server-only boundaries

- **Barrels:** exactly two module barrels exist —
  `src/modules/hosting/index.ts` (curated policy exports) and
  `src/modules/telecom/index.ts` (`export *` over server services).
  **Neither barrel has a single importer in `src/`** — all module
  consumption is by deep path, so no barrel can drag a server or heavy
  module into a client graph today. The telecom barrel is a latent
  watch item only (recorded, not changed: it is unreachable).
- **Shared providers:** the `(frontend)` layout's only client-side
  provider is the first-party consent manager; there is no global
  client provider wrapping editor or collaboration code.
- **Server-only protection:** PERF-01 removed the `server-only`
  package; the client→server import boundary is enforced by the
  PERF-02 boundary ratchet (`npm run check:boundaries`, re-run in this
  lane's gauntlet) rather than by bundle inspection.

## 6. Disabled modules

`RENEGADE_MODULES` is parsed in `src/payload.config.ts` via
`src/modules/module-registry.ts`; collections are registered **only
when their module is enabled**, so a disabled module exposes no
Payload collections or data APIs. Page routes are file-based and
exist in every build/profile — but each module surface is its own
route, so its JS is only ever loaded by visiting that route, never by
ordinary public routes. Page-level UI is not itself module-gated (a
disabled module's page shell can render while its backing collections
are absent); that is a product-behavior observation filed forward in
SCOPE.md (F4), not a bundle-boundary violation — this lane's
acceptance line is leakage onto ordinary public routes, and there is
none.
