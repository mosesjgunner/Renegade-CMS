import { describe, expect, it } from 'vitest'

import {
  hasInstallerManagedConfig,
  hasUnsafeProductionConfig,
  ProductionInstallError,
  renderProductionConfig,
  validateProductionInstallInput,
} from '../../src/modules/operations/production-installer'

const input = {
  instance: 'renegadeparty',
  appUrl: 'https://cms.example.test',
  proxyMode: 'trusted',
  trustedProxyHops: '1',
  profile: 'Lean',
  webBind: '127.0.0.1:3000',
  ownerEmail: 'owner@example.test',
}
const secrets = { postgresPassword: 'p'.repeat(48), payloadSecret: 's'.repeat(64) }

describe('production installer decisions', () => {
  it('accepts supported profile and private bind preflight input', () => {
    expect(() => validateProductionInstallInput(input)).not.toThrow()
  })
  it('refuses malformed or unsafe production settings before Docker starts', () => {
    expect(() =>
      validateProductionInstallInput({
        ...input,
        appUrl: 'http://localhost:3000',
        webBind: '0.0.0.0:3000',
      }),
    ).toThrow(ProductionInstallError)
    for (const webBind of ['127.0.0.1:0', '127.0.0.1:65536']) {
      expect(() => validateProductionInstallInput({ ...input, webBind })).toThrow(
        /RENEGADE_WEB_BIND/,
      )
    }
    expect(() =>
      validateProductionInstallInput({
        ...input,
        appUrl: 'https://operator:private-value@cms.example.test',
      }),
    ).toThrow(/APP_URL/)
  })
  it('generates a complete managed configuration without substituting secrets', () => {
    const config = renderProductionConfig(input, secrets)
    expect(config).toContain('DEPLOYMENT_PROFILE=Lean')
    expect(config).toContain('RENEGADE_INSTANCE=renegadeparty')
    expect(config).toContain('ENABLE_TEST_ROUTES=false')
    expect(hasInstallerManagedConfig(config)).toBe(true)
    expect(hasUnsafeProductionConfig(config)).toBe(false)
  })
  it('pins the PERF-12 Lean memory envelope and leaves Standard to the compose defaults', () => {
    const lean = renderProductionConfig(input, secrets)
    expect(lean).toContain('POSTGRES_MEMORY_LIMIT=256M')
    expect(lean).toContain('WEB_MEMORY_LIMIT=960M')
    expect(lean).toContain('WORKER_MEMORY_LIMIT=192M')
    expect(lean).toContain('EMAIL_ACCOUNT_WORKER_MEMORY_LIMIT=128M')
    expect(lean).toContain('MIGRATE_MEMORY_LIMIT=384M')
    const standard = renderProductionConfig({ ...input, profile: 'Standard' }, secrets)
    expect(standard).not.toContain('MEMORY_LIMIT')
  })
  it('refuses an unsafe Compose project identity', () => {
    expect(() => validateProductionInstallInput({ ...input, instance: 'Renegade Party' })).toThrow(
      ProductionInstallError,
    )
  })
  it('detects an existing installer-managed configuration for a restart without treating it as new', () => {
    expect(hasInstallerManagedConfig(renderProductionConfig(input, secrets))).toBe(true)
    expect(hasInstallerManagedConfig('APP_URL=https://cms.example.test\n')).toBe(false)
  })
  it('refuses placeholder secrets and test-route production configurations', () => {
    expect(
      hasUnsafeProductionConfig('POSTGRES_PASSWORD=replace-me\nPAYLOAD_SECRET=valid-secret\n'),
    ).toBe(true)
    expect(
      hasUnsafeProductionConfig(
        'POSTGRES_PASSWORD=valid\nPAYLOAD_SECRET=valid\nENABLE_TEST_ROUTES=true\n',
      ),
    ).toBe(true)
    expect(hasUnsafeProductionConfig('POSTGRES_PASSWORD=short\nPAYLOAD_SECRET=short\n')).toBe(true)
  })
})
