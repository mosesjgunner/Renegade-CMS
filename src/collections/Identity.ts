import type { CollectionConfig } from 'payload'
import { creatorCapabilities, creatorQuotaKeys } from '../modules/creator-studio/policy-values'
import {
  operatorAllSitesAccess,
  operatorSiteReadAccess,
  operatorSiteCreateAccess,
  operatorSiteUpdateAccess,
  operatorMemberScopeAccess,
  resolveOperatorGrantContext,
} from '../modules/operations/operator-grants'

import {
  canonicalSlug,
  capabilityFields,
  communityHandle,
  enforceSiteTenantBoundary,
  moderationStateOptions,
  publicationStatusOptions,
  visibilityOptions,
} from './canonical-shared'

const identityStoreAccess: NonNullable<CollectionConfig['access']> = {
  create: () => false,
  update: () => false,
  delete: () => false,
  read: async ({ req }) =>
    (await resolveOperatorGrantContext(req.payload, req.user, req)).isGlobalOwner,
}

export const Brands: CollectionConfig = {
  slug: 'brands',
  admin: { useAsTitle: 'name', group: 'Publishing' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: () => true,
    update: operatorSiteUpdateAccess,
  },
  hooks: { beforeChange: [enforceSiteTenantBoundary([])] },
  fields: [
    { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
    { name: 'name', type: 'text', required: true },
    { name: 'legalName', type: 'text' },
    {
      name: 'kind',
      type: 'select',
      required: true,
      defaultValue: 'organization',
      options: ['organization', 'personal'],
    },
    { name: 'tagline', type: 'text' },
    { name: 'mission', type: 'textarea' },
    { name: 'description', type: 'textarea' },
    { name: 'bio', type: 'textarea' },
    { name: 'logo', type: 'relationship', relationTo: 'media-assets' },
    { name: 'favicon', type: 'relationship', relationTo: 'media-assets' },
    { name: 'colors', type: 'json' },
    { name: 'typography', type: 'json' },
    { name: 'contactDefaults', type: 'json' },
    { name: 'socialDefaults', type: 'json' },
    { name: 'primaryAuthor', type: 'relationship', relationTo: 'authors' },
    { name: 'audience', type: 'textarea' },
    { name: 'voice', type: 'textarea' },
    { name: 'vocabulary', type: 'json' },
    { name: 'avoidedPhrases', type: 'json' },
    { name: 'graphicStyle', type: 'textarea' },
    { name: 'seoDefaults', type: 'json' },
    { name: 'socialDefaultsOverride', type: 'json' },
    { name: 'newsletterDefaults', type: 'json' },
    { name: 'disclosures', type: 'textarea' },
    { name: 'structuredDataDefaults', type: 'json' },
  ],
}

export const memberAccountStates = [
  'pending',
  'active',
  'restricted',
  'suspended',
  'deactivated',
  'deletion-pending',
  'deleted',
] as const

export const Members: CollectionConfig = {
  slug: 'members',
  admin: { useAsTitle: 'displayName', group: 'Community' },
  access: {
    ...operatorMemberScopeAccess('id'),
    create: async ({ req }) =>
      (await resolveOperatorGrantContext(req.payload, req.user, req)).isGlobalOwner,
    delete: async ({ req }) =>
      (await resolveOperatorGrantContext(req.payload, req.user, req)).isGlobalOwner,
  },
  fields: [
    { name: 'displayName', type: 'text', required: true },
    {
      name: 'email',
      type: 'email',
      unique: true,
      index: true,
      access: {
        read: async ({ req }) =>
          (await resolveOperatorGrantContext(req.payload, req.user, req)).isGlobalOwner,
        update: async ({ req }) =>
          (await resolveOperatorGrantContext(req.payload, req.user, req)).isGlobalOwner,
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'pending',
      options: [...memberAccountStates],
      admin: {
        description:
          'Canonical account lifecycle state. Changes here must go through the account-state service so sessions, notices, and audit stay consistent.',
      },
    },
    { name: 'disabledAt', type: 'date' },
    { name: 'archivedAt', type: 'date' },
    { name: 'restrictedAt', type: 'date' },
    { name: 'suspendedAt', type: 'date' },
    { name: 'deactivatedAt', type: 'date' },
    { name: 'deletionPendingAt', type: 'date' },
    { name: 'deletedAt', type: 'date' },
    { name: 'exportRequestedAt', type: 'date' },
    { name: 'deletionRequestedAt', type: 'date' },
    { name: 'verifiedEmailAt', type: 'date' },
    { name: 'moderationReason', type: 'textarea', admin: { readOnly: true } },
    {
      name: 'stateReason',
      type: 'textarea',
      admin: { readOnly: true, description: 'Reason recorded for the current account state.' },
    },
  ],
}

/** Site-scoped community roles are distinct from the Payload administrator `users.role`. */
export const MemberSiteRoles: CollectionConfig = {
  slug: 'member-site-roles',
  admin: { useAsTitle: 'role', group: 'Community' },
  access: {
    create: async (args) => args.req.user?.role === 'owner' && operatorSiteCreateAccess(args),
    delete: async (args) => args.req.user?.role === 'owner' && operatorSiteReadAccess(args),
    read: operatorSiteReadAccess,
    update: async (args) => args.req.user?.role === 'owner' && operatorSiteUpdateAccess(args),
  },
  hooks: {
    afterChange: [
      async ({ doc, previousDoc, operation, req }) => {
        const id = (value: unknown) =>
          typeof value === 'object' && value !== null && 'id' in value
            ? String(value.id)
            : String(value ?? '')
        const before =
          operation === 'update' && previousDoc
            ? {
                site: id(previousDoc.site),
                member: id(previousDoc.member),
                role: previousDoc.role,
                creatorCapabilities: previousDoc.creatorCapabilities,
                creatorQuotaOverride: previousDoc.creatorQuotaOverride,
              }
            : null
        const after = {
          site: id(doc.site),
          member: id(doc.member),
          role: doc.role,
          creatorCapabilities: doc.creatorCapabilities,
          creatorQuotaOverride: doc.creatorQuotaOverride,
        }
        if (JSON.stringify(before) === JSON.stringify(after)) return doc
        await req.payload.create({
          collection: 'identity-audit-events',
          data: {
            member: after.member,
            event: operation === 'create' ? 'site-role.granted' : 'site-role.changed',
            details: { roleRecordId: doc.id, actorUserId: req.user?.id ?? null, before, after },
          },
          overrideAccess: true,
          req,
        })
        return doc
      },
    ],
    afterDelete: [
      async ({ doc, req }) => {
        const id = (value: unknown) =>
          typeof value === 'object' && value !== null && 'id' in value
            ? String(value.id)
            : String(value ?? '')
        await req.payload.create({
          collection: 'identity-audit-events',
          data: {
            member: id(doc.member),
            event: 'site-role.revoked',
            details: {
              roleRecordId: doc.id,
              actorUserId: req.user?.id ?? null,
              before: { site: id(doc.site), member: id(doc.member), role: doc.role },
              after: null,
            },
          },
          overrideAccess: true,
          req,
        })
        return doc
      },
    ],
  },
  fields: [
    { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
    { name: 'member', type: 'relationship', relationTo: 'members', required: true, index: true },
    {
      name: 'role',
      type: 'select',
      required: true,
      defaultValue: 'member',
      options: ['member', 'trusted', 'contributor', 'moderator', 'community-manager'],
    },
    { name: 'grantedByUserId', type: 'text' },
    {
      name: 'creatorCapabilities',
      type: 'json',
      admin: {
        description: `JSON array of explicitly granted names: ${creatorCapabilities.join(', ')}.`,
      },
      validate: (value: unknown) =>
        value == null ||
        (Array.isArray(value) &&
          value.every(
            (item) =>
              typeof item === 'string' && (creatorCapabilities as readonly string[]).includes(item),
          ) &&
          new Set(value).size === value.length) ||
        'Use a JSON array of unique creator capability names.',
    },
    {
      name: 'creatorQuotaOverride',
      type: 'json',
      admin: {
        description: `Optional JSON object with nonnegative integer limits: ${creatorQuotaKeys.join(', ')}.`,
      },
      validate: (value: unknown) =>
        value == null ||
        (typeof value === 'object' &&
          !Array.isArray(value) &&
          Object.entries(value).every(
            ([key, limit]) =>
              (creatorQuotaKeys as readonly string[]).includes(key) &&
              typeof limit === 'number' &&
              Number.isSafeInteger(limit) &&
              limit >= 0,
          )) ||
        'Use nonnegative integer creator quota limits.',
    },
  ],
  indexes: [{ fields: ['site', 'member'], unique: true }],
}

export const LinkedIdentities: CollectionConfig = {
  slug: 'linked-identities',
  admin: { useAsTitle: 'externalSubject', group: 'Community', hidden: true },
  access: identityStoreAccess,
  fields: [
    { name: 'member', type: 'relationship', relationTo: 'members', required: true, index: true },
    {
      name: 'kind',
      type: 'select',
      required: true,
      options: ['passkey', 'oauth', 'social', 'wallet', 'email-magic-link'],
    },
    { name: 'providerKey', type: 'text', required: true, index: true },
    { name: 'externalSubject', type: 'text', required: true, index: true },
    { name: 'verifiedAt', type: 'date' },
    { name: 'revokedAt', type: 'date' },
    { name: 'expiresAt', type: 'date' },
    { name: 'metadata', type: 'json' },
  ],
  indexes: [{ fields: ['providerKey', 'externalSubject'], unique: true }],
}
/**
 * ACQ-01E — member invites (charter §8; owner ruling 2026-12-16).
 *
 * A member invite is its OWN system, deliberately separate from the
 * commerce referral/affiliate machinery: invites are not affiliate
 * links, carry no points, no commission and no payout, and share no
 * code, vocabulary or storage with `commerce/referral-*`. The public
 * token is random (`inv_…`, 256 bits), only its SHA-256 hash is
 * stored, it is revocable per link by the inviting member or an
 * operator, and it is scoped to one site inside this one install —
 * it grants no cross-instance identity and no private-group bypass.
 * Reporting is aggregate-only (`visitCount` / `joinCount`); the
 * inviter never sees who joined (the dedupe ledger below is
 * identity-store private). Invites exist only when a member
 * explicitly creates one — there is no default tokenized link, no
 * contact upload and no auto-invite.
 */
export const MemberInvites: CollectionConfig = {
  slug: 'member-invites',
  admin: { useAsTitle: 'label', group: 'Community' },
  access: {
    // Created and revoked only through the invite service
    // (overrideAccess) or by an operator revoking in the admin.
    create: () => false,
    delete: () => false,
    read: operatorSiteReadAccess,
    update: operatorSiteUpdateAccess,
  },
  fields: [
    { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
    {
      name: 'inviter',
      type: 'relationship',
      relationTo: 'members',
      required: true,
      index: true,
      admin: { description: 'The member who explicitly created this invite.' },
    },
    {
      name: 'tokenHash',
      type: 'text',
      required: true,
      unique: true,
      admin: {
        readOnly: true,
        description:
          'SHA-256 of the random invite token. The token itself is shown once at creation and never stored.',
      },
    },
    {
      name: 'label',
      type: 'text',
      admin: { description: 'The inviter’s own label for this link.' },
    },
    {
      name: 'landingPath',
      type: 'text',
      required: true,
      defaultValue: '/',
      admin: {
        description:
          'Same-site path the invite lands on. Validated as a safe same-site path at creation and again at resolution.',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'active',
      options: ['active', 'revoked'],
      admin: { description: 'Revoked stops resolving immediately.' },
    },
    { name: 'expiresAt', type: 'date', admin: { description: 'Optional hard expiry.' } },
    { name: 'revokedAt', type: 'date', admin: { readOnly: true } },
    {
      name: 'visitCount',
      type: 'number',
      defaultValue: 0,
      admin: {
        readOnly: true,
        description: 'Countable human visits only. Aggregate; no visitor identifier is stored.',
      },
    },
    {
      name: 'joinCount',
      type: 'number',
      defaultValue: 0,
      admin: {
        readOnly: true,
        description:
          'Confirmed new-member joins attributed to this invite, deduplicated per member. Aggregate only — never who joined.',
      },
    },
    { name: 'lastVisitAt', type: 'date', admin: { readOnly: true } },
    { name: 'lastJoinAt', type: 'date', admin: { readOnly: true } },
  ],
}
/**
 * ACQ-01E — invite join dedupe ledger. One row per (invite, member)
 * so a join is counted exactly once and self-invites never count.
 * Identity-store private: neither the inviter nor operators read
 * this through the admin; only the aggregate `joinCount` on the
 * invite is ever reported.
 */
export const MemberInviteJoins: CollectionConfig = {
  slug: 'member-invite-joins',
  admin: { useAsTitle: 'id', group: 'Community', hidden: true },
  access: identityStoreAccess,
  indexes: [{ fields: ['invite', 'member'], unique: true }],
  fields: [
    {
      name: 'invite',
      type: 'relationship',
      relationTo: 'member-invites' as never,
      required: true,
      index: true,
    },
    { name: 'member', type: 'relationship', relationTo: 'members', required: true, index: true },
    { name: 'joinedAt', type: 'date', required: true },
  ],
}
export const MemberSessions: CollectionConfig = {
  slug: 'member-sessions',
  admin: { useAsTitle: 'id', group: 'Community', hidden: true },
  access: identityStoreAccess,
  fields: [
    { name: 'member', type: 'relationship', relationTo: 'members', required: true, index: true },
    { name: 'tokenHash', type: 'text', required: true, unique: true },
    { name: 'expiresAt', type: 'date', required: true, index: true },
    { name: 'revokedAt', type: 'date' },
    { name: 'lastSeenAt', type: 'date' },
    { name: 'deviceLabel', type: 'text' },
    {
      name: 'createdFrom',
      type: 'select',
      required: true,
      options: ['magic-link', 'passkey', 'oauth', 'wallet', 'recovery'],
    },
  ],
}
export const IdentityTokens: CollectionConfig = {
  slug: 'identity-tokens',
  admin: { useAsTitle: 'purpose', group: 'Community', hidden: true },
  access: identityStoreAccess,
  fields: [
    {
      name: 'purpose',
      type: 'select',
      required: true,
      options: [
        'magic-link-sign-in',
        'identity-link',
        'wallet-nonce',
        'passkey-registration',
        'passkey-authentication',
      ],
    },
    { name: 'tokenHash', type: 'text', required: true, unique: true },
    { name: 'emailHash', type: 'text', index: true },
    { name: 'member', type: 'relationship', relationTo: 'members', index: true },
    { name: 'browserBindingHash', type: 'text' },
    { name: 'expiresAt', type: 'date', required: true, index: true },
    { name: 'consumedAt', type: 'date' },
    { name: 'metadata', type: 'json' },
  ],
}
export const MemberRecoveryCodes: CollectionConfig = {
  slug: 'member-recovery-codes',
  admin: { useAsTitle: 'id', group: 'Community', hidden: true },
  access: identityStoreAccess,
  fields: [
    { name: 'member', type: 'relationship', relationTo: 'members', required: true, index: true },
    { name: 'codeHash', type: 'text', required: true, unique: true },
    { name: 'usedAt', type: 'date' },
  ],
}
export const IdentityAuditEvents: CollectionConfig = {
  slug: 'identity-audit-events',
  admin: { useAsTitle: 'event', group: 'Community', hidden: true },
  access: { ...identityStoreAccess, read: operatorMemberScopeAccess().read },
  fields: [
    { name: 'member', type: 'relationship', relationTo: 'members', index: true },
    { name: 'event', type: 'text', required: true, index: true },
    {
      name: 'details',
      type: 'json',
      // Profile history includes private before/after values. Scoped staff may see
      // event metadata, but private history uses the owner/self-service boundary.
      access: {
        read: async ({ req }) =>
          (await resolveOperatorGrantContext(req.payload, req.user, req)).isGlobalOwner,
      },
    },
  ],
}
export const Profiles: CollectionConfig = {
  slug: 'profiles',
  admin: { useAsTitle: 'displayName', group: 'Community' },
  // Public reads use the versioned projection service. Payload REST/GraphQL
  // must never serialize the underlying preferences or field audience map.
  access: identityStoreAccess,
  fields: [
    {
      name: 'member',
      type: 'relationship',
      relationTo: 'members',
      required: true,
      unique: true,
      index: true,
    },
    { name: 'displayName', type: 'text', required: true },
    {
      name: 'handle',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      validate: communityHandle,
      admin: {
        description: 'Public handle; changes require an explicit member self-service request.',
      },
    },
    { name: 'handleChangedAt', type: 'date' },
    {
      name: 'handleHistory',
      type: 'json',
      admin: {
        description:
          'Append-only prior handles with change timestamps so old references can redirect.',
      },
    },
    { name: 'avatar', type: 'relationship', relationTo: 'media-assets' },
    { name: 'cover', type: 'relationship', relationTo: 'media-assets' },
    { name: 'avatarAlt', type: 'text' },
    { name: 'coverAlt', type: 'text' },
    { name: 'locale', type: 'text' },
    { name: 'timeZone', type: 'text' },
    { name: 'discoveryOptOut', type: 'checkbox', defaultValue: false },
    { name: 'bio', type: 'textarea' },
    { name: 'links', type: 'json' },
    {
      name: 'preferences',
      type: 'json',
      admin: { description: 'Private member self-service preferences.' },
    },
    {
      name: 'visibility',
      type: 'select',
      required: true,
      defaultValue: 'public',
      options: visibilityOptions,
    },
    {
      name: 'fieldAudience',
      type: 'json',
      admin: { description: 'Audience per public profile field.' },
    },
    { name: 'layoutTheme', type: 'json' },
  ],
}

export const Spaces: CollectionConfig = {
  slug: 'spaces',
  admin: { useAsTitle: 'canonicalPath', group: 'Community' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: operatorSiteReadAccess,
    update: operatorSiteUpdateAccess,
  },
  hooks: { beforeChange: [enforceSiteTenantBoundary([])] },
  fields: [
    { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
    // RC2-DEBT-01: the profile is the one canonical member-home record.
    // A space is only the per-site presence of that profile — identity
    // fields (member, handle, displayName, avatar, cover, bio,
    // visibility, fieldAudience, layoutTheme) live on the profile and
    // are never duplicated here; resolve them through this relation.
    { name: 'profile', type: 'relationship', relationTo: 'profiles', required: true, index: true },
    { name: 'creatorDescription', type: 'textarea', maxLength: 2000 },
    {
      name: 'canonicalPath',
      type: 'text',
      required: true,
      defaultValue: '/members/',
    },
    ...capabilityFields(),
    { name: 'providerOwnership', type: 'json' },
    {
      name: 'moderationState',
      type: 'select',
      required: true,
      defaultValue: 'clear',
      options: moderationStateOptions,
    },
    { name: 'suspendedAt', type: 'date' },
    { name: 'transferToMember', type: 'relationship', relationTo: 'members' },
    {
      name: 'transferState',
      type: 'select',
      defaultValue: 'none',
      options: ['none', 'pending', 'completed'],
    },
  ],
  indexes: [
    { fields: ['site', 'profile'], unique: true },
    { fields: ['site', 'canonicalPath'], unique: true },
  ],
}

export const Authors: CollectionConfig = {
  slug: 'authors',
  admin: { useAsTitle: 'displayName', group: 'Publishing' },
  access: {
    create: operatorAllSitesAccess,
    delete: operatorAllSitesAccess,
    read: () => true,
    update: operatorAllSitesAccess,
  },
  hooks: {
    beforeDelete: [
      async ({ id, req }) => {
        const references = await req.payload.find({
          collection: 'content',
          where: { 'authors.author': { equals: id } },
          depth: 0,
          limit: 1,
          overrideAccess: true,
        } as never)
        if (references.docs.length)
          throw new Error('This author is assigned to content and cannot be deleted.')
      },
    ],
  },
  fields: [
    { name: 'displayName', type: 'text', required: true },
    {
      name: 'slug',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      validate: canonicalSlug,
    },
    { name: 'member', type: 'relationship', relationTo: 'members', unique: true },
    { name: 'bio', type: 'textarea' },
    { name: 'avatar', type: 'relationship', relationTo: 'media-assets' },
    { name: 'website', type: 'text' },
    { name: 'socialLinks', type: 'json' },
  ],
}

export const Publications: CollectionConfig = {
  slug: 'publications',
  admin: { useAsTitle: 'name', group: 'Publishing' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: async (args) =>
      args.req.user
        ? operatorSiteReadAccess(args)
        : { and: [{ status: { equals: 'active' } }, { visibility: { equals: 'public' } }] },
    update: operatorSiteUpdateAccess,
  },
  hooks: {
    beforeChange: [
      enforceSiteTenantBoundary([
        { field: 'brand', collection: 'brands' },
        { field: 'space', collection: 'spaces' },
      ]),
    ],
  },
  fields: [
    { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
    { name: 'owner', type: 'relationship', relationTo: 'members', index: true },
    { name: 'space', type: 'relationship', relationTo: 'spaces', index: true },
    { name: 'name', type: 'text', required: true },
    { name: 'slug', type: 'text', required: true, index: true, validate: canonicalSlug },
    { name: 'canonicalBasePath', type: 'text', required: true, defaultValue: '/blogs/' },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: publicationStatusOptions,
    },
    {
      name: 'visibility',
      type: 'select',
      required: true,
      defaultValue: 'public',
      options: visibilityOptions,
    },
    { name: 'brand', type: 'relationship', relationTo: 'brands' },
    { name: 'profile', type: 'relationship', relationTo: 'profiles' },
    {
      name: 'brandOverrides',
      type: 'json',
      admin: { description: 'Controlled presentation overrides; the brand remains canonical.' },
    },
    { name: 'themePreset', type: 'text' },
    { name: 'moderationPolicy', type: 'json' },
    { name: 'featurePolicy', type: 'json' },
    ...capabilityFields(),
    { name: 'navigation', type: 'json' },
    { name: 'feeds', type: 'json' },
    { name: 'seoDefaults', type: 'json' },
    { name: 'suspendedAt', type: 'date' },
    { name: 'archivedAt', type: 'date' },
    { name: 'archiveMessage', type: 'textarea' },
  ],
  indexes: [{ fields: ['site', 'slug'], unique: true }],
}

export const Relationships: CollectionConfig = {
  slug: 'relationships',
  admin: { useAsTitle: 'pairKey', group: 'Community' },
  access: {
    create: operatorSiteCreateAccess,
    delete: operatorSiteReadAccess,
    read: operatorSiteReadAccess,
    update: operatorSiteUpdateAccess,
  },
  hooks: {
    beforeValidate: [
      ({ data }) => {
        if (data?.subject && data?.object && data?.kind) {
          const site = data.site as string | { id?: string } | undefined
          const siteId = typeof site === 'string' ? site : site?.id
          const subject = data.subject as string | { id?: string }
          const subjectId = typeof subject === 'string' ? subject : subject.id
          const object = data.object as string | { value?: string | { id?: string } }
          const objectId =
            typeof object === 'string'
              ? object
              : typeof object.value === 'string'
                ? object.value
                : object.value?.id
          if (siteId && subjectId && objectId)
            data.pairKey = `${data.kind}:${siteId}:${subjectId}:${objectId}`
        }
        return data
      },
    ],
  },
  fields: [
    { name: 'site', type: 'relationship', relationTo: 'sites', required: true, index: true },
    { name: 'subject', type: 'relationship', relationTo: 'members', required: true, index: true },
    {
      name: 'object',
      type: 'relationship',
      relationTo: ['members', 'publications', 'content', 'albums', 'media-assets'],
      required: true,
      index: true,
    },
    {
      name: 'kind',
      type: 'select',
      required: true,
      options: [
        'follow',
        'friend',
        'block',
        'mute',
        'publication-membership',
        'content-association',
        'curation',
      ],
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'active',
      options: ['pending', 'active', 'blocked', 'archived'],
    },
    { name: 'role', type: 'select', options: ['owner', 'editor', 'author', 'moderator', 'member'] },
    {
      name: 'visibility',
      type: 'select',
      required: true,
      defaultValue: 'private',
      options: visibilityOptions,
    },
    { name: 'startedAt', type: 'date' },
    { name: 'endedAt', type: 'date' },
    {
      name: 'pairKey',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      admin: { readOnly: true },
    },
  ],
}
