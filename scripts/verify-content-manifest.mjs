#!/usr/bin/env node
// Standalone verifier. Requires Node, not the app, an account, a chain or network access.
import { createHash, createPublicKey, verify } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'

const hash = (input) => createHash('sha256').update(input).digest('hex')
function canonical(value) {
  if (
    value === null ||
    ['boolean', 'string'].includes(typeof value) ||
    (typeof value === 'number' && Number.isSafeInteger(value))
  )
    return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (!value || typeof value !== 'object') throw new Error('Invalid canonical value')
  return (
    '{' +
    Object.keys(value)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + canonical(value[key]))
      .join(',') +
    '}'
  )
}

try {
  const [artifactFile, trustedKeyFile, issuer, fingerprint] = process.argv.slice(2)
  if (!artifactFile || !trustedKeyFile || !issuer || !/^[a-f0-9]{64}$/.test(fingerprint ?? ''))
    throw new Error(
      'Usage: verify-content-manifest.mjs artifact.json trusted-key.json expected-issuer pinned-sha256',
    )
  if (statSync(artifactFile).size > 8_000_000 || statSync(trustedKeyFile).size > 4096)
    throw new Error('Input exceeds the verification size limit')
  const { manifest, payload } = JSON.parse(readFileSync(artifactFile, 'utf8'))
  const keyRecord = JSON.parse(readFileSync(trustedKeyFile, 'utf8'))
  const key = Buffer.from((keyRecord.key ?? keyRecord).spki, 'base64url')
  const trusted = createPublicKey({ key, type: 'spki', format: 'der' })
  const { signature, ...unsigned } = manifest
  if (
    trusted.asymmetricKeyType !== 'ed25519' ||
    hash(key) !== fingerprint ||
    manifest.kid !== fingerprint ||
    manifest.purpose !== 'content-manifest' ||
    manifest.version !== 1 ||
    manifest.issuer !== issuer ||
    !/^[A-Za-z0-9_-]{86}$/.test(signature) ||
    payload.kind !== 'article-plain-text-v1' ||
    typeof payload.text !== 'string' ||
    hash(canonical(payload)) !== manifest.claims.payloadHash ||
    !verify(null, Buffer.from(canonical(unsigned)), trusted, Buffer.from(signature, 'base64url'))
  )
    throw new Error('Signature, payload, issuer, or trusted key did not match')
  console.log('VERIFIED: published text matches the signed artifact and pinned issuer key.')
  console.log('Current publication, key compromise, and revocation status were not checked.')
} catch (error) {
  console.error('NOT VERIFIED:', error.message)
  process.exitCode = 1
}
