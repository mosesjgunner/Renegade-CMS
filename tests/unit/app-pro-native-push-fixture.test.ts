import { afterEach, describe, expect, it, vi } from 'vitest'
import { nativePushFixtureEnabled } from '@/modules/app-builder/native-push-consent'
import { nativePushTopic } from '@/modules/app-builder/native-push-jobs'

afterEach(() => vi.unstubAllEnvs())
describe('APP04B local fixture boundary', () => {
  it('requires a disposable loopback database and explicit fixture flag', () => {
    vi.stubEnv('ALLOW_FIXTURE_SEED', 'true')
    for (const url of [
      'postgresql://fixture@127.0.0.1:55535/app_native_release_acceptance',
      'postgresql://fixture@[::1]:5432/app_native_release_acceptance',
    ]) {
      vi.stubEnv('DATABASE_URL', url)
      expect(nativePushFixtureEnabled()).toBe(true)
    }
    for (const url of [
      'postgresql://fixture@prod.example.com/app_native_release_acceptance',
      'postgresql://fixture@localhost/production',
      'postgresql://fixture@127.0.0.1/app_native_release_acceptance?host=prod.example.com',
      'https://localhost/app_native_release_acceptance',
      '',
      'not-a-url',
    ]) {
      vi.stubEnv('DATABASE_URL', url)
      expect(nativePushFixtureEnabled()).toBe(false)
    }
    vi.stubEnv('DATABASE_URL', 'postgresql://fixture@127.0.0.1/app_native_release_acceptance')
    vi.stubEnv('ALLOW_FIXTURE_SEED', 'false')
    expect(nativePushFixtureEnabled()).toBe(false)
  })
  it('allows explicit replies and account notices only', () => {
    expect(nativePushTopic('thread.reply')).toBe('replies')
    expect(nativePushTopic('comment.reply')).toBe('replies')
    expect(nativePushTopic('moderation_warning')).toBe('account')
    expect(nativePushTopic('sanction_issued')).toBe('account')
    for (const kind of ['marketing.campaign', 'direct.message', 'unknown', undefined])
      expect(nativePushTopic(kind)).toBeNull()
  })
})
