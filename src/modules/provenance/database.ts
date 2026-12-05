import { createLocalReq, type Payload } from 'payload'
import { transactionPayload } from '../core/transaction-payload'

export type SessionDb = { execute(query: unknown): Promise<{ rows: Record<string, unknown>[] }> }

export async function inProvenanceTransaction<T>(
  payload: Payload,
  execute: (store: Payload, db: SessionDb) => Promise<T>,
): Promise<T> {
  const req = await createLocalReq({}, payload)
  const id = await payload.db.beginTransaction()
  if (!id) throw new Error('Transactional storage is required.')
  req.transactionID = id
  try {
    const { db } = (payload.db as unknown as { sessions: Record<string, { db: SessionDb }> })
      .sessions[id]
    const result = await execute(transactionPayload(payload, req), db)
    await payload.db.commitTransaction(id)
    return result
  } catch (error) {
    await payload.db.rollbackTransaction(id)
    throw error
  }
}
