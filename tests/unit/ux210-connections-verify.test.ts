import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// UX2-10 verify-first regression for UXF-023 / UXF-024 (contradiction C3).
// Source-trace assertions in the style of donation-ui-accessibility.test.ts:
// the two confirmation flows are client-component state, so the distinguishing
// union, titles, copy and dispatched actions are asserted where they live.

const read = (relative: string) => readFileSync(join(process.cwd(), relative), 'utf8')

const connections = read('src/modules/extensions/ConnectionsCenter.tsx')
const integrationsRoute = read('src/app/(frontend)/api/admin/integrations/route.ts')
const integrationsService = read('src/modules/integrations/service.ts')
const capabilityCenter = read('src/modules/admin/CapabilityCenter.tsx')
const payloadConfig = read('src/payload.config.ts')
const playgroundRoute = read('src/app/(payload)/api/graphql-playground/route.ts')

describe('UX2-10 / UXF-023: client-revoke is distinct from provider-disconnect', () => {
  it('models the confirmation as a two-kind state union', () => {
    expect(connections).toContain("kind: 'revoke-client' | 'disconnect-provider'")
  })

  it('gives each kind its own title and confirm label', () => {
    expect(connections).toContain("'Revoke client credential?'")
    expect(connections).toContain("'Disconnect provider?'")
    expect(connections).toContain("? 'Revoke credential' : 'Disconnect provider'")
  })

  it('gives each kind truthful, different consequence copy', () => {
    // Revoke: stops the client credential authorizing new requests; remote
    // account and already-created content are untouched.
    expect(connections).toContain(
      'stops the client credential from authorizing new requests to Renegade',
    )
    expect(connections).toContain('To restore client access, issue a new credential.')
    // Disconnect: local disable only; explicitly does not claim remote revocation.
    expect(connections).toContain('Renegade will disable this connection locally')
    expect(connections).toContain('does not necessarily revoke the credential at the provider')
  })

  it('never reuses the old shared "Safe Disconnect Confirmation" title', () => {
    expect(connections).not.toContain('Safe Disconnect Confirmation')
    expect(capabilityCenter).not.toContain('Safe Disconnect Confirmation')
  })

  it('labels the overview trigger by kind, not always "Disconnect"', () => {
    expect(connections).toContain("conn.collection === 'api-clients' ? 'Revoke' : 'Disconnect'")
  })

  it('dispatches distinct server actions with distinct audit outcomes', () => {
    expect(connections).toContain("{ action: 'revoke-client', clientId: conn.id }")
    expect(connections).toContain("action: 'disconnect-provider'")
    expect(integrationsRoute).toContain("case 'revoke-client'")
    expect(integrationsRoute).toContain("case 'disconnect-provider'")
    expect(integrationsRoute).toContain("action: 'client.revoked'")
    expect(integrationsService).toContain("auditAction: 'connection.disconnected'")
  })
})

describe('UX2-10 / UXF-024: GraphQL playground is labeled as a developer tool', () => {
  it('labels the only in-product link as a developer tool with its limits', () => {
    expect(capabilityCenter).toContain('GraphQL playground (developer tool)')
    expect(capabilityCenter).toContain('when the playground is enabled')
    expect(capabilityCenter).toContain('It does not change API permissions.')
  })

  it('keeps the route as stock Payload plumbing', () => {
    expect(playgroundRoute).toContain('GRAPHQL_PLAYGROUND_GET(config)')
  })

  it('does not override Payload config to enable the playground in production', () => {
    // Payload's default is disablePlaygroundInProduction: true; the seam
    // UX-12 chose was labeling, not an access-policy change.
    expect(payloadConfig).not.toMatch(/disablePlaygroundInProduction\s*:\s*false/)
    expect(payloadConfig).not.toMatch(/disable\s*:\s*false/)
  })
})
