/**
 * SITE-02 PX-14 — setup checklist derivation.
 *
 * The checklist is DERIVED from real site state, never stored and
 * never ticked by hand: an item reads `done` only when the underlying
 * fact was observed (a starter is installed, the homepage layout is
 * published, no untouched example content remains, the site is
 * public). Items whose completion cannot be observed carry the
 * `guided` state — a link and an explanation, not a false checkmark.
 *
 * Exactly one actionable item is promoted to `next` — the first
 * not-done actionable item in checklist order — so the surface always
 * answers "what do I do now?" with a single honest answer.
 *
 * Role appropriateness: the handoff item is owner-only (it concerns
 * ownership of the site); everything else is staff work.
 */

export type GuidedSiteFacts = Readonly<{
  siteId: string
  siteName: string
  visibility: 'public' | 'coming-soon' | 'private'
  publicOrigin: string
  starterInstalled: boolean
  starterId: string | null
  /** The installed starter's own default site name, when known. */
  starterDefaultName: string | null
  pagesCount: number
  articlesCount: number
  layoutsCount: number
  publishedLayoutsCount: number
  hasPublishedHome: boolean
  homeLayoutId: string | null
  hasContactPath: boolean
  hasPublicForm: boolean
  examplesRemovable: number
  examplesProtectedEdited: number
}>

export type ChecklistState = 'done' | 'next' | 'todo' | 'guided'

export type ChecklistItem = Readonly<{
  id: string
  label: string
  detail: string
  state: ChecklistState
  href: string
  audience: 'staff' | 'owner'
}>

type RawItem = Omit<ChecklistItem, 'state'> & { observed: boolean | null }

export function buildSetupChecklist(
  facts: GuidedSiteFacts,
  role: 'owner' | 'administrator' | 'staff',
): ChecklistItem[] {
  const raw: RawItem[] = [
    {
      id: 'choose-design',
      label: 'Choose a starter design',
      detail: facts.starterInstalled
        ? 'A complete starter design is installed on this site.'
        : facts.layoutsCount > 0
          ? 'This site already has page designs, even though no starter was installed.'
          : 'Pick a complete starter or a draft design from the catalog below — you can change everything later.',
      href: '/guided-setup#catalog',
      audience: 'staff',
      observed: facts.starterInstalled || facts.layoutsCount > 0,
    },
    {
      id: 'publish-home',
      label: 'Publish your homepage',
      detail: facts.hasPublishedHome
        ? 'Your homepage is published — visitors can read it.'
        : 'Your homepage is still a draft. Open it in the builder, review it, and choose Publish Live.',
      href: facts.homeLayoutId ? `/builder/${facts.homeLayoutId}` : '/guided-setup#catalog',
      audience: 'staff',
      observed: facts.hasPublishedHome,
    },
    {
      id: 'personalize',
      label: 'Make the content yours',
      detail:
        facts.examplesProtectedEdited > 0
          ? `You have edited ${facts.examplesProtectedEdited} example item(s) — edited content is always kept.`
          : facts.starterInstalled
            ? 'Replace the example writing and images with your own. Anything you edit is protected from example cleanup.'
            : 'Write your first post or page so the site has something of yours on it.',
      href: '/admin/collections/content/create?contentType=article',
      audience: 'staff',
      observed:
        facts.examplesProtectedEdited > 0 || (!facts.starterInstalled && facts.articlesCount > 0),
    },
    {
      id: 'branding',
      label: 'Set your site name and identity',
      detail:
        facts.starterInstalled &&
        facts.starterDefaultName &&
        facts.siteName === facts.starterDefaultName
          ? `This site still uses the starter's name (“${facts.starterDefaultName}”). Rename it to your own in site settings.`
          : 'Your site carries its own name. Colors and design tokens live in the Theme Center.',
      href: '/admin/capabilities',
      audience: 'staff',
      observed:
        !facts.starterInstalled ||
        !facts.starterDefaultName ||
        facts.siteName !== facts.starterDefaultName,
    },
    {
      id: 'contact',
      label: 'Give visitors a way to reach you',
      detail:
        facts.hasContactPath || facts.hasPublicForm
          ? 'A contact path is live: a contact page or a public form visitors can submit.'
          : 'No contact page or public form exists yet. Add a form so visitors can reach you — submissions land in your admin, not a third-party inbox.',
      href: '/admin/collections/form-definitions',
      audience: 'staff',
      observed: facts.hasContactPath || facts.hasPublicForm,
    },
    ...(facts.starterInstalled
      ? [
          {
            id: 'remove-examples',
            label: 'Remove the example content',
            detail:
              facts.examplesRemovable > 0
                ? `${facts.examplesRemovable} untouched example item(s) are still on this site. Removing examples never deletes anything you edited.`
                : 'No untouched example content remains on this site.',
            href: '/guided-setup#examples',
            audience: 'staff' as const,
            observed: facts.examplesRemovable === 0,
          },
        ]
      : []),
    {
      id: 'visibility',
      label: 'Decide who can see the site',
      detail:
        facts.visibility === 'public'
          ? 'Your site is public: anyone can read its published pages.'
          : 'Your site is not public yet. Coming-soon and private are fine while you work — make it public when you are ready for visitors.',
      href: '/guided-setup#visibility',
      audience: 'staff',
      observed: facts.visibility === 'public',
    },
    ...(role === 'owner'
      ? [
          {
            id: 'handoff',
            label: 'Keep your handoff kit',
            detail:
              'Your handoff kit below records who owns this site, where everything lives, and how to export it. Save a copy somewhere safe.',
            href: '/guided-setup#handoff',
            audience: 'owner' as const,
            observed: null,
          },
        ]
      : []),
  ]

  let nextAssigned = false
  return raw.map((item) => {
    let state: ChecklistState
    if (item.observed === null) {
      state = 'guided'
    } else if (item.observed) {
      state = 'done'
    } else if (!nextAssigned) {
      state = 'next'
      nextAssigned = true
    } else {
      state = 'todo'
    }
    const { observed: _observed, ...rest } = item
    return { ...rest, state }
  })
}
