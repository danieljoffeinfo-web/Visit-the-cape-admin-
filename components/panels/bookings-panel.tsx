'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { format } from 'date-fns'
import { toast } from 'sonner'
import type { BookingInvoiceLink, BookingTab, UnifiedBooking } from '@/lib/bookings'
import { filterBookingsByTab } from '@/lib/bookings'
import { cardStyle, pageTitle, primaryButton, secondaryButton } from '@/lib/theme'
import { BookingsTabBar } from '@/components/bookings/bookings-tab-bar'
import { BookingsTable } from '@/components/bookings/bookings-table'
import { InvoiceViewerDialog } from '@/components/bookings/invoice-viewer-dialog'
import { EditBookingDialog } from '@/components/bookings/edit-booking-dialog'
import { CreateTourForm, emptyTourForm } from '@/components/bookings/create-tour-form'
import { CreateInternalForm, emptyInternalForm } from '@/components/bookings/create-internal-form'
import { CreateAddOnForm } from '@/components/bookings/create-addon-form'

type InvoiceLink = BookingInvoiceLink

/* No fleet entry: a vehicle is booked out from Fleet Manager, against the
   vehicle it belongs to and its existing bookings, which is the only place the
   clash check can run. */
const TAB_CREATE_LABEL: Partial<Record<BookingTab, string>> = {
  tours: '+ New Tour Booking',
  addons: '+ New Add-On Booking',
  internal: '+ New Internal Booking',
}

function parseTab(value: string | null): BookingTab {
  if (
    value === 'tours' ||
    value === 'addons' ||
    value === 'internal' ||
    value === 'website' ||
    value === 'all'
  ) {
    return value
  }
  /* Covers the retired 'fleet' and 'private' tabs, which links and bookmarks
     may still point at. Both now live under views that still exist, so an old
     link lands somewhere sensible rather than on an error. */
  if (value === 'fleet') return 'internal'
  if (value === 'private') return 'website'
  return 'all'
}

export function BookingsPanel({
  initialTab,
  initialAction,
}: {
  initialTab?: BookingTab
  initialAction?: string | null
}) {
  const [activeTab, setActiveTab] = useState<BookingTab>(initialTab || 'all')
  const [bookings, setBookings] = useState<UnifiedBooking[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [showCreate, setShowCreate] = useState(initialAction === 'create')
  const [tourForm, setTourForm] = useState(emptyTourForm)
  const [internalForm, setInternalForm] = useState(emptyInternalForm)
  const [invoiceLinks, setInvoiceLinks] = useState<Record<string, InvoiceLink>>({})
  const [xeroConnected, setXeroConnected] = useState(false)
  const [raising, setRaising] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [sendingId, setSendingId] = useState<string | null>(null)
  const [statusUpdatingId, setStatusUpdatingId] = useState<string | null>(null)
  const [invoiceBooking, setInvoiceBooking] = useState<UnifiedBooking | null>(null)
  const [editingBooking, setEditingBooking] = useState<UnifiedBooking | null>(null)

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab)
    if (initialAction === 'create') setShowCreate(true)
  }, [initialTab, initialAction])

  const loadBookings = useCallback(async () => {
    setLoading(true)
    try {
      const [bookingsRes, xeroRes] = await Promise.all([
        fetch('/api/bookings?type=all', { cache: 'no-store' }),
        fetch('/api/xero/status').then((res) => res.json()),
      ])
      const data = await bookingsRes.json()
      if (!bookingsRes.ok) throw new Error(data.error || 'Failed to load bookings')

      setBookings(data.bookings || [])
      setXeroConnected(!!xeroRes.connected)

      const bookingIds = ((data.bookings || []) as UnifiedBooking[]).map((b) => b.raw_id)
      if (bookingIds.length > 0) {
        const linksRes = await fetch('/api/xero/invoice-links', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bookingIds }),
        })
        const linksData = await linksRes.json()
        const linkMap: Record<string, InvoiceLink> = {}
        for (const l of linksData.links || []) linkMap[l.booking_id] = l as InvoiceLink
        setInvoiceLinks(linkMap)
      } else {
        setInvoiceLinks({})
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load bookings')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadBookings()
  }, [loadBookings])

  const visibleBookings = useMemo(
    () => filterBookingsByTab(bookings, activeTab),
    [bookings, activeTab],
  )

  async function createTour() {
    if (!tourForm.customerName || !tourForm.customerEmail || !tourForm.tourName || !tourForm.tourDate) {
      toast.error('Fill all required fields')
      return
    }
    setSaving(true)
    try {
      const res = await fetch('/api/bookings?type=tour', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(tourForm),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to create')
      toast.success('Tour booking created')
      setShowCreate(false)
      setTourForm(emptyTourForm)
      loadBookings()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to create booking')
    } finally {
      setSaving(false)
    }
  }

  async function createInternal() {
    if (!internalForm.customerName || !internalForm.customerEmail || !internalForm.tourName || !internalForm.tourDate) {
      toast.error('Fill all required fields')
      return
    }
    setSaving(true)
    try {
      const res = await fetch('/api/bookings?type=internal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(internalForm),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to create')
      toast.success('Internal booking created')
      setShowCreate(false)
      setInternalForm(emptyInternalForm)
      loadBookings()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to create booking')
    } finally {
      setSaving(false)
    }
  }

  async function deleteBooking(booking: UnifiedBooking) {
    const label = booking.customer_name || booking.booking_reference || 'this row'
    /* A website booking that has been paid is the only record that money came
       in, so deleting it says so out loud. Cancel keeps the row; delete does
       not. Still allowed — clearing out test rows is exactly what this is for. */
    const paid = (booking.payment_status || '').toLowerCase() === 'paid'
    const warning = paid
      ? `\n\n${label} has PAID. Deleting removes the record of that payment. Cancel the booking instead if you only want to stop it going ahead.`
      : ''
    if (!confirm(`Permanently delete ${label}? This cannot be undone.${warning}`)) return

    setDeletingId(booking.raw_id)
    try {
      const res = await fetch('/api/bookings', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: booking.raw_id, kind: booking.kind }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to delete')
      toast.success('Deleted')
      loadBookings()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to delete')
    } finally {
      setDeletingId(null)
    }
  }

  /**
   * Email the invoice to the customer.
   *
   * Confirms with the address spelled out, because the one thing worse than
   * forgetting to send an invoice is sending it to the wrong person. Nothing
   * else in the dashboard sends on the customer's behalf automatically.
   */
  async function sendInvoice(booking: UnifiedBooking) {
    const to = booking.customer_email
    if (!to) {
      toast.error('This booking has no email address on it. Add one under Edit first.')
      return
    }
    if (!confirm(`Email this invoice to ${to}?`)) return

    setSendingId(booking.raw_id)
    try {
      const res = await fetch('/api/invoices/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingId: booking.raw_id,
          kind: booking.kind,
          to,
          clientName: booking.customer_name,
          total: booking.amount || 0,
          summaryLines: [
            booking.tour_or_vehicle,
            booking.date ? format(new Date(booking.date), 'd MMMM yyyy') : null,
            booking.guests ? `${booking.guests} guests` : null,
          ].filter(Boolean),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to send')
      toast.success(`Invoice sent to ${to}`)
      loadBookings()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to send invoice')
    } finally {
      setSendingId(null)
    }
  }

  async function cancelBooking(booking: UnifiedBooking) {
    if (!confirm('Cancel this booking?')) return
    try {
      if (booking.kind === 'fleet') {
        const res = await fetch('/api/fleet/bookings', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: booking.raw_id }),
        })
        if (!res.ok) throw new Error('Failed to cancel')
      } else {
        const res = await fetch('/api/bookings', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: booking.raw_id, kind: booking.kind, status: 'cancelled' }),
        })
        if (!res.ok) throw new Error('Failed to cancel')
      }
      toast.success('Booking cancelled')
      loadBookings()
    } catch {
      toast.error('Failed to cancel booking')
    }
  }

  async function changePaymentStatus(
    booking: UnifiedBooking,
    paymentStatus: 'pending' | 'paid' | 'cancelled',
  ) {
    const link = invoiceLinks[booking.raw_id]
    if (paymentStatus === 'paid' && link?.xero_invoice_id) {
      const proceed = confirm(
        'Mark this booking as paid in the admin? This does not record a payment in Xero. Xero will remain the official accounting record.',
      )
      if (!proceed) return
    }
    if (paymentStatus === 'cancelled') {
      const proceed = confirm('Mark this booking as cancelled? It will remain in the list as a record.')
      if (!proceed) return
    }

    setStatusUpdatingId(booking.raw_id)
    try {
      const res = booking.kind === 'fleet'
        ? await fetch('/api/fleet/bookings', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: booking.raw_id, operationalStatus: paymentStatus }),
          })
        : await fetch('/api/bookings', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: booking.raw_id,
              kind: booking.kind,
              payment_status: paymentStatus,
              status: paymentStatus === 'cancelled' ? 'cancelled' : 'confirmed',
            }),
          })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to update payment status')
      toast.success(`Booking marked ${paymentStatus}`)
      await loadBookings()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to update payment status')
    } finally {
      setStatusUpdatingId(null)
    }
  }

  async function raiseInvoice(booking: UnifiedBooking) {
    const dated = booking.date ? ` (${format(new Date(booking.date), 'd MMM yyyy')})` : ''
    const description =
      booking.kind === 'private'
        ? `Private Enquiry — ${booking.tour_or_vehicle}`
        : booking.kind === 'addon'
          ? `Add-On Adventures — ${booking.tour_or_vehicle}${dated}`
          : `Tag-Along Tour — ${booking.tour_or_vehicle}${dated}`

    setRaising(booking.raw_id)
    try {
      const res = await fetch('/api/xero/create-invoice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contactName: booking.customer_name,
          contactEmail: booking.customer_email,
          description,
          amount: booking.amount || 0,
          dueDate: new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0],
          bookingId: booking.raw_id,
          bookingType:
            booking.kind === 'private' ? 'private' : booking.kind === 'addon' ? 'addon' : 'tagalong',
          reference: booking.booking_reference || undefined,
          /* One Xero line per experience, so the invoice in the accounts
             matches the PDF the customer was sent. Sending a single lump would
             leave the two disagreeing about a booking they both describe. */
          lineItems: booking.addOnLines?.map((line) => ({
            description: line.quantity > 1 ? `${line.name} × ${line.quantity}` : line.name,
            quantity: line.quantity,
            unitAmount: line.unitAmount,
          })),
        }),
      })
      if (!res.ok) throw new Error()
      toast.success('Invoice raised in Xero')
      loadBookings()
    } catch {
      toast.error('Failed to raise invoice')
    } finally {
      setRaising(null)
    }
  }

  const createLabel = TAB_CREATE_LABEL[activeTab]
  const activeInvoiceLink = invoiceBooking ? invoiceLinks[invoiceBooking.raw_id] : null

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, flexWrap: 'wrap', gap: 12 }}>
        <h1 style={pageTitle}>Bookings</h1>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {!xeroConnected && (
            <a href="/api/xero/connect" style={{ ...secondaryButton, textDecoration: 'none', fontSize: 12, display: 'inline-block' }}>
              Connect Xero
            </a>
          )}
          {createLabel && (
            <button onClick={() => setShowCreate((v) => !v)} style={primaryButton}>
              {createLabel}
            </button>
          )}
        </div>
      </div>

      <BookingsTabBar active={activeTab} onChange={(tab) => { setActiveTab(tab); setShowCreate(false) }} />

      {showCreate && activeTab === 'tours' && (
        <CreateTourForm form={tourForm} setForm={setTourForm} saving={saving} onSubmit={createTour} onCancel={() => setShowCreate(false)} />
      )}
      {showCreate && activeTab === 'internal' && (
        <CreateInternalForm form={internalForm} setForm={setInternalForm} saving={saving} onSubmit={createInternal} onCancel={() => setShowCreate(false)} />
      )}
      {showCreate && activeTab === 'addons' && (
        <CreateAddOnForm
          saving={saving}
          onSaved={() => { setShowCreate(false); loadBookings() }}
          onCancel={() => setShowCreate(false)}
        />
      )}

      <div style={cardStyle}>
        <BookingsTable
          bookings={visibleBookings}
          loading={loading}
          xeroConnected={xeroConnected}
          invoiceLinks={invoiceLinks}
          onCancel={cancelBooking}
          onDelete={deleteBooking}
          onRaiseInvoice={raiseInvoice}
          onViewInvoice={setInvoiceBooking}
          onSendInvoice={sendInvoice}
          onEdit={setEditingBooking}
          onPaymentStatusChange={changePaymentStatus}
          raisingId={raising}
          sendingId={sendingId}
          deletingId={deletingId}
          statusUpdatingId={statusUpdatingId}
          emptyMessage={
            activeTab === 'addons'
              ? 'No add-on bookings yet'
              : activeTab === 'website'
                ? 'Nothing has come off the website yet'
                : activeTab === 'internal'
                  ? 'Nothing booked in-house yet'
                  : activeTab === 'tours'
                    ? 'No tour bookings yet'
                    : 'No bookings in this view yet'
          }
        />
      </div>

      <EditBookingDialog
        booking={editingBooking}
        invoiceLink={editingBooking ? invoiceLinks[editingBooking.raw_id] : null}
        onClose={() => setEditingBooking(null)}
        onSaved={loadBookings}
        onViewInvoice={setInvoiceBooking}
      />

      <InvoiceViewerDialog
        open={!!invoiceBooking}
        booking={invoiceBooking}
        invoiceNumber={activeInvoiceLink?.xero_invoice_number}
        onClose={() => setInvoiceBooking(null)}
      />
    </div>
  )
}

export { parseTab as parseBookingsTab }
