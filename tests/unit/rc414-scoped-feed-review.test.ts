import { describe, expect, it } from 'vitest'
import { matchesPodcastFeedIdentity } from '@/modules/podcast-studio/feed-origin'

describe('scoped public RSS identity', () => {
  const ownUrl = 'https://own.example.test/podcasts/show/feed.xml'
  const otherUrl = 'https://other.example.test/podcasts/show/feed.xml'
  const ownGuid = 'f9a1b26d-5e7c-4a52-9110-38bce17540b4'
  const feed = (url: string, guid: string) =>
    `<rss><channel><title>Show</title><atom:link rel="self" href="${url}"/><podcast:guid>${guid}</podcast:guid></channel></rss>`

  it('accepts only the reviewed feed identity, not another site with the same slug', () => {
    expect(matchesPodcastFeedIdentity(feed(ownUrl, ownGuid), ownUrl, ownGuid)).toBe(true)
    expect(matchesPodcastFeedIdentity(feed(otherUrl, ownGuid), ownUrl, ownGuid)).toBe(false)
    expect(matchesPodcastFeedIdentity(feed(ownUrl, 'another-guid'), ownUrl, ownGuid)).toBe(false)
    expect(matchesPodcastFeedIdentity('<html>Unrelated page</html>', ownUrl, ownGuid)).toBe(false)
    expect(matchesPodcastFeedIdentity('<rss><channel>broken', ownUrl, ownGuid)).toBe(false)
  })
})
