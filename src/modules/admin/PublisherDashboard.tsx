import Link from 'next/link'
import { cookies } from 'next/headers'
import type { ReactNode } from 'react'
import type { AdminViewServerProps } from 'payload'

import { ActionLink, EmptyState, SectionHeader, StatusPill, WorkspaceHeader } from './primitives'
import { loadPublisherWorkspace, type Read, type WorkspaceContent } from './publisher-workspace'

const label = (row: WorkspaceContent) => row.title?.trim() || 'Untitled'
const editor = (row: WorkspaceContent) => `/admin/collections/content/${encodeURIComponent(row.id)}`
const format = new Intl.DateTimeFormat('en', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
})
function timestamp(value?: string | null) {
  return value && Number.isFinite(Date.parse(value)) ? (
    <time dateTime={value}>{format.format(new Date(value))} UTC</time>
  ) : null
}

function Block({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-label`} style={{ marginTop: 28 }}>
      <div id={`${id}-label`}>
        <SectionHeader>{title}</SectionHeader>
      </div>
      {children}
    </section>
  )
}

function ContentList({
  rows,
  empty,
  published = false,
}: {
  rows: Read<WorkspaceContent[]>
  empty: string
  published?: boolean
}) {
  if (rows.kind === 'unavailable')
    return <p role="status">Could not load this list. Reload to try again.</p>
  if (!rows.value.length) return <EmptyState>{empty}</EmptyState>
  return (
    <ul>
      {rows.value.map((row) => (
        <li key={row.id}>
          <Link href={editor(row)}>{label(row)}</Link>{' '}
          <StatusPill tone={published ? 'success' : 'neutral'}>
            {row.status === 'review'
              ? 'In review'
              : row.status === 'rejected'
                ? 'Changes requested'
                : (row.status ?? 'Draft')}
          </StatusPill>{' '}
          {timestamp(published ? row.publishedAt : row.updatedAt)}
          {row.publicUrl ? (
            <>
              {' '}
              ·{' '}
              <a href={row.publicUrl} target="_blank" rel="noreferrer">
                View public page: {label(row)}
              </a>
            </>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

export default async function PublisherDashboard({ initPageResult }: AdminViewServerProps) {
  const selectedSite = (await cookies()).get('renegade-active-site')?.value
  const workspace = await loadPublisherWorkspace(initPageResult.req, selectedSite)
  if (workspace.kind !== 'ready') {
    return (
      <main className="gutter--left gutter--right">
        <WorkspaceHeader title="Dashboard" purpose="Your publishing workspace." />
        <p role="status">
          {workspace.kind === 'no-site'
            ? 'No active site is available to your account. Ask your site owner about access.'
            : 'The workspace could not load. Reload to try again.'}
        </p>
      </main>
    )
  }

  const {
    site,
    staffCanConfigure,
    drafts,
    mine,
    reviews,
    upcoming,
    failed,
    recent,
    sales,
    audience,
    community,
    merchant,
    merchantAll,
    home,
    podcastShows,
  } = workspace
  const latest =
    (mine.kind === 'ok' ? mine.value[0] : undefined) ??
    (drafts.kind === 'ok' ? drafts.value.find((r) => r.status === 'draft') : undefined)
  const personal = mine.kind === 'ok' && mine.value.length > 0
  const issues = [
    {
      label: 'Orders needing attention',
      result: sales,
      href: '/admin/commerce',
      action: 'Open commerce operations',
      empty: 'No order exceptions recorded.',
    },
    {
      label: 'Audience confirmations',
      result: audience,
      href: '/admin/audience',
      action: 'Review audience',
      empty: 'No pending confirmations.',
    },
    {
      label: 'Community review',
      result: community,
      href: '/admin/collections/discussions',
      action: 'Review discussions',
      empty: 'No discussions awaiting review.',
    },
  ]

  return (
    <main className="gutter--left gutter--right" style={{ maxWidth: 1120, margin: '0 auto' }}>
      <WorkspaceHeader
        title="Dashboard"
        purpose={`Workspace for ${site.name}`}
        actions={
          <>
            <ActionLink
              href="/admin/collections/content/create?contentType=article"
              intent="primary"
            >
              Write Article
            </ActionLink>{' '}
            <ActionLink href="/admin/collections/content/create?contentType=page">
              New Page
            </ActionLink>{' '}
            <ActionLink href="/admin/collections/media-assets/create">Upload Media</ActionLink>
          </>
        }
      />
      <nav
        aria-label="Workspace sections"
        style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem' }}
      >
        <a href="#attention">Needs attention</a>
        <a href="#continue">Continue work</a>
        <a href="#upcoming">Upcoming</a>
        <a href="#drafts">Drafts</a>
      </nav>
      <Block id="attention" title="Needs attention">
        {failed.kind === 'unavailable' ? (
          <p role="status">Could not check publication failures.</p>
        ) : failed.value.length ? (
          <>
            <p>
              <StatusPill tone="warning">Scheduled work needs attention</StatusPill>
            </p>
            <ul>
              {failed.value.map((job) => (
                <li key={job.id}>
                  <Link href={job.contentId ? editor({ id: job.contentId }) : '/admin/calendar'}>
                    {job.title || 'Scheduled publication'}
                  </Link>{' '}
                  · {job.status === 'failed' ? 'Failed' : 'Past the planned time'} ·{' '}
                  {timestamp(job.scheduledFor)}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <ContentList rows={reviews} empty="Nothing is waiting for review on this site." />
        {sales?.kind === 'ok' && sales.value > 0 ? (
          <p>
            <Link href="/admin/commerce">Review orders needing attention</Link>
          </p>
        ) : null}
      </Block>
      <Block id="continue" title="Continue work">
        {latest ? (
          <p>
            <Link href={editor(latest)}>
              {personal ? 'Resume your last saved draft: ' : 'Open the latest site draft: '}
              {label(latest)}
            </Link>{' '}
            {timestamp(latest.updatedAt)}
          </p>
        ) : drafts.kind === 'unavailable' ? (
          <p role="status">Could not check saved drafts.</p>
        ) : (
          <p>
            No saved draft to resume. <Link href="/admin/posts">Open Posts</Link> to start or find
            existing work.
          </p>
        )}
        <p>Only saved work can be resumed on another device.</p>
      </Block>
      <Block id="upcoming" title="Upcoming publishing">
        {upcoming.kind === 'unavailable' ? (
          <p role="status">The publishing schedule is unavailable.</p>
        ) : upcoming.value.length ? (
          <ul>
            {upcoming.value.map((job) => (
              <li key={job.id}>
                <Link href={job.contentId ? editor({ id: job.contentId }) : '/admin/calendar'}>
                  {job.title || 'Scheduled publication'}
                </Link>{' '}
                · {timestamp(job.scheduledFor)} ·{' '}
                {job.status === 'processing' ? 'Publishing' : 'Queued'}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState>No upcoming publications are queued on this site.</EmptyState>
        )}
        <Link href="/admin/calendar">Open the full calendar</Link>
      </Block>
      <Block id="drafts" title="Recent drafts">
        <ContentList rows={drafts} empty="No drafts on this site yet." />
        <Link href="/admin/posts">Browse posts</Link>
        {' · '}
        <Link href="/admin/pages">Browse pages</Link>
      </Block>
      <Block id="recent" title="Recently published">
        <ContentList rows={recent} published empty="This site has no published work yet." />
      </Block>
      {podcastShows?.kind === 'ok' && podcastShows.value.length ? (
        <details style={{ marginTop: 28 }}>
          <summary>Podcast Studio</summary>
          <ul>
            {podcastShows.value.map((show) => (
              <li key={show.id}>
                <Link href={`/studio/${encodeURIComponent(show.id)}`}>
                  Open Studio: {show.title || 'Untitled show'}
                </Link>
              </li>
            ))}
          </ul>
          <Link href="/admin/collections/podcast-shows">Manage podcast shows</Link>
        </details>
      ) : null}
      {staffCanConfigure ? (
        <Block id="operations" title="Sales, audience and community">
          <ul>
            {issues.map(({ label, result, href, action, empty }) =>
              result ? (
                <li key={label}>
                  <strong>{label}:</strong>{' '}
                  {result.kind === 'disabled'
                    ? 'Not enabled on this installation.'
                    : result.kind === 'unavailable'
                      ? 'Status unavailable.'
                      : result.value
                        ? `${result.value} to review.`
                        : empty}{' '}
                  {result.kind !== 'disabled' ? <Link href={href}>{action}</Link> : null}
                </li>
              ) : null,
            )}
          </ul>
          {merchantAll?.kind === 'ok' && merchantAll.value === 0 ? (
            <p>
              Payments are not configured for this site.{' '}
              <Link href="/admin/commerce">Review payment setup</Link>.
            </p>
          ) : merchant?.kind === 'ok' && merchant.value > 0 ? (
            <p>An active payment connection is configured. Live processing is not checked here.</p>
          ) : merchant?.kind === 'ok' && merchantAll?.kind === 'ok' ? (
            <p>
              No payment connection is active.{' '}
              <Link href="/admin/commerce">Review payment status</Link>.
            </p>
          ) : merchant?.kind === 'unavailable' || merchantAll?.kind === 'unavailable' ? (
            <p>Payment configuration could not be checked.</p>
          ) : null}
          <details>
            <summary>Site setup progress</summary>
            <p>
              {recent.kind === 'unavailable'
                ? 'Could not check publishing progress.'
                : recent.value.length
                  ? 'Your site has published content.'
                  : 'Your first publication is still to do.'}
            </p>
            <Link href="/guided-setup">Open guided setup</Link>
            {' · '}
            <Link href="/admin/navigation">Review navigation</Link>
            {home?.kind === 'ok' && home.value ? (
              <>
                {' '}
                ·{' '}
                <Link href={`/builder/${encodeURIComponent(home.value)}`}>Edit your homepage</Link>
              </>
            ) : null}
          </details>
        </Block>
      ) : null}
    </main>
  )
}
