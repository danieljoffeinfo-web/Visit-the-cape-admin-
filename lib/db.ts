import { Pool, type PoolClient } from 'pg'

/**
 * Postgres connection pool.
 *
 * The project's database is a Neon integration installed with a `NEON`
 * prefix (so it wouldn't collide with env vars left over from the old,
 * now-dead Supabase integration), so `NEON_POSTGRES_URL` is checked first.
 * The unprefixed names are kept as fallbacks for a plain Vercel Postgres or
 * any other provider connected without a prefix.
 */
function connectionString() {
  const value =
    process.env.NEON_POSTGRES_URL?.trim() ||
    process.env.NEON_DATABASE_URL?.trim() ||
    process.env.NEON_POSTGRES_URL_NON_POOLING?.trim() ||
    process.env.NEON_DATABASE_URL_UNPOOLED?.trim() ||
    process.env.POSTGRES_URL?.trim() ||
    process.env.POSTGRES_URL_NON_POOLING?.trim() ||
    process.env.DATABASE_URL?.trim()

  if (!value) {
    throw new Error(
      'No Postgres connection string configured. Set NEON_POSTGRES_URL (or POSTGRES_URL / DATABASE_URL) in the Vercel project.',
    )
  }
  return value
}

let pool: Pool | null = null

function getPool(): Pool {
  if (!pool) {
    pool = new Pool({
      connectionString: connectionString(),
      ssl: { rejectUnauthorized: false },
      max: 10,
    })
  }
  return pool
}

export type PgError = { message: string; code?: string }

export function toPgError(err: unknown): PgError {
  if (err && typeof err === 'object' && 'message' in err) {
    const e = err as { message?: unknown; code?: unknown }
    return { message: String(e.message || 'Database error'), code: e.code != null ? String(e.code) : undefined }
  }
  return { message: err instanceof Error ? err.message : 'Database error' }
}

/**
 * Run raw SQL with no parameters, via the simple query protocol — this is
 * the only way node-postgres allows multiple `;`-separated statements in a
 * single call (the extended protocol `dbQuery` uses, even with an empty
 * params array, rejects more than one statement). Used by the one-time
 * schema bootstrap only; every other query goes through `dbQuery`.
 */
export async function dbExec(sql: string): Promise<void> {
  await getPool().query(sql)
}

/** Run a parameterized query against the pool. */
export async function dbQuery<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<{ rows: T[]; rowCount: number }> {
  const client = getPool()
  const result = await client.query(text, params)
  return { rows: result.rows as T[], rowCount: result.rowCount ?? 0 }
}

/** Run a callback inside a single transaction. */
export async function dbTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}
