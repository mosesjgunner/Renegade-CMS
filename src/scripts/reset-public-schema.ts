import type { Client } from 'pg'

/**
 * Resets the public schema of a dedicated acceptance database without
 * the lock footprint of a single `DROP SCHEMA ... CASCADE`.
 *
 * Why: the full product schema carries ~2,500 relations (378 tables,
 * ~2,100 indexes) plus ~1,200 types. One DROP SCHEMA CASCADE statement
 * must lock essentially all of them at once, which exceeds
 * PostgreSQL's default lock table (max_locks_per_transaction 64 ×
 * max_connections 100 = 6,400 entries) and fails with SQLSTATE 53200
 * "out of shared memory" on a stock-configured server — the exact
 * failure that reddened CI on PR #161 (RC4-02): the rc3 rehearsal
 * state's reset ran against the full schema the baseline leg had just
 * built, while local rigs silently passed on a hand-raised
 * max_locks_per_transaction=512.
 *
 * Dropping tables in small chunks bounds each statement's lock demand
 * to the chunk plus the dependents CASCADE pulls in; the closing
 * DROP SCHEMA CASCADE then only faces the small residue (types,
 * functions, standalone sequences, views) and recreates the schema.
 *
 * Only ever call this against a dedicated *_acceptance database — the
 * same guard every caller already enforces on the connection URL.
 */
const TABLE_DROP_CHUNK = 50

type Queryable = Pick<Client, 'query'>

export async function resetPublicSchema(client: Queryable): Promise<void> {
  for (;;) {
    const { rows } = (await client.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename LIMIT ${TABLE_DROP_CHUNK}`,
    )) as { rows: Array<{ tablename: string }> }
    if (rows.length === 0) break
    const names = rows.map(({ tablename }) => `"${tablename.replace(/"/g, '""')}"`).join(', ')
    await client.query(`DROP TABLE IF EXISTS ${names} CASCADE`)
  }
  await client.query(
    'DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO public;',
  )
}
