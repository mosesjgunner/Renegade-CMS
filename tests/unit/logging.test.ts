import { describe, expect, it } from 'vitest'

import { configuredSecretValues, redact } from '../../src/modules/core/logging'

describe('redact', () => {
  it('redacts sensitive keys and configured values recursively', () => {
    const secret = 'configured-sensitive-value'
    expect(
      redact(
        {
          authorization: 'Bearer value',
          nested: { note: `prefix ${secret} suffix`, token: 'another value' },
        },
        [secret],
      ),
    ).toEqual({
      authorization: '[REDACTED]',
      nested: { note: 'prefix [REDACTED] suffix', token: '[REDACTED]' },
    })
  })

  it('redacts key-material field names beyond password/secret/token (HF-07)', () => {
    expect(
      redact(
        {
          apiKey: 'ak-live-1',
          api_key: 'ak-live-2',
          encryptionKey: 'enc-key-material',
          privateKey: '-----BEGIN PRIVATE KEY-----',
          signingKey: 'signing-material',
          accessKey: 'AKIAEXAMPLE',
          clientSecret: 'client-secret-value',
          webhookSecret: 'whsec_example',
          credentials: { user: 'operator' },
          passphrase: 'correct horse battery staple',
          sessionKey: 'session-material',
          jwt: 'eyJhbGciOiJIUzI1NiJ9',
        },
        [],
      ),
    ).toEqual({
      apiKey: '[REDACTED]',
      api_key: '[REDACTED]',
      encryptionKey: '[REDACTED]',
      privateKey: '[REDACTED]',
      signingKey: '[REDACTED]',
      accessKey: '[REDACTED]',
      clientSecret: '[REDACTED]',
      webhookSecret: '[REDACTED]',
      credentials: '[REDACTED]',
      passphrase: '[REDACTED]',
      sessionKey: '[REDACTED]',
      jwt: '[REDACTED]',
    })
  })

  it('redacts key-material names in inline strings', () => {
    expect(redact('connecting with apiKey: ak-live-9 now', [])).toBe(
      'connecting with apiKey: [REDACTED] now',
    )
    expect(redact('private_key=hunter2', [])).toBe('private_key=[REDACTED]')
    expect(redact('Bearer abc.def.ghi', [])).toBe('Bearer [REDACTED]')
  })

  it('leaves non-sensitive fields untouched, including innocuous key-like names', () => {
    const input = {
      monkey: 'george',
      keyboard: 'mechanical',
      key: 'sort-key',
      keyName: 'primary',
      title: 'Release notes',
      count: 42,
      note: 'see the setup guide for details',
    }
    expect(redact(input, [])).toEqual(input)
  })

  it('treats key-material env names as configured secrets whose values split out', () => {
    const values = configuredSecretValues({
      STRIPE_API_KEY: 'sk-live-configured',
      ENCRYPTION_KEY: 'enc-configured',
      PLAIN_NAME: 'not-a-secret',
    })
    expect(values).toEqual(expect.arrayContaining(['sk-live-configured', 'enc-configured']))
    expect(values).not.toContain('not-a-secret')
    expect(redact('leaked sk-live-configured here', values)).toBe('leaked [REDACTED] here')
  })
})
