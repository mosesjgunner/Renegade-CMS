/**
 * SITE-02 PX-14 — customer handoff kit assembly.
 *
 * The kit is the self-host handoff (CX-05 fold): who owns the site,
 * where everything lives, how to export it, and who is responsible
 * for what — assembled from real site facts, in one printable place.
 *
 * Honesty rules:
 * - The kit contains NO secrets and no credential material, by
 *   construction: its input has no field that could carry one, and
 *   its copy tells the owner credentials live in account settings.
 * - Every destination is a route that exists in this product.
 * - Hosted-plan language stays conditional ("if your site is hosted
 *   with Renegade…") — this surface cannot see a billing plan and
 *   never invents one.
 */

export type HandoffKitInput = Readonly<{
  siteName: string
  publicUrl: string
  ownerEmail: string
  starterName: string | null
  pagesCount: number
  articlesCount: number
  /** ISO timestamp, supplied by the caller so assembly stays pure. */
  generatedAt: string
}>

export type HandoffDestination = Readonly<{ label: string; href: string; purpose: string }>

export type HandoffKit = Readonly<{
  siteName: string
  publicUrl: string
  ownerEmail: string
  starterName: string | null
  generatedAt: string
  summary: readonly string[]
  destinations: readonly HandoffDestination[]
  exportPath: Readonly<{ label: string; href: string; detail: string }>
  responsibilities: readonly string[]
  credentialsNote: string
}>

export function buildHandoffKit(input: HandoffKitInput): HandoffKit {
  return {
    siteName: input.siteName,
    publicUrl: input.publicUrl,
    ownerEmail: input.ownerEmail,
    starterName: input.starterName,
    generatedAt: input.generatedAt,
    summary: [
      `Site: ${input.siteName} — ${input.publicUrl}`,
      `Owner account: ${input.ownerEmail}`,
      input.starterName
        ? `Started from: ${input.starterName} (everything it installed can be edited or removed; edited content is never overwritten by the starter).`
        : 'Started from a blank site.',
      `Content so far: ${input.pagesCount} page(s), ${input.articlesCount} article(s).`,
    ],
    destinations: [
      {
        label: 'Dashboard',
        href: '/admin',
        purpose: 'Your admin home: content, members, and site settings.',
      },
      {
        label: 'Guided setup',
        href: '/guided-setup',
        purpose: 'The setup checklist and starter catalog for this site.',
      },
      {
        label: 'Capability Center',
        href: '/admin/capabilities',
        purpose: 'Design tokens and themes, plus the modules this installation can turn on.',
      },
      {
        label: 'Site export',
        href: '/studio/portability',
        purpose: 'Export the whole site — content and configuration — in the open portable format.',
      },
    ],
    exportPath: {
      label: 'Export your site',
      href: '/studio/portability',
      detail:
        'You can export your content and configuration at any time and take it with you — including to another host or back to a tool you used before. Leaving is always allowed; the plan earns its keep by being good, not by making leaving painful.',
    },
    responsibilities: [
      'Your content is yours: writing, images, and member relationships belong to you, not to the platform.',
      'Day-to-day care — publishing, moderating, and answering your visitors — is yours.',
      'Keep a saved copy of this kit and a recent site export somewhere safe.',
      'If your site is hosted with Renegade, the hosting plan covers the server, updates, and backups; if you self-host, those are yours — the operations pages in the admin show their live status either way.',
    ],
    credentialsNote:
      'Passwords and passkeys live in your account settings. This kit contains no secrets, and you should never add any to it.',
  }
}
