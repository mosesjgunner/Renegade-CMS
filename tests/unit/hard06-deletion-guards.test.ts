/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest'
import { DonationCampaigns, Supporters } from '../../src/collections/Commerce'

const runBeforeDelete = async (
  collection: typeof Supporters,
  donationCount: number,
  id = 'record-1',
) => {
  const hooks = collection.hooks?.beforeDelete ?? []
  expect(hooks).toHaveLength(1)
  const count = vi.fn(async () => ({ totalDocs: donationCount }))
  const req = { payload: { count } } as any
  for (const hook of hooks) await (hook as any)({ id, req })
  return count
}

describe('HARD-06 F6-11 deletion guards for money-adjacent neighbours', () => {
  it('refuses to delete a supporter referenced by donations', async () => {
    await expect(runBeforeDelete(Supporters, 2)).rejects.toThrow(
      'cannot be deleted while 2 donation(s) reference it',
    )
  })
  it('refuses to delete a donation campaign referenced by donations', async () => {
    await expect(runBeforeDelete(DonationCampaigns, 1)).rejects.toThrow(
      'cannot be deleted while 1 donation(s) reference it',
    )
  })
  it('allows deletion when no donation references the record, querying the right field', async () => {
    const supporterCount = await runBeforeDelete(Supporters, 0)
    expect(supporterCount).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'donations',
        where: { supporter: { equals: 'record-1' } },
      }),
    )
    const campaignCount = await runBeforeDelete(DonationCampaigns, 0)
    expect(campaignCount).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'donations',
        where: { campaign: { equals: 'record-1' } },
      }),
    )
  })
})
