import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { dbQuery } from '@/lib/db'

/**
 * One-time admin-creation route, same pattern as the schema bootstrap route
 * (removed after use): there's no in-app admin-management UI yet, so this is
 * the only way to add a login. Gated by ADMIN_BOOTSTRAP_SECRET. Remove this
 * route (and its PUBLIC_PATHS entry in proxy.ts) once it's been run.
 */
export async function POST(request: NextRequest) {
  const secret = process.env.ADMIN_BOOTSTRAP_SECRET
  if (!secret) {
    return NextResponse.json({ error: 'ADMIN_BOOTSTRAP_SECRET not configured' }, { status: 500 })
  }
  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = await request.json().catch(() => null)
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
  const password = typeof body?.password === 'string' ? body.password : ''
  const fullName = typeof body?.fullName === 'string' && body.fullName.trim() ? body.fullName.trim() : 'Admin'
  const role = typeof body?.role === 'string' && ['owner', 'admin', 'staff'].includes(body.role) ? body.role : 'staff'

  if (!email || !password) {
    return NextResponse.json({ error: 'email and password are required' }, { status: 400 })
  }

  const passwordHash = await bcrypt.hash(password, 10)
  await dbQuery(
    `insert into admin_users (full_name, email, role, color, is_approved, password_hash)
     values ($1, $2, $3, 'Bronze', true, $4)
     on conflict (email) do update set password_hash = excluded.password_hash, is_approved = true, role = excluded.role`,
    [fullName, email, role, passwordHash],
  )

  return NextResponse.json({ ok: true })
}
