import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { dbExec, dbQuery } from '@/lib/db'
import { SCHEMA_SQL } from '@/lib/schema-sql'

/**
 * One-time database setup: applies supabase/schema.sql to a fresh Postgres
 * database and optionally creates/updates the first admin login. Gated by
 * ADMIN_BOOTSTRAP_SECRET so it can't be called by anyone else. Remove this
 * route once it's been run against production.
 */
export async function POST(request: NextRequest) {
  const secret = process.env.ADMIN_BOOTSTRAP_SECRET
  if (!secret) {
    return NextResponse.json({ error: 'ADMIN_BOOTSTRAP_SECRET not configured' }, { status: 500 })
  }
  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const steps: string[] = []

  await dbExec(SCHEMA_SQL)
  steps.push('schema applied')

  const body = await request.json().catch(() => null)
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
  const password = typeof body?.password === 'string' ? body.password : ''
  const fullName = typeof body?.fullName === 'string' && body.fullName.trim() ? body.fullName.trim() : 'Admin'

  if (email && password) {
    const passwordHash = await bcrypt.hash(password, 10)
    await dbQuery(
      `insert into admin_users (full_name, email, role, color, is_approved, password_hash)
       values ($1, $2, 'owner', 'Bronze', true, $3)
       on conflict (email) do update set password_hash = excluded.password_hash, is_approved = true`,
      [fullName, email, passwordHash],
    )
    steps.push('admin user created/updated')
  }

  return NextResponse.json({ ok: true, steps })
}
