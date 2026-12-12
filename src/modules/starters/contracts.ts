import type { LayoutBlock } from '../public/page-builder'
import type { ThemeId } from '../public/contracts'
import type { ModuleId } from '../module-registry'
import type { FormField } from '../audience/contracts'

export type StarterId =
  | 'publication-community'
  | 'campaign-commerce'
  // SITE-02 PX-13 flagship catalog, first tranche (one kit per draft
  // §6 journey). The two starters above predate the tranche; the
  // publication journey's tranche kit is `magazine` below (a food &
  // culture magazine — a different publication than the civic
  // chronicle `publication-community` ships).
  | 'local-services'
  | 'restaurant-cafe'
  | 'agency-consulting'
  | 'creator-portfolio'
  | 'podcast-media'
  | 'magazine'
  | 'retail-storefront'
  | 'professional-practice'
  | 'nonprofit'
  | 'membership-community'
  | 'events-venue'
  | 'saas-launch'

/**
 * A provider configuration a starter can use but does not need in
 * order to install (SITE-02 PX-11). Providers are probed by the
 * service layer (e.g. `payment-provider` ⇔ a merchant connection
 * exists for the site); an unconfigured provider is a preflight
 * warning carrying this exact next action — never a silent dead
 * feature after install. This is the mechanism PX-04 filed its
 * appointment-CTA item forward to: a template that offers a
 * provider-backed action declares the requirement here and preflight
 * surfaces it before anything is installed.
 */
export type StarterProviderRequirement = {
  id: string
  label: string
  nextAction: string
}

/**
 * The capability declaration a starter ships with (SITE-02 PX-11,
 * draft §6 capability preflight). Data only — no code, no schema
 * changes. Evaluated by `evaluateStarterPreflight` against the target
 * install before any install mutation; see starters/preflight.ts.
 */
export type StarterRequirements = {
  /**
   * Semver range the starter's layouts need from the presentation
   * contract, checked against RENEGADE_PRESENTATION_VERSION with the
   * same `satisfies` discipline theme packages declare by.
   */
  presentation: string
  /** Modules the starter cannot function without. Absence refuses install. */
  requiredModules: readonly ModuleId[]
  /** Modules that enrich the starter. Absence warns, never refuses. */
  optionalModules: readonly ModuleId[]
  /**
   * Collections that must be registered on the target install.
   * Absence refuses install and names the owning module when one
   * exists.
   */
  requiredCollections: readonly string[]
  /** Provider configuration the starter can use once installed. */
  optionalProviders: readonly StarterProviderRequirement[]
}

export type StarterMediaDef = {
  id: string
  title: string
  originalFilename: string
  mimeType: string
  kind: 'image' | 'cover' | 'thumbnail' | 'graphic'
  altText: string
  description: string
  creatorCredit: string
  licenseType: 'creative-commons' | 'owned' | 'public-domain' | 'licensed'
  governanceEnabled: boolean
  localAssetPath: string
  width: number
  height: number
  aspectRatio: number
}

export type StarterArticleDef = {
  title: string
  slug: string
  canonicalPath: string
  summary: string
  body: string
  tags: string[]
  publishedAt: string
  commentsPolicy: 'open' | 'closed'
}

export type StarterPageDef = {
  title: string
  slug: string
  canonicalPath: string
  summary: string
  body: string
  status: 'published' | 'draft'
}

export type StarterProductDef = {
  name: string
  slug: string
  canonicalPath: string
  summary: string
  description: string
  kind: 'physical'
  priceMinor: string
  currency: string
  sku: string
  weightGrams: number
  mediaAssetId?: string
  inventoryQuantity: number
}

export type StarterDonationCampaignDef = {
  title: string
  slug: string
  purpose: string
  goalMinor: string
  currency: string
  suggestedTiersMinor: string[]
  complianceDisclosure: string
}

export type StarterMemberDef = {
  email: string
  displayName: string
  handle: string
  bio: string
  roleTitle: string
}

export type StarterLayoutDef = {
  path: string
  name: string
  surface: 'page' | 'template' | 'pattern' | 'global'
  slot: 'main' | 'header' | 'footer' | 'announcement' | 'cta'
  category?: string
  blocks: LayoutBlock[]
  status: 'published' | 'draft'
}

/**
 * A working form a starter installs (SITE-02 PX-13). The catalog
 * kits' primary journeys end in a recorded lead — a quote request, a
 * reservation inquiry, a waitlist signup — so the form is part of the
 * starter, installed through the same pipeline as its pages: a
 * `form-definitions` record plus a published `form-schemas` snapshot
 * carrying these fields and intake actions. Layout blocks reference
 * the form with a `form` prop whose id is `starter-form:<ref>`; the
 * installer binds that reference to the created record, and
 * post-install verification proves the form resolves publicly for
 * its own site (and only its own site) through `loadPublicForm`.
 * Intake actions are the audience runtime's supported set
 * (`create-contact`, `create-task`) — the lead lands as a contact
 * and a follow-up task for the site owner, exactly as PX-09 proved.
 */
export type StarterFormDef = {
  /** Local reference layouts bind to: `starter-form:<ref>`. */
  ref: string
  name: string
  title: string
  template: string
  publicPath: string
  consentText: string
  consentRevision: string
  fields: FormField[]
  actions: Array<
    | { type: 'create-contact'; emailField: string; nameField: string }
    | { type: 'create-task'; title: string }
  >
}

export type StarterDefinition = {
  id: StarterId
  name: string
  archetype:
    | 'publication'
    | 'campaign'
    | 'local-services'
    | 'restaurant'
    | 'agency'
    | 'creator'
    | 'podcast'
    | 'magazine'
    | 'retail'
    | 'professional-practice'
    | 'nonprofit'
    | 'membership'
    | 'events'
    | 'saas'
  version: string
  themeId: ThemeId
  description: string
  summary: string
  features: string[]
  /** Capability declaration checked by preflight before install (PX-11). */
  requirements: StarterRequirements
  navigation: {
    primary: Array<{ label: string; href: string }>
    footer: Array<{ label: string; href: string }>
  }
  siteSettings: {
    siteName: string
    siteDescription: string
    footerText: string
    themeId: ThemeId
    themeTokens?: Record<string, string>
  }
  media: StarterMediaDef[]
  pages: StarterPageDef[]
  articles: StarterArticleDef[]
  members: StarterMemberDef[]
  templates: StarterLayoutDef[]
  patterns: StarterLayoutDef[]
  globals: StarterLayoutDef[]
  layouts: StarterLayoutDef[]
  products?: StarterProductDef[]
  donationCampaign?: StarterDonationCampaignDef
  /** Working forms installed with the starter (SITE-02 PX-13). */
  forms?: StarterFormDef[]
}

export type StarterInstallStatus = {
  installed: boolean
  starterId?: StarterId
  version?: string
  siteId: string
  installedAt?: string
  upgradable: boolean
  availableUpgradeVersion?: string
  stats: {
    pagesCount: number
    articlesCount: number
    templatesCount: number
    patternsCount: number
    globalsCount: number
    productsCount: number
    donationsCount: number
  }
}
