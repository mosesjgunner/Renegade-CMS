import { describe, expect, it } from 'vitest'

import { loadConfig } from '../../src/modules/core/config'
import { composePayloadDomains } from '../../src/modules/core/payload-domains'
import { registeredPayloadDomains } from '../../src/modules/payload-domains'

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://user:password@localhost:5432/renegade_test',
  PAYLOAD_SECRET: 'a-valid-test-value-with-more-than-32-characters',
  APP_URL: 'http://localhost:3000',
  NETWORKING_ENABLED: 'true',
})
const expectedCollections =
  `users sites page-layouts execution-events operations-queue-samples api-clients api-request-records extension-records extension-surface-placements extension-custom-records extension-workflow-subscriptions extension-workflow-runs extension-commerce-facts extension-commerce-orders extension-commerce-entitlements extension-commerce-outbox extension-commerce-deliveries webhook-subscriptions webhook-deliveries integration-audit-events ai-connections ai-credentials ai-proposals ai-edit-requests ai-edit-spend brands members linked-identities member-sessions identity-tokens member-invite-joins member-invites member-recovery-codes identity-audit-events enterprise-idp-connections enterprise-idp-credentials renegade-id-trusted-issuers member-site-roles profiles spaces authors publications relationships team-memberships team-invitations team-audit-events editorial-assignments editorial-discussions editorial-comments work-conversations work-messages realtime-events realtime-presence media-assets media-asset-versions media-governance-incidents media-blobs media-variants media-upload-sessions sections categories topics tags series taxonomy-redirects public-redirects content-releases content article-family-content markdown-conversion-reports revision-records preview-tokens scheduled-publish-jobs books book-parts book-chapters book-editions podcast-shows podcast-seasons podcast-episodes podcast-guests podcast-guest-appearances podcast-episode-approvals podcast-studio-sessions podcast-recordings podcast-edit-projects podcast-renders podcast-assist-drafts podcast-guest-invites podcast-signalling-messages podcast-feed-tokens video-channels video-playlists videos video-assets video-captions interviews livestreams transcript-revisions media-jobs tts-outputs graphic-documents media-derivatives edit-sessions quick-capture-drafts social-accounts social-drafts social-network-variants social-queue-items social-publish-attempts external-posts campaigns calendar-entry-audits social-work-items social-saved-queries social-api-spend acquisition-links link-hubs link-hub-tiles social-inbound-events social-external-participants social-conversations social-interaction-items social-action-intents social-sync-checkpoints social-inbox-read-states social-saved-replies social-inbox-views social-inbox-settings social-inbox-audit social-inbox-ai-suggestions social-whatsapp-opt-ins social-whatsapp-templates social-account-groups social-review-comments social-listening-streams social-listening-observations social-listening-alerts social-metric-snapshots social-analytics-reports social-analytics-settings social-advocacy-items social-advocacy-enrollments social-advocacy-shares social-advocacy-handoffs social-advocacy-settings social-release-settings events timelines timeline-memberships sources albums creator-projects media-usages forum-sections forums discussions discussion-posts calendar-entries network-signing-keys remote-instances remote-actors remote-objects network-relationships inbound-network-activities outbound-network-deliveries network-delivery-attempts network-access-decisions network-audit-events renegade-peer-links syndicated-items renegade-deliveries form-definitions form-schemas form-submissions submission-attachments contacts organizations relationship-records contact-tags contact-taggings interaction-records relationship-notes deals-opportunities owner-assignments next-actions workflow-items audience-lists audience-segments audience-memberships subscriber-confirmation-tokens subscribers consent-events preferences suppressions email-messages email-templates delivery-identities email-deliveries email-delivery-events email-intents email-pauses migration-invitations telecom-messages telecom-deliveries telecom-delivery-events activity-events notifications notification-preferences notification-channels digest-definitions digest-runs delivery-receipts automation-definitions automation-runs automation-failures recipient-snapshots audience-frequency-policies audience-experiments analytics-events analytics-rollups metric-snapshots analytics-goals command-center-preferences experience-rules experience-variants experiments experiment-analyses experiment-decisions quality-policies quality-rules quality-scans quality-issues quality-exceptions quality-waivers quality-reports merchant-connections payment-method-capabilities products digital-delivery-grants digital-download-events catalog-import-runs carts promotions checkout-proposals inventory-reservations checkout-sessions payment-intents payment-attempts orders payment-webhook-events commerce-refunds commerce-disputes commerce-reconciliation-cases supporters entitlements plan-revisions subscriptions subscription-events donation-campaigns donation-intents donations donation-events pod-connections pod-jobs manual-fulfillment-packages market-sellers market-listings market-fees market-catalog-submissions monetization-profiles provider-connections external-revenue-evidence sponsor-advertisers sponsor-inventory sponsor-bookings representation-agreements ad-placements ad-deliveries rights-records license-offers license-grants service-slots service-bookings distribution-submissions`.split(
    ' ',
  )

expectedCollections.splice(
  expectedCollections.indexOf('analytics-events') + 1,
  0,
  'analytics-consent-records',
)
expectedCollections.splice(
  expectedCollections.indexOf('creator-projects') + 1,
  0,
  'media-edit-projects',
  'media-edit-exports',
  'external-video-sources',
  'youtube-channel-claims',
)

describe('Payload domain registration', () => {
  it('registers every existing collection, global, and task exactly once', () => {
    const registrations = registeredPayloadDomains(config)

    expect(registrations.collections.map(({ slug }) => slug)).toEqual([
      ...expectedCollections.slice(0, expectedCollections.indexOf('experiment-analyses')),
      'experiment-variants',
      'traffic-allocations',
      'experiment-assignments',
      'conversion-goals',
      'experiment-events',
      ...expectedCollections.slice(expectedCollections.indexOf('experiment-analyses')),
    ])
    expect(registrations.globals.map(({ slug }) => slug)).toEqual([
      'site-settings',
      'network-settings',
    ])
    expect(registrations.tasks.map(({ slug }) => slug).sort()).toEqual(
      [
        'operations-heartbeat',
        'operations-jobs-retention',
        'operations-queue-depth-sample',
        'operations-audit-retention',
        'operations-forced-failure',
        'operations-backup',
        'execution-outbox-dispatch',
        'execution-outbox-handle',
        'webhook-delivery-dispatch',
        'extension-commerce-deliver',
        'extension-workflow-run',
        'extension-workflow-dispatch',
        'editorial-publish',
        'creator-media-export',
        'creator-edit-proxy',
        'creator-synthetic-dub',
        'creator-transcript-assist',
        'media-upload-cleanup',
        'content-release-execute',
        'quality-scan',
        'media-import',
        'media-render',
        'media-transcribe',
        'media-tts',
        'media-usage-reconcile',
        'media-variant-generate',
        'network-delivery',
        'renegade-delivery',
        'social-publish',
        'social-action-execute',
        'social-analytics-poll-sweep',
        'social-analytics-summary',
        'social-digest',
        'social-inbound-project',
        'social-inbound-poll',
        'social-inbound-poll-sweep',
        'social-inbound-retention',
        'social-listening-sync',
        'social-listening-sync-sweep',
        'social-listening-digest',
        'audience-automation-resume',
        'audience-email-delivery',
        'audience-form-intake',
        'community-email-dispatch',
        'audience-newsletter-dispatch',
        'audience-telecom-delivery',
        'audience-telecom-dispatch',
        'commerce-abandon-checkouts',
        'commerce-process-payment-event',
        'commerce-reconcile-payments',
        'commerce-reconcile-subscriptions',
        'commerce-reconcile-referrals',
        'analytics-retention-cleanup',
        'analytics-rollup-aggregation',
        'community-message-attachment-scan',
        'community-message-attachment-cleanup',
        'audio-recipe-task',
        'video-process',
        'media-peaks',
        'graphic-render',
        'podcast-conform-track',
        'podcast-import-media',
        'podcast-recording-cleanup',
        'podcast-recording-finalize',
        'podcast-render',
        'podcast-transcribe',
        'migration-import-run',
        'app-builder-run',
      ].sort(),
    )
  })

  it('fails deterministically for duplicate IDs and slugs', () => {
    expect(() =>
      composePayloadDomains([
        { id: 'core', collections: [{ slug: 'sites' } as never] },
        { id: 'core', globals: [{ slug: 'settings' } as never] },
      ]),
    ).toThrow('Duplicate payload domain ID: core')
    expect(() =>
      composePayloadDomains([
        { id: 'one', collections: [{ slug: 'sites' } as never] },
        { id: 'two', collections: [{ slug: 'sites' } as never] },
      ]),
    ).toThrow('Duplicate collection slug: sites')
    expect(() =>
      composePayloadDomains([
        { id: 'one', globals: [{ slug: 'settings' } as never] },
        { id: 'two', globals: [{ slug: 'settings' } as never] },
      ]),
    ).toThrow('Duplicate global slug: settings')
    expect(() =>
      composePayloadDomains([
        { id: 'one', tasks: [{ slug: 'sync' } as never] },
        { id: 'two', tasks: [{ slug: 'sync' } as never] },
      ]),
    ).toThrow('Duplicate task slug: sync')
  })

  it('rejects empty domain IDs and definitions', () => {
    expect(() =>
      composePayloadDomains([{ id: '', collections: [{ slug: 'sites' } as never] }]),
    ).toThrow('Payload domain ID must not be empty')
    expect(() => composePayloadDomains([{ id: 'empty' }])).toThrow(
      'Payload domain "empty" has no registrations',
    )
  })
})
