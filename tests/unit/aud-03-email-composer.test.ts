import { describe, expect, it } from 'vitest'
import {
  approvedRenderSnapshot,
  rebaseContentCard,
  renderEmailDesign,
  sourceIsStale,
  validateEmailDesign,
  type MessageDesign,
} from '../../src/modules/audience/email-composer'

const design = (): MessageDesign => ({
  version: 1,
  templateVersion: 'newsletter-v1',
  locale: 'en',
  tokens: { accent: '#164e9b' },
  plainTextStrategy: 'generated',
  personalization: { missingValue: 'fallback', fallbacks: { 'recipient.firstName': 'Reader' } },
  blocks: [
    { type: 'heading', text: 'Hello {{recipient.firstName}}' },
    {
      type: 'image',
      assetId: 'media-1',
      src: 'https://cdn.example.test/hero.jpg',
      alt: 'Newsroom',
    },
    {
      type: 'content-card',
      source: {
        contentId: 'article-1',
        revisionId: 'rev-1',
        url: 'https://news.example.test/story',
        title: 'Canonical story',
      },
    },
    {
      type: 'legal',
      address: '1 Main Street',
      preferenceUrl: 'https://news.example.test/preferences',
      unsubscribeUrl: 'https://news.example.test/unsubscribe',
    },
  ],
})
describe('AUD-03 deterministic email channel projection', () => {
  it('renders escaped personalized HTML/plain text and stable approved snapshots', () => {
    const first = renderEmailDesign(design(), {
      origin: 'https://news.example.test',
      recipient: { 'recipient.firstName': '<Ada>' },
    })
    const second = renderEmailDesign(design(), {
      origin: 'https://news.example.test',
      recipient: { 'recipient.firstName': '<Ada>' },
    })
    expect(first.html).toContain('&lt;Ada&gt;')
    expect(first.text).toContain('Ada')
    expect(first.hash).toBe(second.hash)
    expect(
      approvedRenderSnapshot(design(), {
        origin: 'https://news.example.test',
        subject: 'Weekly',
        recipient: { 'recipient.firstName': 'Ada' },
      }).html,
    ).toContain('role="main"')
  })
  it('keeps article, podcast, action and preference destinations useful in generated text', () => {
    const message = design()
    message.blocks.splice(
      3,
      0,
      {
        type: 'content-card',
        source: {
          contentId: 'episode-1',
          revisionId: 'episode-rev',
          url: 'https://news.example.test/podcast/one?ref=email&mode=text',
          title: 'A podcast episode',
        },
      },
      { type: 'button', label: 'Join us', href: 'https://news.example.test/join' },
      {
        type: 'social-links',
        links: [{ label: 'Social', href: 'https://social.example.test/@news' }],
      },
    )
    const result = renderEmailDesign(message, {
      origin: 'https://news.example.test',
      recipient: { 'recipient.firstName': 'Ada & Jo' },
    })
    expect(result.text).toContain('Hello Ada & Jo')
    expect(result.text).toContain('Canonical story\nRead more: https://news.example.test/story')
    expect(result.text).toContain(
      'Read more: https://news.example.test/podcast/one?ref=email&mode=text',
    )
    expect(result.text).toContain('Join us: https://news.example.test/join')
    expect(result.text).toContain('Social: https://social.example.test/@news')
    expect(result.text).toContain('Manage preferences: https://news.example.test/preferences')
    expect(result.text).toContain('Unsubscribe: https://news.example.test/unsubscribe')
    expect(result.html).toContain('Ada &amp; Jo')
    expect(result.html).toContain('?ref=email&amp;mode=text')
  })

  it('adds the required preferences and address to custom plain text without changing the copy', () => {
    const message = {
      ...design(),
      plainTextStrategy: 'custom',
      plainText: 'A note for {{recipient.firstName}}',
    } as const
    const result = renderEmailDesign(message, {
      origin: 'https://news.example.test',
      recipient: { 'recipient.firstName': 'Ada & Jo' },
    })
    expect(result.text).toBe(
      [
        'A note for Ada & Jo',
        '',
        '1 Main Street',
        'Manage preferences: https://news.example.test/preferences',
        'Unsubscribe: https://news.example.test/unsubscribe',
      ].join('\n'),
    )
  })

  it('rejects arbitrary tokens and mandates controls for marketing', () => {
    const unsafe = design()
    unsafe.blocks[0] = { type: 'text', text: '{{recipient.constructor}}' }
    expect(() => renderEmailDesign(unsafe, { origin: 'https://news.example.test' })).toThrow(
      'Unsupported personalization',
    )
    const noLegal = design()
    noLegal.blocks = noLegal.blocks.filter((b) => b.type !== 'legal')
    expect(validateEmailDesign(noLegal, 'bulk')).toContain(
      'Marketing messages require exactly one legal preference block.',
    )
  })
  it('marks source revision drift and rebases source facts without overwriting projection copy', () => {
    const card = design().blocks[2] as Extract<
      MessageDesign['blocks'][number],
      { type: 'content-card' }
    >
    expect(sourceIsStale(card, 'rev-2')).toBe(true)
    const changed = rebaseContentCard(
      { ...card, title: 'Editor headline' },
      { ...card.source, revisionId: 'rev-2', title: 'New canonical title' },
    )
    expect(changed.title).toBe('Editor headline')
    expect(changed.source.revisionId).toBe('rev-2')
  })
})
