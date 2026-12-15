import configPromise from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'

export async function GET(request: Request) {
  try {
    const payload = await getPayload({ config: configPromise })
    const auth = await payload.auth({ headers: request.headers })
    const grant = await resolveOperatorGrantContext(payload, auth?.user)
    if (!grant.authorized) {
      return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const siteId = searchParams.get('siteId')
    const cookieHeader = request.headers.get('cookie') || ''
    const match = cookieHeader.match(/renegade-active-site=([^;]+)/)
    const effectiveSiteId = siteId || (match ? match[1].trim() : undefined)

    if (
      effectiveSiteId &&
      !grant.isGlobalOwner &&
      !grant.authorizedSiteIds.includes(effectiveSiteId)
    ) {
      return NextResponse.json(
        { error: 'Forbidden. You do not have operator access to this site.' },
        { status: 403 },
      )
    }

    const where = effectiveSiteId
      ? { site: { equals: effectiveSiteId } }
      : grant.isGlobalOwner
        ? undefined
        : { site: { in: grant.authorizedSiteIds } }

    const accountsResult = await payload.find({
      collection: 'social-accounts' as never,
      where,
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })

    return NextResponse.json({
      // SOC-SEC-1 (Red F-1): raw account docs carry the `enc:` credential
      // envelope in connectionReference. Only the redacted view leaves
      // the server.
      accounts: (accountsResult.docs as Record<string, unknown>[]).map((account) => {
        const view = toRedactedSocialAccountView(account)
        const network = String(account.network || '') as Parameters<typeof socialProviderFor>[0]
        const credentials = credentialsForSocialAccount(
          typeof account.connectionReference === 'string' ? account.connectionReference : null,
        )
        const truth = getProviderCapabilityTruth(network, configuredMode(network, credentials), {
          credentialHealth:
            typeof account.credentialHealth === 'string' ? account.credentialHealth : null,
          credentialsResolved: Boolean(credentials && Object.keys(credentials).length),
        })
        return {
          ...view,
          capabilities: truth.capabilities,
          diagnostics: { ...view.diagnostics, mode: truth.mode },
        }
      }),
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to query social accounts.' },
      { status: 500 },
    )
  }
}

import { encryptSecret, sanitizeSocialLog } from '@/modules/social/security'
import { toRedactedSocialAccountView } from '@/modules/social/account-view'
import {
  getProviderCapabilityTruth,
  socialProviderFor,
  credentialsForSocialAccount,
} from '@/modules/social/provider-runtime'
import {
  credentialHealthForVerification,
  verifySocialCredentials,
  type CredentialVerification,
} from '@/modules/social/credential-verification'
import { socialProviderMode } from '@/modules/social/dispatch-boundary'

function configuredMode(network: string, credentials: { service?: string } | null | undefined) {
  if (network !== 'bluesky') return undefined
  try {
    return socialProviderMode(credentials?.service || 'https://bsky.social')
  } catch {
    return undefined
  }
}

export async function POST(request: Request) {
  try {
    const payload = await getPayload({ config: configPromise })
    const auth = await payload.auth({ headers: request.headers })
    const grant = await resolveOperatorGrantContext(payload, auth?.user)
    if (!grant.authorized) {
      return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 })
    }

    const body = (await request.json().catch(() => ({}))) as {
      action?: 'connect' | 'test' | 'disconnect' | 'reconcile'
      accountId?: string
      siteId?: string
      network?: string
      displayName?: string
      actorType?: 'site' | 'publication' | 'space'
      externalAccountId?: string
      connectionReference?: string
      credentials?: {
        identifier?: string
        appPassword?: string
        password?: string
        service?: string
        token?: string
      }
      mode?: 'fixture' | 'local-harness' | 'remote-sandbox' | 'live'
    }

    const action = body.action || 'connect'

    if (action === 'disconnect') {
      if (!body.accountId) {
        return NextResponse.json(
          { error: 'accountId is required for disconnect.' },
          { status: 400 },
        )
      }
      const existing = (await payload.findByID({
        collection: 'social-accounts' as never,
        id: body.accountId,
        depth: 0,
        overrideAccess: true,
      })) as any

      if (!existing) {
        return NextResponse.json({ error: 'Social account not found.' }, { status: 404 })
      }

      const accountSiteId =
        typeof existing.site === 'object' && existing.site ? existing.site.id : existing.site
      if (
        accountSiteId &&
        !grant.isGlobalOwner &&
        !grant.authorizedSiteIds.includes(String(accountSiteId))
      ) {
        return NextResponse.json(
          { error: 'Forbidden. You do not have operator access to this site.' },
          { status: 403 },
        )
      }

      const updated = await payload.update({
        collection: 'social-accounts' as never,
        id: body.accountId,
        data: {
          credentialHealth: 'revoked',
          capabilityState: 'unavailable',
          connectionReference: null,
          diagnostics: {
            disconnectedAt: new Date().toISOString(),
            disconnectedBy: auth?.user?.email || 'operator',
            reason: 'Operator requested safe disconnection.',
          },
        } as never,
        overrideAccess: true,
      })

      return NextResponse.json({
        success: true,
        action: 'disconnect',
        account: toRedactedSocialAccountView(updated as Record<string, unknown>),
      })
    }

    if (action === 'test') {
      if (!body.accountId) {
        return NextResponse.json({ error: 'accountId is required for test.' }, { status: 400 })
      }
      const existing = (await payload.findByID({
        collection: 'social-accounts' as never,
        id: body.accountId,
        depth: 0,
        overrideAccess: true,
      })) as any

      if (!existing) {
        return NextResponse.json({ error: 'Social account not found.' }, { status: 404 })
      }

      const accountSiteId =
        typeof existing.site === 'object' && existing.site ? existing.site.id : existing.site
      if (
        accountSiteId &&
        !grant.isGlobalOwner &&
        !grant.authorizedSiteIds.includes(String(accountSiteId))
      ) {
        return NextResponse.json(
          { error: 'Forbidden. You do not have operator access to this site.' },
          { status: 403 },
        )
      }

      const network = existing.network
      let resolvedCreds = credentialsForSocialAccount(existing.connectionReference)
      if (!resolvedCreds && body.credentials) {
        resolvedCreds = body.credentials
      }

      // CSI-03: a connection test is a real verification. Every
      // network is proven against its provider's identity endpoint;
      // nothing is marked healthy on stored credentials alone.
      const verification: CredentialVerification = resolvedCreds
        ? await verifySocialCredentials(network, resolvedCreds)
        : {
            outcome: 'not-configured',
            route: null,
            reason: 'No credentials found for account.',
          }
      const health = credentialHealthForVerification(verification)
      const errorMessage =
        verification.outcome === 'verified' ? null : (verification.reason ?? null)

      const capabilityTruth = getProviderCapabilityTruth(
        network,
        configuredMode(network, resolvedCreds),
        { credentialHealth: health, credentialsResolved: Boolean(resolvedCreds) },
      )

      const updated = await payload.update({
        collection: 'social-accounts' as never,
        id: body.accountId,
        data: {
          credentialHealth: health,
          capabilityState: health === 'healthy' ? 'available' : 'unavailable',
          ...(verification.outcome === 'verified'
            ? { lastVerifiedAt: new Date().toISOString() }
            : {}),
          diagnostics: {
            mode: capabilityTruth.mode,
            testedAt: new Date().toISOString(),
            status: health,
            lastError: errorMessage ? sanitizeSocialLog(errorMessage) : null,
            verification: {
              outcome: verification.outcome,
              route: verification.route,
              reason: errorMessage ? sanitizeSocialLog(errorMessage) : null,
              providerAccountId: verification.providerAccountId ?? null,
              providerHandle: verification.providerHandle ?? null,
              at: new Date().toISOString(),
            },
          },
        } as never,
        overrideAccess: true,
      })

      return NextResponse.json({
        success: health === 'healthy',
        health,
        verification: {
          outcome: verification.outcome,
          route: verification.route,
          reason: errorMessage,
        },
        account: toRedactedSocialAccountView(updated as Record<string, unknown>),
        capabilityTruth,
      })
    }

    // Connect / Setup
    const targetSiteId = body.siteId
    if (!targetSiteId) {
      return NextResponse.json({ error: 'siteId is required.' }, { status: 400 })
    }

    if (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(targetSiteId)) {
      return NextResponse.json(
        { error: 'Forbidden. You do not have operator access to this site.' },
        { status: 403 },
      )
    }

    const network = body.network as any
    if (!network) {
      return NextResponse.json({ error: 'network is required.' }, { status: 400 })
    }

    const externalAccountId = body.externalAccountId || body.displayName || `${network}-account`
    const displayName = body.displayName || externalAccountId
    const actorType = body.actorType || 'site'
    let connectionRef: string | null = body.connectionReference || null
    // SOC-SEC-1 (Red F-3): a caller-supplied plaintext credential JSON
    // reference would be stored verbatim — unencrypted secrets at rest.
    // Refuse it; credentials belong in the `credentials` field, which is
    // encrypted into the envelope before storage.
    if (!body.credentials && connectionRef && connectionRef.startsWith('{')) {
      return NextResponse.json(
        {
          error:
            'Plaintext credential references are not accepted. Send credentials in the credentials field so they are stored encrypted.',
        },
        { status: 400 },
      )
    }
    // CSI-03: credentials are proven, not trusted. Whatever their
    // source — freshly supplied or resolved from the stored
    // reference — they are verified against the provider's identity
    // endpoint before the connection may be called healthy.
    let resolvedCredentials: Record<string, string> | null = null
    if (body.credentials) {
      resolvedCredentials = body.credentials as Record<string, string>
      // Store ONLY encrypted secret reference
      connectionRef = `enc:${encryptSecret(JSON.stringify(body.credentials))}`
    } else if (connectionRef) {
      resolvedCredentials = credentialsForSocialAccount(connectionRef)
    }

    const verification: CredentialVerification = resolvedCredentials
      ? await verifySocialCredentials(network, resolvedCredentials)
      : {
          outcome: 'not-configured',
          route: null,
          reason: 'No credentials were supplied for this connection.',
        }
    const credentialHealth = credentialHealthForVerification(verification)
    const verificationError =
      verification.outcome === 'verified' ? null : (verification.reason ?? null)

    const capabilityTruth = getProviderCapabilityTruth(
      network,
      configuredMode(network, body.credentials || credentialsForSocialAccount(connectionRef)),
      { credentialHealth, credentialsResolved: Boolean(resolvedCredentials) },
    )
    const capabilityState =
      credentialHealth === 'healthy'
        ? capabilityTruth.mode === 'manual-handoff'
          ? 'manual-handoff'
          : 'available'
        : 'unavailable'

    // Check if doc exists
    let existingDoc: any = null
    if (body.accountId) {
      existingDoc = await payload.findByID({
        collection: 'social-accounts' as never,
        id: body.accountId,
        depth: 0,
        overrideAccess: true,
      })
    } else {
      const search = await payload.find({
        collection: 'social-accounts' as never,
        where: {
          and: [
            { site: { equals: targetSiteId } },
            { network: { equals: network } },
            { externalAccountId: { equals: externalAccountId } },
          ],
        },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
      if (search.docs.length > 0) existingDoc = search.docs[0]
    }

    // TA-P0-1: an update target resolved by caller-supplied id must belong
    // to a site the operator is authorized for — the same check the test
    // and disconnect actions above already perform. Without it, an operator
    // of one site could overwrite another site's account, including its
    // stored credentials.
    if (existingDoc) {
      const accountSiteId =
        typeof existingDoc.site === 'object' && existingDoc.site
          ? existingDoc.site.id
          : existingDoc.site
      if (
        accountSiteId &&
        !grant.isGlobalOwner &&
        !grant.authorizedSiteIds.includes(String(accountSiteId))
      ) {
        return NextResponse.json(
          { error: 'Forbidden. You do not have operator access to this site.' },
          { status: 403 },
        )
      }
    }

    const diagnosticsPayload = {
      mode: capabilityTruth.mode,
      configuredAt: new Date().toISOString(),
      status: credentialHealth,
      lastError: verificationError ? sanitizeSocialLog(verificationError) : null,
      scopes: capabilityTruth.capabilities.postTypes,
      verification: {
        outcome: verification.outcome,
        route: verification.route,
        reason: verificationError ? sanitizeSocialLog(verificationError) : null,
        providerAccountId: verification.providerAccountId ?? null,
        providerHandle: verification.providerHandle ?? null,
        at: new Date().toISOString(),
      },
    }
    // lastVerifiedAt is a claim that verification happened; it is
    // written only when the provider actually verified the credential.
    const verifiedStamp =
      verification.outcome === 'verified' ? { lastVerifiedAt: new Date().toISOString() } : {}

    let savedAccount: any
    if (existingDoc) {
      savedAccount = await payload.update({
        collection: 'social-accounts' as never,
        id: existingDoc.id,
        data: {
          displayName,
          actorType,
          capabilityState,
          capabilities: capabilityTruth.capabilities,
          credentialHealth,
          connectionReference: connectionRef,
          ...verifiedStamp,
          diagnostics: diagnosticsPayload,
        } as never,
        overrideAccess: true,
      })
    } else {
      savedAccount = await payload.create({
        collection: 'social-accounts' as never,
        data: {
          site: targetSiteId,
          displayName,
          network,
          actorType,
          externalAccountId,
          capabilityState,
          capabilities: capabilityTruth.capabilities,
          credentialHealth,
          connectionReference: connectionRef,
          ...verifiedStamp,
          diagnostics: diagnosticsPayload,
        } as never,
        overrideAccess: true,
      })
    }

    return NextResponse.json({
      success: credentialHealth === 'healthy',
      verification: {
        outcome: verification.outcome,
        route: verification.route,
        reason: verificationError,
      },
      account: toRedactedSocialAccountView(savedAccount as Record<string, unknown>),
      capabilityTruth,
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Social connection operation failed.' },
      { status: 500 },
    )
  }
}
