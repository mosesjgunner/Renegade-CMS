import { createHash } from 'node:crypto'
import { AppSpecSchema, canonicalAppJSON, type AppSpec } from './contracts'
import { androidToolchain } from './android-template'
import { appleSourceToolchain } from './ios-template'

type Source = { files: Record<string, Buffer>; digest: string; specDigest: string }
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
type CheckStatus = 'source-inspected' | 'declared' | 'not-verified' | 'missing'
type Check = { id: string; status: CheckStatus; action: string }
/** Derive a local review packet from canonical AppSpec and trusted generated
 * project bytes. Neither source inspection nor an owner statement is a
 * platform or independent signed-package acceptance receipt. */
export function draftSubmissionPacket(
  value: AppSpec,
  specDigest: string,
  platform: 'android' | 'ios',
  project?: Source,
) {
  const spec = AppSpecSchema.parse(value)
  if (sha(canonicalAppJSON(spec)) !== specDigest) throw Error('App specification digest mismatch.')
  const packageId = platform === 'android' ? spec.androidId : spec.iosId
  if (!packageId) throw Error('Platform is not configured for this app.')
  let source: null | {
    digest: string
    permissions: string[]
    toolchain: typeof androidToolchain | typeof appleSourceToolchain
    manifestDigest: string
  } = null
  if (project) {
    if (project.specDigest !== specDigest) throw Error('Wrong source project.')
    const entries = Object.entries(project.files)
      .filter(([path]) => path !== 'renegade-inputs.json')
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, bytes]) => ({ path, sha256: sha(bytes), bytes: bytes.length }))
    if (sha(canonicalAppJSON(entries)) !== project.digest)
      throw Error('Source project integrity check failed.')
    const manifest =
      platform === 'android'
        ? project.files['app/src/main/AndroidManifest.xml']
        : project.files['Renegade/Info.plist']
    if (!manifest) throw Error('Source manifest missing.')
    const permissions =
      platform === 'android'
        ? [
            ...new Set(
              [
                ...manifest
                  .toString()
                  .matchAll(/<uses-permission\s+android:name="([A-Za-z0-9_.]+)"/g),
              ].map((m) => m[1]),
            ),
          ].sort()
        : [
            ...new Set(
              Object.entries(project.files)
                .filter(([path]) => path.endsWith('/InfoPlist.strings'))
                .flatMap(([, bytes]) =>
                  [
                    ...bytes
                      .toString()
                      .matchAll(
                        /"(NSCameraUsageDescription|NSMicrophoneUsageDescription|NSPhotoLibraryUsageDescription)"\s*=/g,
                      ),
                  ].map((m) => m[1]),
                ),
            ),
          ].sort()
    source = {
      digest: project.digest,
      permissions,
      toolchain: platform === 'android' ? androidToolchain : appleSourceToolchain,
      manifestDigest: sha(manifest),
    }
  }
  const checks: Check[] = [
    {
      id: 'source-manifest',
      status: source ? 'source-inspected' : 'missing',
      action: 'Inspect generated platform source; source is not a built manifest.',
    },
    {
      id: 'listing-locales',
      status: 'declared',
      action:
        'Complete localized listing, description, release notes, screenshots and accessibility notes in the current console.',
    },
    {
      id: 'policy-links',
      status: 'declared',
      action: 'Verify the declared support and privacy URLs on the real public site.',
    },
    {
      id: 'age-content-rating',
      status: spec.metadata.ageRating === 'unrated' ? 'missing' : 'declared',
      action:
        'Complete the current platform rating questionnaire; declared rating is not a provider result.',
    },
    {
      id: 'built-permissions',
      status: 'not-verified',
      action:
        'Inspect permissions, entitlements and SDK inventory from the independently verified signed artifact; compare actual traffic with disclosures.',
    },
    {
      id: 'independent-signer',
      status: 'not-verified',
      action:
        'Verify package identity, version, channel, certificate lineage, artifact bytes and independent signature.',
    },
    {
      id: 'reviewer-access',
      status: 'not-verified',
      action:
        'Arrange limited reviewer access and verify login, deletion and revocation on an installed app.',
    },
    {
      id: 'community-and-moderation',
      status: 'not-verified',
      action:
        'Verify UGC reporting, blocking, terms, deletion and moderation on installed app when enabled.',
    },
    {
      id: 'commerce-and-regions',
      status: 'not-verified',
      action:
        'Check current storefront and regional policy and real sandbox purchase/refund/restoration before enabling sales.',
    },
    {
      id: 'unique-functionality',
      status: 'not-verified',
      action:
        'Independent reviewer compares distinct branded apps, their installed workflows and platform template rules.',
    },
    {
      id: 'console-assets-and-policy',
      status: 'not-verified',
      action:
        'Check current screenshot dimensions, platform requirements, SDK targets, data safety and privacy labels; no live console lookup performed.',
    },
    {
      id: 'submission-outcome',
      status: 'not-verified',
      action:
        'Manually submit through the authorized store only after review; export alone never indicates acceptance.',
    },
  ]
  return {
    schema: 1 as const,
    siteId: spec.siteId,
    appId: spec.appId,
    audience: spec.audience,
    origin: spec.origin,
    specRevision: spec.revision,
    specDigest,
    platform,
    packageId,
    versionName: spec.versionName,
    versionCode: spec.versionCode,
    listing: {
      name: spec.name,
      shortName: spec.shortName,
      locale: spec.locale,
      locales: spec.locales,
      ageRating: spec.metadata.ageRating,
      supportUrl: new URL(spec.metadata.supportPath, spec.origin).href,
      privacyUrl: new URL(spec.metadata.privacyPath, spec.origin).href,
    },
    declaredUsage: spec.usageDescriptions,
    features: spec.features,
    source,
    artifact: null,
    submission: { state: 'not-submitted' as const },
    readiness: 'blocked' as const,
    checks,
  }
}
