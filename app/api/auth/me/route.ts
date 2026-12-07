import { NextResponse } from 'next/server'
import { getAdminProfileForSession, getApprovedAdminUser } from '@/lib/auth-server'

export async function GET() {
  const admin = await getAdminProfileForSession()
  if (!admin) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  }

  if (!admin.is_approved) {
    return NextResponse.json({ error: 'Not approved' }, { status: 403 })
  }

  return NextResponse.json({ admin, email: admin.email })
}

export async function POST() {
  const admin = await getApprovedAdminUser()
  if (!admin) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  return NextResponse.json({ admin })
}
