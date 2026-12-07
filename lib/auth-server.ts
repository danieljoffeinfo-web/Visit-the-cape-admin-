import { randomBytes } from 'crypto'
import bcrypt from 'bcryptjs'
import { cookies } from 'next/headers'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { AdminUser } from '@/lib/auth-types'

/**
 * Admin authentication.
 *
 * This used to be Supabase Auth (a Supabase `auth.users` row per admin,
 * linked to `admin_users` by `auth_user_id`). The Supabase project is gone,
 * so logins are now a plain email + bcrypt password hash in `admin_users`
 * itself, and a session is a random token in `admin_sessions`, set as an
 * httpOnly cookie. `getApprovedAdminUser()` keeps its exact name and return
 * shape — every API route in this app calls it the same way, so none of
 * them needed to change.
 */

export const SESSION_COOKIE = 'admin_session'
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 days

export async function getApprovedAdminUser(): Promise<AdminUser | null> {
  const cookieStore = await cookies()
  const token = cookieStore.get(SESSION_COOKIE)?.value
  if (!token) return null

  const { data: session } = await supabaseAdmin
    .from('admin_sessions')
    .select('admin_user_id,expires_at')
    .eq('id', token)
    .maybeSingle()

  if (!session) return null

  if (new Date(session.expires_at as string).getTime() <= Date.now()) {
    await supabaseAdmin.from('admin_sessions').delete().eq('id', token)
    return null
  }

  const { data: admin } = await supabaseAdmin
    .from('admin_users')
    .select('id,full_name,email,role,color,is_approved,created_at,updated_at')
    .eq('id', session.admin_user_id as string)
    .eq('is_approved', true)
    .maybeSingle()

  if (!admin) return null
  return admin as AdminUser
}

/** Kept for parity with the old name used by the auth API routes. */
export async function getSessionUser() {
  return getApprovedAdminUser()
}

/**
 * The admin profile for the current session, whether or not it is approved.
 *
 * Used only by `/api/auth/me`, which needs to tell "no session" (401) apart
 * from "session belongs to an admin who isn't approved" (403) — a
 * distinction `getApprovedAdminUser()` collapses by design, since every
 * other route only ever needs to know "is this caller allowed in".
 */
export async function getAdminProfileForSession(): Promise<AdminUser | null> {
  const cookieStore = await cookies()
  const token = cookieStore.get(SESSION_COOKIE)?.value
  if (!token) return null

  const { data: session } = await supabaseAdmin
    .from('admin_sessions')
    .select('admin_user_id,expires_at')
    .eq('id', token)
    .maybeSingle()

  if (!session) return null
  if (new Date(session.expires_at as string).getTime() <= Date.now()) {
    await supabaseAdmin.from('admin_sessions').delete().eq('id', token)
    return null
  }

  const { data: admin } = await supabaseAdmin
    .from('admin_users')
    .select('id,full_name,email,role,color,is_approved,created_at,updated_at')
    .eq('id', session.admin_user_id as string)
    .maybeSingle()

  return (admin as AdminUser) || null
}

export async function requireApprovedAdmin() {
  const admin = await getApprovedAdminUser()
  if (!admin) {
    return { admin: null, error: 'Unauthorized' as const }
  }
  return { admin, error: null }
}

export function generateBookingReference(prefix = 'VTB') {
  const stamp = Date.now().toString(36).toUpperCase()
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase()
  return `${prefix}-${stamp}-${rand}`
}

/** Email + password against `admin_users.password_hash`. Does not check `is_approved`. */
export async function verifyAdminCredentials(email: string, password: string): Promise<AdminUser | null> {
  const trimmedEmail = email.trim()
  if (!trimmedEmail || !password) return null

  const { data } = await supabaseAdmin
    .from('admin_users')
    .select('id,full_name,email,role,color,is_approved,created_at,updated_at,password_hash')
    .ilike('email', trimmedEmail)
    .maybeSingle<AdminUser & { password_hash: string | null }>()

  if (!data || !data.password_hash) return null

  const ok = await bcrypt.compare(password, data.password_hash)
  if (!ok) return null

  const { id, full_name, email: adminEmail, role, color, is_approved, created_at, updated_at } = data
  return { id, full_name, email: adminEmail, role, color, is_approved, created_at, updated_at }
}

export async function createAdminSession(adminId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString('hex')
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS)

  const { error } = await supabaseAdmin.from('admin_sessions').insert({
    id: token,
    admin_user_id: adminId,
    expires_at: expiresAt.toISOString(),
  })

  if (error) throw new Error(error.message)
  return { token, expiresAt }
}

export async function destroyAdminSession(token: string) {
  await supabaseAdmin.from('admin_sessions').delete().eq('id', token)
}
