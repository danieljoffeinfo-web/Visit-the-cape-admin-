import { Pool, type PoolClient } from 'pg'

/**
 * Postgres connection pool.
 *
 * Reads the connection string Vercel Postgres (or any other Postgres
 * provider connected through the project's env vars) sets. `POSTGRES_URL`
 * is what Vercel's native Postgres integration names it; `DATABASE_URL` is
 * accepted too since that's the common name for everything else.
 */
function connectionString() {
  const value =
    process.env.POSTGRES_URL?.trim() ||
    process.env.POSTGRES_URL_NON_POOLING?.trim() ||
    process.env.DATABASE_URL?.trim()

  if (!value) {
    throw new Error(
      'No Postgres connection string configured. Set POSTGRES_URL (or DATABASE_URL) in the Vercel project.',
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
