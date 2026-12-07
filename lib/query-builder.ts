import { dbQuery, toPgError, type PgError } from '@/lib/db'

/**
 * A minimal, Postgres-backed stand-in for the slice of the supabase-js query
 * builder this codebase actually uses (`.from(table).select().eq()...`).
 *
 * It exists so the ~30 files written against supabase-js keep working almost
 * unchanged after the Supabase project was deleted and the app moved to a
 * plain Postgres database (Vercel Postgres) reached directly with `pg`. It is
 * NOT a general-purpose query builder — it supports exactly the methods and
 * shapes grepped out of this codebase: eq/neq/ilike/in/gte/lte, a single
 * order (chainable, so multiple `.order()` calls add secondary sort keys),
 * limit, single/maybeSingle, insert/update/delete/upsert with onConflict,
 * and plain `select('a,b,c')` column lists (no joins/embeds — this codebase
 * never used them).
 */

export type QueryResult<T> = { data: T | null; error: PgError | null }

const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/

function quoteIdent(name: string): string {
  const trimmed = name.trim()
  if (!IDENT_RE.test(trimmed)) {
    throw new Error(`Unsafe identifier: ${name}`)
  }
  return `"${trimmed}"`
}

function parseColumns(select: string): string[] {
  const trimmed = select.trim()
  if (!trimmed || trimmed === '*') return ['*']
  return trimmed.split(',').map((c) => c.trim()).filter(Boolean)
}

function selectClause(select: string): string {
  const cols = parseColumns(select)
  if (cols.length === 1 && cols[0] === '*') return '*'
  return cols.map(quoteIdent).join(', ')
}

/**
 * Values destined for a jsonb column must travel as a JSON string — `pg`
 * does not serialize plain objects itself. Arrays are left alone: this
 * codebase's only array-typed columns are real Postgres `text[]` columns
 * (e.g. `tours.highlights`), and `pg` already serializes a JS array into
 * Postgres array syntax for those.
 */
function toParam(value: unknown): unknown {
  if (value === undefined) return null
  if (value === null) return null
  if (Array.isArray(value)) return value
  if (value instanceof Date) return value
  if (typeof value === 'object') return JSON.stringify(value)
  return value
}

type Filter = { col: string; op: 'eq' | 'neq' | 'ilike' | 'in' | 'gte' | 'lte'; val: unknown }
type OrderSpec = { col: string; ascending: boolean }
type Mode = 'select' | 'insert' | 'update' | 'delete' | 'upsert'

/**
 * `Row` is the shape of one database row; `Result` is what `.then()`
 * actually resolves to. They differ because a plain `.select()` resolves to
 * an array of rows while `.single()`/`.maybeSingle()` resolve to one row (or
 * null) — `single()`/`maybeSingle()` narrow `Result` to `Row` (or a caller's
 * override `U`) without changing what gets sent to Postgres.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
class QueryBuilder<Row = any, Result = Row[]> implements PromiseLike<QueryResult<Result>> {
  private table: string
  private mode: Mode = 'select'
  private selectCols: string | null = null
  private filters: Filter[] = []
  private orders: OrderSpec[] = []
  private limitN: number | null = null
  private singleMode: 'single' | 'maybeSingle' | null = null
  private payload: Record<string, unknown> | Record<string, unknown>[] | null = null
  private onConflictCol: string | null = null

  constructor(table: string) {
    this.table = table
  }

  select(cols: string = '*') {
    this.selectCols = cols
    return this
  }

  eq(col: string, val: unknown) {
    this.filters.push({ col, op: 'eq', val })
    return this
  }

  neq(col: string, val: unknown) {
    this.filters.push({ col, op: 'neq', val })
    return this
  }

  ilike(col: string, val: unknown) {
    this.filters.push({ col, op: 'ilike', val })
    return this
  }

  in(col: string, vals: unknown[]) {
    this.filters.push({ col, op: 'in', val: vals })
    return this
  }

  gte(col: string, val: unknown) {
    this.filters.push({ col, op: 'gte', val })
    return this
  }

  lte(col: string, val: unknown) {
    this.filters.push({ col, op: 'lte', val })
    return this
  }

  order(col: string, opts?: { ascending?: boolean }) {
    this.orders.push({ col, ascending: opts?.ascending !== false })
    return this
  }

  limit(n: number) {
    this.limitN = n
    return this
  }

  /** Generic param lets a call site narrow the row type, e.g. `.single<Foo>()`. */
  single<U = Row>(): QueryBuilder<U, U> {
    this.singleMode = 'single'
    return this as unknown as QueryBuilder<U, U>
  }

  maybeSingle<U = Row>(): QueryBuilder<U, U> {
    this.singleMode = 'maybeSingle'
    return this as unknown as QueryBuilder<U, U>
  }

  insert(row: Record<string, unknown> | Record<string, unknown>[]) {
    this.mode = 'insert'
    this.payload = row
    return this
  }

  update(row: Record<string, unknown>) {
    this.mode = 'update'
    this.payload = row
    return this
  }

  delete() {
    this.mode = 'delete'
    return this
  }

  upsert(row: Record<string, unknown> | Record<string, unknown>[], opts?: { onConflict?: string }) {
    this.mode = 'upsert'
    this.payload = row
    this.onConflictCol = opts?.onConflict || null
    return this
  }

  private whereClause(startIndex: number): { sql: string; params: unknown[] } {
    if (this.filters.length === 0) return { sql: '', params: [] }
    const params: unknown[] = []
    const parts = this.filters.map((f) => {
      const col = quoteIdent(f.col)
      if (f.op === 'in') {
        const vals = (f.val as unknown[]).map(toParam)
        params.push(vals)
        return `${col} = ANY($${startIndex + params.length})`
      }
      params.push(toParam(f.val))
      const placeholder = `$${startIndex + params.length}`
      switch (f.op) {
        case 'eq':
          return `${col} = ${placeholder}`
        case 'neq':
          return `${col} <> ${placeholder}`
        case 'ilike':
          return `${col} ILIKE ${placeholder}`
        case 'gte':
          return `${col} >= ${placeholder}`
        case 'lte':
          return `${col} <= ${placeholder}`
        default:
          throw new Error(`Unsupported filter op: ${f.op}`)
      }
    })
    return { sql: `WHERE ${parts.join(' AND ')}`, params }
  }

  private orderClause(): string {
    if (this.orders.length === 0) return ''
    const parts = this.orders.map((o) => `${quoteIdent(o.col)} ${o.ascending ? 'ASC' : 'DESC'}`)
    return `ORDER BY ${parts.join(', ')}`
  }

  private async runSelect(): Promise<QueryResult<Result>> {
    const cols = selectClause(this.selectCols || '*')
    const { sql: where, params } = this.whereClause(0)
    const order = this.orderClause()
    const limit = this.limitN != null ? `LIMIT ${Number(this.limitN)}` : ''
    const sql = `SELECT ${cols} FROM ${quoteIdent(this.table)} ${where} ${order} ${limit}`.trim()

    try {
      const { rows } = await dbQuery<Row>(sql, params)
      return this.applySingle(rows)
    } catch (err) {
      return { data: null, error: toPgError(err) }
    }
  }

  private async runInsert(): Promise<QueryResult<Result>> {
    const rows = Array.isArray(this.payload) ? this.payload : [this.payload as Record<string, unknown>]
    if (rows.length === 0) return { data: null, error: { message: 'Nothing to insert' } }

    const columns = Object.keys(rows[0])
    const params: unknown[] = []
    const valueRows = rows.map((row) => {
      const placeholders = columns.map((col) => {
        params.push(toParam(row[col]))
        return `$${params.length}`
      })
      return `(${placeholders.join(', ')})`
    })

    const returning = this.selectCols ? `RETURNING ${selectClause(this.selectCols)}` : ''
    const sql = `INSERT INTO ${quoteIdent(this.table)} (${columns.map(quoteIdent).join(', ')}) VALUES ${valueRows.join(', ')} ${returning}`.trim()

    try {
      const { rows: resultRows } = await dbQuery<Row>(sql, params)
      if (!this.selectCols) return { data: null, error: null }
      return this.applySingle(resultRows)
    } catch (err) {
      return { data: null, error: toPgError(err) }
    }
  }

  private async runUpdate(): Promise<QueryResult<Result>> {
    const row = this.payload as Record<string, unknown>
    const columns = Object.keys(row)
    if (columns.length === 0) return { data: null, error: { message: 'Nothing to update' } }

    const params: unknown[] = []
    const setParts = columns.map((col) => {
      params.push(toParam(row[col]))
      return `${quoteIdent(col)} = $${params.length}`
    })

    const { sql: where, params: whereParams } = this.whereClause(params.length)
    params.push(...whereParams)

    const returning = this.selectCols ? `RETURNING ${selectClause(this.selectCols)}` : ''
    const sql = `UPDATE ${quoteIdent(this.table)} SET ${setParts.join(', ')} ${where} ${returning}`.trim()

    try {
      const { rows } = await dbQuery<Row>(sql, params)
      if (!this.selectCols) return { data: null, error: null }
      return this.applySingle(rows)
    } catch (err) {
      return { data: null, error: toPgError(err) }
    }
  }

  private async runDelete(): Promise<QueryResult<Result>> {
    const { sql: where, params } = this.whereClause(0)
    const returning = this.selectCols ? `RETURNING ${selectClause(this.selectCols)}` : ''
    const sql = `DELETE FROM ${quoteIdent(this.table)} ${where} ${returning}`.trim()

    try {
      const { rows } = await dbQuery<Row>(sql, params)
      if (!this.selectCols) return { data: null, error: null }
      return this.applySingle(rows)
    } catch (err) {
      return { data: null, error: toPgError(err) }
    }
  }

  private async runUpsert(): Promise<QueryResult<Result>> {
    const rows = Array.isArray(this.payload) ? this.payload : [this.payload as Record<string, unknown>]
    if (rows.length === 0) return { data: null, error: { message: 'Nothing to upsert' } }

    const columns = Object.keys(rows[0])
    const params: unknown[] = []
    const valueRows = rows.map((row) => {
      const placeholders = columns.map((col) => {
        params.push(toParam(row[col]))
        return `$${params.length}`
      })
      return `(${placeholders.join(', ')})`
    })

    const conflictCol = this.onConflictCol || 'id'
    const updateSet = columns
      .filter((c) => c !== conflictCol)
      .map((c) => `${quoteIdent(c)} = EXCLUDED.${quoteIdent(c)}`)
      .join(', ')

    const returning = this.selectCols ? `RETURNING ${selectClause(this.selectCols)}` : ''
    const sql = `
      INSERT INTO ${quoteIdent(this.table)} (${columns.map(quoteIdent).join(', ')})
      VALUES ${valueRows.join(', ')}
      ON CONFLICT (${quoteIdent(conflictCol)}) DO UPDATE SET ${updateSet}
      ${returning}
    `.trim()

    try {
      const { rows: resultRows } = await dbQuery<Row>(sql, params)
      if (!this.selectCols) return { data: null, error: null }
      return this.applySingle(resultRows)
    } catch (err) {
      return { data: null, error: toPgError(err) }
    }
  }

  private applySingle(rows: Row[]): QueryResult<Result> {
    if (this.singleMode === 'single') {
      if (rows.length !== 1) {
        return { data: null, error: { message: `Expected exactly one row, got ${rows.length}`, code: 'PGRST116' } }
      }
      return { data: rows[0] as unknown as Result, error: null }
    }
    if (this.singleMode === 'maybeSingle') {
      return { data: (rows[0] ?? null) as unknown as Result, error: null }
    }
    return { data: rows as unknown as Result, error: null }
  }

  private async execute(): Promise<QueryResult<Result>> {
    switch (this.mode) {
      case 'select':
        return this.runSelect()
      case 'insert':
        return this.runInsert()
      case 'update':
        return this.runUpdate()
      case 'delete':
        return this.runDelete()
      case 'upsert':
        return this.runUpsert()
    }
  }

  then<TResult1 = QueryResult<Result>, TResult2 = never>(
    onFulfilled?: ((value: QueryResult<Result>) => TResult1 | PromiseLike<TResult1>) | null,
    onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return this.execute().then(onFulfilled, onRejected)
  }
}

/** Mirrors `supabase.rpc(fnName)` for the one Postgres function this app calls. */
async function rpc<T = unknown>(fnName: string, args: Record<string, unknown> = {}): Promise<QueryResult<T>> {
  if (!IDENT_RE.test(fnName)) {
    return { data: null, error: { message: `Unsafe function name: ${fnName}` } }
  }
  const keys = Object.keys(args)
  const params = keys.map((k) => toParam(args[k]))
  const placeholders = keys.map((k, i) => `${quoteIdent(k)} := $${i + 1}`)
  const sql = `SELECT ${fnName}(${placeholders.join(', ')}) AS result`

  try {
    const { rows } = await dbQuery<{ result: T }>(sql, params)
    return { data: rows[0]?.result ?? null, error: null }
  } catch (err) {
    return { data: null, error: toPgError(err) }
  }
}

export function createDbClient() {
  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    from<T = any>(table: string) {
      return new QueryBuilder<T>(table)
    },
    rpc,
  }
}

export type DbClient = ReturnType<typeof createDbClient>
