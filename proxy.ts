import { NextResponse, type NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { SESSION_COOKIE } from '@/lib/auth-server'

const PUBLIC_PATHS = [
  '/login',
  '/api/auth',
  '/api/xero/callback',
  '/api/xero/connect',
  '/api/website/enquiry',
  '/api/website/fleet-availability',
  '/api/paygate/checkout',
  '/api/fleet/vehicles/image',
  '/api/admin/bootstrap',
  '/js',
]

function isPublicPath(pathname: string) {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

/**
 * Renamed from `middleware` in Next.js 16 — see the Proxy docs.
 *
 * This is an optimistic gate only: it checks the `admin_session` cookie
 * against `admin_sessions`/`admin_users` and turns anonymous or unapproved
 * visitors away early. It is NOT the authorization boundary — every route
 * handler re-checks the caller with `getApprovedAdminUser()`.
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  const token = request.cookies.get(SESSION_COOKIE)?.value

  let isApproved = false
  if (token) {
    const { data: session } = await supabaseAdmin
      .from('admin_sessions')
      .select('admin_user_id,expires_at')
      .eq('id', token)
      .maybeSingle()

    if (session && new Date(session.expires_at as string).getTime() > Date.now()) {
      const { data: admin } = await supabaseAdmin
        .from('admin_users')
        .select('is_approved')
        .eq('id', session.admin_user_id as string)
        .maybeSingle()
      isApproved = !!admin?.is_approved
    }
  }

  if (isPublicPath(pathname)) {
    if (token && isApproved && pathname === '/login') {
      const url = request.nextUrl.clone()
      url.pathname = '/'
      return NextResponse.redirect(url)
    }
    return NextResponse.next()
  }

  if (!token) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    url.searchParams.set('redirect', pathname)
    return NextResponse.redirect(url)
  }

  if (!isApproved && pathname.startsWith('/api/') && !pathname.startsWith('/api/auth/')) {
    return NextResponse.json({ error: 'Not approved for admin access' }, { status: 403 })
  }

  return NextResponse.next()
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
