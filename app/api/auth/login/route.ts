import { NextRequest, NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { createAdminSession, verifyAdminCredentials, SESSION_COOKIE } from '@/lib/auth-server'

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null)
  const email = String(body?.email || '').trim()
  const password = String(body?.password || '')

  if (!email || !password) {
    return NextResponse.json({ error: 'Email and password are required' }, { status: 400 })
  }

  const admin = await verifyAdminCredentials(email, password)
  if (!admin) {
    return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 })
  }

  if (!admin.is_approved) {
    return NextResponse.json({ error: 'Your account has not been approved for admin access.' }, { status: 403 })
  }

  const { token, expiresAt } = await createAdminSession(admin.id)
  const cookieStore = await cookies()
  cookieStore.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  })

  return NextResponse.json({ admin })
}
