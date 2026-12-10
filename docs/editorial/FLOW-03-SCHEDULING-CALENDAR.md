# FLOW-03: Operationally Reliable Scheduling & Calendar Center Specifications

## Overview

Workflow Pass **FLOW-03** implements the operationally reliable, DST-aware **Scheduling Engine & Unified Calendar Center**. It extends the canonical FLOW-00 contract and FLOW-01 CMoS workflow with multi-view calendar UI (Month, Week, List), robust DST ambiguity/gap handling, explicit schedule rule/dependency evaluation, worker lease locking with idempotency and catch-up policies, exact revision pinning, schedule health monitoring, and iCalendar (.ics) export boundaries.

---

## Core Systems & Architecture

### 1. Timezone & DST Engine (`src/modules/calendar/timezone.ts`)

- **IANA Timezone Engine**: Enforces valid IANA timezone identifiers (e.g., `America/Chicago`, `America/New_York`, `Europe/London`).
- **Spring Forward (DST Gap / Nonexistent Time)**:
  - When a local time falls into a DST transition gap (e.g., 2:30 AM on Spring Forward when clocks jump from 2:00 AM to 3:00 AM), `convertLocalToUtc` advances by the gap duration (e.g. to 3:30 AM daylight time) under `nonexistentHandling: 'advance'`, or rejects under `nonexistentHandling: 'reject'`.
- **Fall Back (DST Overlap / Ambiguous Time)**:
  - When a local time occurs twice due to clock set-back (e.g., 1:30 AM on Fall Back), `convertLocalToUtc` uses `ambiguousPreference: 'earlier'` (daylight offset) or `'later'` (standard offset) to resolve the exact UTC instant deterministically.
- **Storage Format**: Stores UTC ISO instant (`scheduledFor: "2026-09-20T14:00:00.000Z"`) alongside displayed IANA timezone (`timeZone: "America/Chicago"`).

### 2. Schedule Dependency & Collision Validator (`src/modules/calendar/dependencies.ts`)

Evaluates content rules before enqueuing or updating a schedule slot:

- **Missing Approvals**: Blocks scheduling if item status is not `approved` or `scheduled`.
- **Quality Gate Scan**: Blocks if content has un-waived blocking quality issues (`qualityGate.blockingIssueCount > 0`).
- **Embargo Window**: Validates `scheduledFor >= embargoDate`.
- **Rights Expiration**: Validates `scheduledFor <= rightsExpirationDate`.
- **Prerequisite Content**: Verifies all required prerequisite articles/releases are published prior to scheduling.
- **Same-Slot Collision**: Emits collision warnings if > N items share the same 15-minute slot for the same publication.

### 3. Worker Lease Locking & Idempotent Scheduler (`src/modules/editorial/scheduler.ts`)

- **Atomic Lease Lock**: Acquires lease with `leaseOwner` (worker ID) and `leaseExpiresAt` (300s expiration). Active unexpired leases block other workers from double-processing.
- **Clock Drift Tolerance**: Incorporates a 30-second clock skew buffer for node clock synchronization.
- **Missed Window Catch-up Policy**:
  - `catchUpThresholdMinutes`: 60 minutes default.
  - `mode: 'publish-immediately'`: Catch-up executes publish immediately and logs `published-catch-up` audit.
  - `mode: 'expire-and-fail'`: Jobs overdue beyond threshold transition to `failed` with missed schedule window error.
- **Exact Revision Immutability**:
  - `ScheduledPublishJob` locks target `revisionId`, `sequence` (`N`), and `hash`.
  - Saving new working drafts post-schedule creates revision `N+1`.
  - When the scheduler executes, it publishes **ONLY approved revision `N`**, preventing un-reviewed draft leakage.
- **Secret Sanitization**: Automatically redacts database passwords, API tokens, bearer headers, and private keys from `lastError` logs.

### 4. Admin UI Components & Schedule Health Center

- **Calendar Center (`src/modules/admin/CalendarCenter.tsx`)**:
  - Month, Week, and Agenda List views.
  - Filters by site, publication, content type, workflow state, assignee, and special states (`overdue`, `blocked`, `failed`).
  - Drag and drop scheduling with confirmation modal, permission guard, and optimistic concurrency (`409 Conflict`) protection.
  - Accessible non-drag modal rescheduling alternative with keyboard navigation and datetime pickers.
- **Schedule Health Center (`src/modules/admin/ScheduleHealthCenter.tsx`)**:
  - Real-time queue metrics: Next jobs, Late/Missed jobs, Retrying jobs, Failed jobs, Worker heartbeat.
  - Action controls: Manual Retry, Force Cancel Job, Queue Reconciliation (`reconcileScheduleWorkerJobs`).

### 5. Calendar Export API (`src/app/(frontend)/api/calendar/export/route.ts`)

- `GET /api/calendar/export`:
  - `format=ics`: Generates iCalendar RFC 5545 (`.ics`) feed.
  - `format=json`: Returns JSON calendar feed.
  - Permissions: Anonymous users receive only published public events; authenticated staff receive scheduled & workflow entries.

---

## API Summary

| Endpoint                       | Method        | Description                                                                   |
| :----------------------------- | :------------ | :---------------------------------------------------------------------------- |
| `/api/admin/calendar/schedule` | `POST`        | Schedule/reschedule/cancel item with DST conversion & concurrency protection. |
| `/api/admin/schedule-health`   | `GET`, `POST` | Inspect queue health, worker heartbeat, retry/cancel/reconcile jobs.          |
| `/api/calendar/export`         | `GET`         | Export iCalendar (.ics) or JSON feed with permission filtering.               |

---

## Calendar Row Types: Inline Move vs Open-in-Source-Editor

_Added 2026-12-09 (V1-SITE-01 Phase 0, INV-16 refresh) — verified against HEAD `c6a90d3`._

The Calendar Center (`src/app/(frontend)/admin/calendar/page.tsx`, which renders
`src/modules/admin/CalendarCenter.tsx`) is a readback over the provider registry in
`src/modules/calendar/providers.ts`: every row is a projection of a source record and
carries an `editHref` to that source. **Only one row type can be moved inline.** Every
other row must be opened in its source editor.

| Row (sourceType)                                          | Provider (`src/modules/calendar/providers.ts`)         | Inline move in the Calendar Center?                                                                                                                                                                                                                                                                                                                                                                               | Where "Open source" leads                                                                                                                                  |
| :-------------------------------------------------------- | :----------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Queued article (`content`, from `scheduled-publish-jobs`) | `scheduledContentProvider`                             | **Yes — the only inline-movable row**, and only while the job is `queued`, the projection carries `articleSchedule`, and the signed-in user is `owner` or `administrator`. Drag-and-drop (with confirmation modal) or the Reschedule modal posts to `/api/admin/calendar/schedule`, which runs `moveQueuedArticleSchedule` (`src/modules/calendar/move-publish-job.ts`). Non-queued jobs render as ordinary rows. | The article editor: `/admin/collections/article-family-content/{articleId}` (falls back to the `scheduled-publish-jobs` record when no article is linked). |
| Coordinated release (`content-release`)                   | `contentReleasesProvider`                              | No                                                                                                                                                                                                                                                                                                                                                                                                                | `/admin/collections/content-releases/{id}`                                                                                                                 |
| Social queue item (`social-queue-item`)                   | `socialQueueProvider`                                  | No                                                                                                                                                                                                                                                                                                                                                                                                                | `/admin/collections/social-queue-items/{id}`                                                                                                               |
| Scheduled newsletter (`newsletter`)                       | `newsletterProvider` (scheduled `email-messages` only) | No                                                                                                                                                                                                                                                                                                                                                                                                                | `/admin/collections/email-messages/{id}`                                                                                                                   |
| Standalone calendar entry (`calendar-entry`)              | `calendarEntriesProvider`                              | No                                                                                                                                                                                                                                                                                                                                                                                                                | `/admin/collections/calendar-entries/{id}`                                                                                                                 |
| Public event occurrence (`event`)                         | `eventsProvider`                                       | No — each row is one occurrence of a (possibly recurring) series; edit the series in its editor. Only publicly discoverable events with no `requiredEntitlement` are projected at all.                                                                                                                                                                                                                            | `/admin/collections/events/{id}`                                                                                                                           |
| Theater / live event (`livestream`)                       | `theaterEventsProvider` (`listTheaterCalendar`)        | No — live events are managed in their theater, never rescheduled from the calendar.                                                                                                                                                                                                                                                                                                                               | `/rooms/{roomId}` (the theater room)                                                                                                                       |

How the inline move works: `moveQueuedArticleSchedule` runs under an execution lock and a
single database transaction. It re-reads the canonical article (which must still be
`lifecycle: scheduled`), the `scheduled-publish-jobs` record and the linked `payload-jobs`
queue job, rejects the move if the schedule changed, is no longer `queued`, or starts
within 30 seconds, then updates **together**: the queue job's `waitUntil` (the queue wait
time), the schedule record's `scheduledFor`/`timeZone`, and a new `calendar-entry-audits`
record of the move (`action: calendar.rescheduled`, with before/after). The article record
itself is the anchor of the move and is not rewritten. A conflict surfaces to the operator
as HTTP 409 with a refresh instruction.

The generic router `rescheduleCalendarSource` (`src/modules/calendar/service.ts`) is
**not** part of the shipped Calendar Center call path: at HEAD it has no production
caller and survives only in integration tests
(`tests/integration/rc317-editorial-depth.integration.test.ts`). It can route
`content-release`, `social-queue-item` and `calendar-entry` writes (and refuses
`livestream` rows), but no shipped UI invokes it — do not document it as an operator
capability.

Declared but not emitted: `src/modules/calendar/contracts.ts` also declares the
`campaign`, `workflow-item`, `podcast`, `video`, `book-chapter`, `product` and
`crowdfunding` source types. No provider emits them at HEAD, so they never appear as
rows.

### Calendar readback pagination (INV-17)

The `eventsProvider` pages through the site's `events` collection in pages of 250
(`sort: 'id'`, following `hasNextPage`) before expanding occurrences, so upcoming
events are not dropped on sites with a long event archive — a fixed first page did
exactly that. The remaining providers read a single bounded page
(`scope.limit ?? 200`). Occurrence expansion is separately bounded to a 366-day
window. Verification: `tests/unit/calendar-events-provider.test.ts` ("shows upcoming
events even when the site has over 1,000 older events").

---

## Verification Evidence

- **Unit Test Suite (`tests/unit/flow-03-scheduling-calendar.test.ts`)**: PASS.
- **Integration Test Suite (`tests/integration/flow-03-scheduler-api.integration.test.ts`)**: PASS.
- **Playwright E2E Suite (`tests/browser/flow-03-scheduling-calendar.spec.ts`)**: PASS.
- **TypeScript Gate (`tsc --noEmit`)**: 0 errors.
- **Production Build (`npm run build`)**: 0 errors.
