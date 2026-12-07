import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { getApprovedAdminUser } from '@/lib/auth-server'

export async function POST(request: NextRequest) {
  const admin = await getApprovedAdminUser()
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await request.json().catch(() => null)
  const bookingIds = Array.isArray(body?.bookingIds) ? body.bookingIds.filter((id: unknown) => typeof id === 'string') : []

  if (bookingIds.length === 0) {
    return NextResponse.json({ links: [] })
  }

  const { data, error } = await supabaseAdmin.from('xero_invoice_links').select('*').in('booking_id', bookingIds)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({ links: data || [] })
}
