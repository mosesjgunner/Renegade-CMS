import { describe, expect, it } from 'vitest'
import {
  stockMediaTransport,
  validStockMediaTransport,
  type StockMediaTransport,
} from '../../src/modules/media/stock-media-transport'

describe('stock transport selection', () => {
  it('requires explicit installation opt-in and a valid signing secret', () => {
    const secret = 'installation-fixture-secret-at-least-32-bytes'
    expect(stockMediaTransport({ PAYLOAD_SECRET: secret })).toBeNull()
    expect(
      stockMediaTransport({ STOCK_MEDIA_PROVIDER_REQUESTS: 'true', PAYLOAD_SECRET: secret }),
    ).toBeNull()
    expect(
      stockMediaTransport({ STOCK_MEDIA_PROVIDER_REQUESTS: 'enabled', PAYLOAD_SECRET: 'short' }),
    ).toBeNull()
    const transport = stockMediaTransport({
      STOCK_MEDIA_PROVIDER_REQUESTS: 'enabled',
      PAYLOAD_SECRET: secret,
    })!
    expect(transport).toEqual({
      liveAuthorized: true,
      keySecret: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    expect(transport.keySecret).not.toBe(secret)
    expect(validStockMediaTransport(transport)).toBe(true)
    // Crucial: native safeFetch must use its own socket-level DNS guard.
    expect(transport.fetcher).toBeUndefined()
    expect(transport.resolve).toBeUndefined()
    expect(validStockMediaTransport({ ...transport, fetcher: fetch } as StockMediaTransport)).toBe(
      false,
    )
  })
})
