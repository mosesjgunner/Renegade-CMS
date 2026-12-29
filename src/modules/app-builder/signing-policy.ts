import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  canonicalAppJSON,
  matchAttestation,
  validateBuildIntent,
  type AppSpec,
  type BuildIntent,
  type VerifiedScope,
} from './contracts'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const opaqueId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)
const channels = z.enum(['android-fixture', 'android-direct', 'play-upload', 'apple-export'])
const scope = {
  siteId: opaqueId,
  appId: opaqueId,
  audience: z.enum(['reader', 'staff']),
}
const SigningProfileSchema = z.strictObject({
  ...scope,
  profileId: opaqueId,
  revision: z.number().int().positive(),
  channel: channels,
  packageId: z.string().min(1).max(180),
  certificateFingerprint: digest,
  enabled: z.boolean(),
})
const SigningApprovalSchema = z.strictObject({
  ...scope,
  profileId: opaqueId,
  profileRevision: z.number().int().positive(),
  actorId: opaqueId,
  permissionRevision: z.number().int().positive(),
  channel: channels,
  certificateFingerprint: digest,
  packageId: z.string().min(1).max(180),
  intentDigest: digest,
  unsignedArtifactDigest: digest,
  expiresAt: z.iso.datetime(),
})
export type SigningProfile = z.infer<typeof SigningProfileSchema>
export type SigningApproval = z.infer<typeof SigningApprovalSchema>
const MAX_SIGNING_BYTES = 64 * 1024 * 1024
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

/** Policy only: profile/approval/authority must be loaded from protected server state.
 * Never pass user-submitted approval, store secret keys here, or treat this as an
 * actual signer. A worker must recheck the current lease and authorization at
 * the signing and promotion boundaries. */
export function authorizeSigning(input: {
  scope: VerifiedScope
  authorized: boolean
  spec: AppSpec
  intent: BuildIntent
  profile: unknown
  approval: unknown
  unsignedBytes: Uint8Array
  now: Date
}): SigningApproval | null {
  const profile = SigningProfileSchema.safeParse(input.profile)
  const approval = SigningApprovalSchema.safeParse(input.approval)
  if (
    !profile.success ||
    !approval.success ||
    !input.authorized ||
    !input.unsignedBytes.length ||
    input.unsignedBytes.length > MAX_SIGNING_BYTES
  )
    return null
  const p = profile.data
  const a = approval.data
  const { scope: s, spec, intent } = input
  const specDigest = sha(canonicalAppJSON(spec))
  if (!validateBuildIntent(intent, s, spec, specDigest) || !p.enabled) return null
  const packageId = intent.target === 'android' ? spec.androidId : spec.iosId
  const outputMatches =
    ((p.channel === 'android-fixture' || p.channel === 'android-direct') &&
      intent.target === 'android' &&
      intent.output === 'apk') ||
    (p.channel === 'play-upload' && intent.target === 'android' && intent.output === 'aab') ||
    (p.channel === 'apple-export' && intent.target === 'ios' && intent.output === 'ipa')
  if (!outputMatches || !packageId || p.packageId !== packageId || a.packageId !== packageId)
    return null
  if (
    p.siteId !== s.siteId ||
    p.appId !== s.appId ||
    p.audience !== s.audience ||
    a.siteId !== s.siteId ||
    a.appId !== s.appId ||
    a.audience !== s.audience ||
    a.actorId !== s.actorId ||
    a.permissionRevision !== s.permissionRevision ||
    a.profileId !== p.profileId ||
    a.profileRevision !== p.revision ||
    a.channel !== p.channel ||
    a.certificateFingerprint !== p.certificateFingerprint ||
    a.intentDigest !== sha(canonicalAppJSON(intent)) ||
    a.unsignedArtifactDigest !== sha(input.unsignedBytes) ||
    !Number.isFinite(input.now.getTime()) ||
    Date.parse(a.expiresAt) <= input.now.getTime()
  )
    return null
  return a
}

/** Independently extracted platform-verifier evidence, never build-worker metadata alone.
 * Return false for wrong package, signer, version, bytes, or current authority. */
export function verifySigningPromotion(input: {
  authorized: boolean
  leaseCurrent: boolean
  scope: VerifiedScope
  profile: unknown
  unsignedBytes: Uint8Array
  now: Date
  spec: AppSpec
  intent: BuildIntent
  approval: SigningApproval
  jobId: string
  signedBytes: Uint8Array
  attestation: unknown
  verification: {
    valid: boolean
    packageId: string
    versionCode: number
    versionName: string
    certificateFingerprint: string
    artifactDigest: string
  }
}): boolean {
  const { verification: v, approval: a, spec, signedBytes } = input
  // Re-authorize the same exact unsigned input against current owner scope,
  // profile revision, channel, reviewed certificate and expiry. A signature
  // produced after withdrawal must never be promoted.
  if (!input.leaseCurrent || !authorizeSigning(input) || signedBytes.length > MAX_SIGNING_BYTES)
    return false
  const proof = matchAttestation(input.attestation, input.intent, input.jobId, a.intentDigest)
  return Boolean(
    input.authorized &&
      input.leaseCurrent &&
      signedBytes.length &&
      proof &&
      a.siteId === spec.siteId &&
      a.appId === spec.appId &&
      a.audience === spec.audience &&
      a.intentDigest === sha(canonicalAppJSON(input.intent)) &&
      input.intent.specDigest === sha(canonicalAppJSON(spec)) &&
      Date.parse(proof.completedAt) <= input.now.getTime() &&
      Date.parse(proof.completedAt) < Date.parse(a.expiresAt) &&
      proof.artifactBytes === signedBytes.length &&
      proof.artifactDigest === sha(signedBytes) &&
      v.valid &&
      v.artifactDigest === proof.artifactDigest &&
      v.packageId === a.packageId &&
      v.versionCode === spec.versionCode &&
      v.versionName === spec.versionName &&
      v.certificateFingerprint === a.certificateFingerprint &&
      proof.signerFingerprint === a.certificateFingerprint,
  )
}
