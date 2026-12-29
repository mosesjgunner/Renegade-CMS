import { describe, it, expect } from 'vitest'
import {
  appleSimulatorBuildArguments,
  inspectAppleSimulatorTools,
  buildAppleSimulatorFixture,
} from '@/modules/app-builder/ios-offline-build'
describe('Apple simulator fixture admission', () => {
  it('uses fixed local source/scheme, unsigned simulator settings, and no signing override', () => {
    const args = appleSimulatorBuildArguments('/tmp/frozen-apple-source')
    expect(args).toContain('/tmp/frozen-apple-source/Renegade.xcodeproj')
    expect(args).toContain('iphonesimulator26.0')
    expect(args).toContain('generic/platform=iOS Simulator')
    expect(args).toContain('CODE_SIGNING_ALLOWED=NO')
    expect(args).toContain('CODE_SIGNING_REQUIRED=NO')
    expect(args).toContain('-disableAutomaticPackageResolution')
    expect(args).not.toContain('-allowProvisioningUpdates')
    expect(args).not.toContain('archive')
    expect(args).not.toContain('-exportArchive')
    expect(() => appleSimulatorBuildArguments('../relative')).toThrow('Absolute')
  })
  it.skipIf(process.platform === 'darwin')(
    'fails closed before touching paths on a non-Mac host',
    async () => {
      const tools = { developerDirectory: '/nonexistent/Xcode.app/Contents/Developer' }
      await expect(inspectAppleSimulatorTools(tools, '/nonexistent')).resolves.toEqual({
        supported: false,
        reason: 'mac-required',
      })
      await expect(
        buildAppleSimulatorFixture(
          '/nonexistent',
          { spec: null, specDigest: '', icon: Buffer.alloc(0), splash: Buffer.alloc(0) },
          tools,
          true,
        ),
      ).rejects.toThrow('requires a Mac')
    },
  )
})
