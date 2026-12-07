import { createDbClient } from '@/lib/query-builder'

/**
 * The admin database client.
 *
 * This used to be a Supabase service-role client. The Supabase project was
 * deleted (see git history), so the app now talks to a plain Postgres
 * database (Vercel Postgres) directly through `pg`. `createDbClient()`
 * returns a small shim that supports the same `.from(table).select()...`
 * calling convention this codebase was written against, so call sites did
 * not need to change — see `lib/query-builder.ts` for what it actually
 * supports.
 *
 * The name `supabaseAdmin` is kept (rather than renamed across ~30 files)
 * because it is just a variable name at this point; nothing about it is
 * Supabase-specific anymore.
 */
export const supabaseAdmin = createDbClient()
