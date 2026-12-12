import type { Payload, Where } from 'payload'

export type BookingOptions = {
  required: boolean
  splitCart: boolean
  slots: { id: string; startsAt: string; timezone?: string }[]
}

type CartLine = { productId: string; kind: string; quantity: number }

export async function bookingOptionsForCart(
  payload: Payload,
  siteId: string,
  items: readonly CartLine[],
): Promise<BookingOptions> {
  const services = items.filter((line) => line.kind === 'service')
  if (!services.length || !payload.collections['service-slots'])
    return { required: false, splitCart: false, slots: [] }

  // The server has already resolved this cart to available same-site products.
  const scoped: { and: Where[] } = {
    and: [
      { site: { equals: siteId } },
      { product: { in: services.map(({ productId }) => productId) } },
    ],
  }
  const schedule = await payload.find({
    collection: 'service-slots',
    where: scoped,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (!schedule.docs.length) return { required: false, splitCart: false, slots: [] }
  if (items.length !== 1) return { required: true, splitCart: true, slots: [] }
  const available = await payload.find({
    collection: 'service-slots',
    where: {
      and: [
        ...scoped.and,
        { status: { equals: 'open' } },
        { startsAt: { greater_than: new Date().toISOString() } },
      ],
    },
    limit: 30,
    sort: 'startsAt',
    depth: 0,
    overrideAccess: true,
  })
  return {
    required: true,
    splitCart: false,
    slots: available.docs.flatMap((slot) =>
      typeof slot.startsAt === 'string' &&
      Number(slot.capacity) - Number(slot.bookedCount) >= services[0].quantity
        ? [
            {
              id: String(slot.id),
              startsAt: slot.startsAt,
              ...(slot.timezone ? { timezone: slot.timezone } : {}),
            },
          ]
        : [],
    ),
  }
}
