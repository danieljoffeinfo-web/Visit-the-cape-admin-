-- Visit The Cape Admin — consolidated Postgres schema
--
-- Run this ONCE against a fresh Vercel Postgres (Neon) database to provision
-- every table the app needs. It replaces all the old per-feature Supabase SQL
-- files (admin_auth_audit_bookings.sql, content_enquiries_rls.sql,
-- content_library.sql, enquiry_replies.sql, fleet_vehicle_images.sql,
-- invoice_numbering.sql, xero_hidden_invoices.sql, supabase-xero-setup.sql),
-- which are gone after the Dec 2026 move off Supabase (the Supabase project
-- was deleted, so there is no data to migrate — this targets an empty
-- database). Differences from the old schema:
--   * No Supabase Auth, no Row Level Security. This app holds one service
--     Postgres connection and enforces authorization in route handlers
--     (getApprovedAdminUser()), so RLS/policies/auth.uid() do not apply.
--   * No Supabase Storage. Vercel Blob replaced it and needs no DB setup —
--     storage.buckets / storage.objects policies are gone; only the plain
--     columns that reference a stored file path remain (e.g. image_url).
--   * admin_users has no auth_user_id; it has password_hash instead, and
--     admin_sessions (new) holds login sessions.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ===========================================================================
-- Admin auth
-- ===========================================================================

CREATE TABLE IF NOT EXISTS admin_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('owner', 'admin', 'staff')),
  color TEXT NOT NULL DEFAULT 'Bronze' CHECK (color IN ('Bronze', 'Blue', 'Green', 'Purple', 'Red')),
  is_approved BOOLEAN NOT NULL DEFAULT false,
  password_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_users_email_idx ON admin_users(email);
CREATE INDEX IF NOT EXISTS admin_users_approved_idx ON admin_users(is_approved) WHERE is_approved = true;

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS admin_users_updated_at ON admin_users;
CREATE TRIGGER admin_users_updated_at
  BEFORE UPDATE ON admin_users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- No admin is seeded here — the old Supabase Auth passwords are gone and
-- unrecoverable. Create the first admin yourself:
--   1. Generate a bcrypt hash: node -e "console.log(require('bcryptjs').hashSync('<password>', 10))"
--   2. Insert it (never commit the real values):
--      INSERT INTO admin_users (full_name, email, role, color, is_approved, password_hash)
--      VALUES ('Your Name', 'you@example.com', 'owner', 'Bronze', true, '<bcrypt hash from step 1>');

-- admin_sessions: `id` is the raw session token (lib/auth-server.ts), not a UUID.
CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  admin_user_id UUID NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_sessions_admin_user_id_idx ON admin_sessions(admin_user_id);
CREATE INDEX IF NOT EXISTS admin_sessions_expires_at_idx ON admin_sessions(expires_at);

-- ===========================================================================
-- Activity log
-- ===========================================================================

CREATE TABLE IF NOT EXISTS activity_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES admin_users(id) ON DELETE SET NULL,
  user_name TEXT NOT NULL,
  user_email TEXT NOT NULL,
  user_color TEXT NOT NULL DEFAULT 'Bronze',
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  entity_label TEXT,
  old_value JSONB,
  new_value JSONB,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS activity_logs_created_at_idx ON activity_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS activity_logs_user_id_idx ON activity_logs(user_id);
CREATE INDEX IF NOT EXISTS activity_logs_entity_type_idx ON activity_logs(entity_type);
CREATE INDEX IF NOT EXISTS activity_logs_action_idx ON activity_logs(action);

-- ===========================================================================
-- Fleet vehicles, tours and add-ons ("products")
-- ===========================================================================

-- One table backs fleet vehicles (family = 'fleet') and other product-like
-- rows the app's `family` discriminator distinguishes.
CREATE TABLE IF NOT EXISTS tour_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE,
  title TEXT NOT NULL,
  family TEXT NOT NULL DEFAULT 'fleet',
  experience_type TEXT,
  booking_mode TEXT,
  pricing_model TEXT,
  summary TEXT,
  duration_label TEXT,
  pickup_notes TEXT,
  image_url TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS tour_products_family_idx ON tour_products(family);
CREATE INDEX IF NOT EXISTS tour_products_active_idx ON tour_products(active);

-- Scheduled tour departures/capacity, read by the dashboard and calendar.
CREATE TABLE IF NOT EXISTS tag_along_tours (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT,
  date DATE NOT NULL,
  seats_total INTEGER NOT NULL DEFAULT 0,
  booked_seats INTEGER NOT NULL DEFAULT 0,
  vehicle_name TEXT,
  departure_time TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS tag_along_tours_date_idx ON tag_along_tours(date);

-- Per-vehicle departure slots (fleet calendar).
CREATE TABLE IF NOT EXISTS tour_departures (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID REFERENCES tour_products(id) ON DELETE CASCADE,
  departure_date DATE NOT NULL,
  departure_time TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS tour_departures_product_id_idx ON tour_departures(product_id);
CREATE INDEX IF NOT EXISTS tour_departures_date_idx ON tour_departures(departure_date);

-- Fleet hire + other booking_type-discriminated bookings (app/api/fleet/bookings).
CREATE TABLE IF NOT EXISTS tour_bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID REFERENCES tour_products(id) ON DELETE SET NULL,
  booking_type TEXT NOT NULL DEFAULT 'fleet',
  status TEXT NOT NULL DEFAULT 'confirmed',
  name TEXT,
  -- NOT NULL by app convention (an omitted email is stored as ''); see
  -- app/api/fleet/bookings/route.ts.
  email TEXT NOT NULL DEFAULT '',
  phone TEXT,
  passengers INTEGER,
  amount NUMERIC,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS tour_bookings_booking_type_idx ON tour_bookings(booking_type);
CREATE INDEX IF NOT EXISTS tour_bookings_product_id_idx ON tour_bookings(product_id);
CREATE INDEX IF NOT EXISTS tour_bookings_status_idx ON tour_bookings(status);

-- Tour/addon/internal bookings (app/api/bookings, app/api/admin/wipe-revenue).
CREATE TABLE IF NOT EXISTS tag_along_bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT,
  email TEXT,
  phone TEXT,
  tour_name TEXT,
  tour_date TEXT,
  tour_id UUID,
  passengers INTEGER,
  amount NUMERIC,
  notes TEXT,
  booking_reference TEXT,
  source TEXT DEFAULT 'website' CHECK (source IN ('website', 'manual', 'internal')),
  booking_type TEXT DEFAULT 'tour',
  status TEXT DEFAULT 'confirmed',
  payment_status TEXT,
  invoice_status TEXT,
  vehicle_name TEXT,
  created_by_user_id UUID REFERENCES admin_users(id) ON DELETE SET NULL,
  created_by_name TEXT,
  created_by_color TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS tag_along_bookings_source_idx ON tag_along_bookings(source);
CREATE INDEX IF NOT EXISTS tag_along_bookings_booking_type_idx ON tag_along_bookings(booking_type);
CREATE INDEX IF NOT EXISTS tag_along_bookings_created_by_idx ON tag_along_bookings(created_by_user_id);

-- ===========================================================================
-- Website content (tours, add-ons, private bookings, enquiries)
--
-- These used to live in a separate "content" Supabase project, merged into
-- the admin project in Oct 2026 (see lib/content-supabase-admin.ts) and now
-- served from this same Postgres database.
-- ===========================================================================

CREATE TABLE IF NOT EXISTS tours (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE,
  name TEXT NOT NULL,
  tagline TEXT,
  category TEXT,
  duration TEXT,
  price_pax NUMERIC,
  price_note TEXT,
  price_private NUMERIC,
  summary TEXT,
  highlights TEXT[],
  itinerary TEXT[],
  experience_intro TEXT,
  included TEXT,
  excluded TEXT,
  what_to_wear TEXT,
  region TEXT,
  display_order INTEGER DEFAULT 0,
  is_published BOOLEAN DEFAULT true,
  is_featured BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS tours_display_order_idx ON tours(display_order);

CREATE TABLE IF NOT EXISTS add_ons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE,
  emoji TEXT,
  name TEXT NOT NULL,
  tagline TEXT,
  description TEXT,
  location TEXT,
  vibe TEXT,
  price NUMERIC,
  price_note TEXT,
  group_size TEXT,
  image TEXT,
  display_order INTEGER DEFAULT 0,
  is_published BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS add_ons_display_order_idx ON add_ons(display_order);

-- Private tours paid for on the website via PayGate.
CREATE TABLE IF NOT EXISTS private_tour_bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_reference TEXT,
  tour_name TEXT,
  tour_date TEXT,
  passengers INTEGER,
  amount_cents BIGINT,
  customer_name TEXT,
  customer_email TEXT,
  payment_status TEXT DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS private_tour_bookings_created_at_idx ON private_tour_bookings(created_at DESC);

-- Website contact enquiries. `experience` is what the public site's form
-- posts; `tour_type` is the admin-side name for the same concept (see
-- lib/enquiries-server.ts withTourType) — both columns are kept since either
-- may be populated depending on which code path wrote the row.
CREATE TABLE IF NOT EXISTS enquiries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  experience TEXT,
  tour_type TEXT,
  message TEXT,
  date TEXT,
  passengers INTEGER,
  status TEXT DEFAULT 'new',
  replied_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS enquiries_created_at_idx ON enquiries(created_at DESC);
CREATE INDEX IF NOT EXISTS enquiries_status_idx ON enquiries(status);

-- Reply audit trail for the enquiries inbox. enquiry_id is a plain reference,
-- not a foreign key, since enquiries used to live in a separate project.
CREATE TABLE IF NOT EXISTS enquiry_replies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  enquiry_id UUID NOT NULL,
  admin_name TEXT,
  admin_email TEXT,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  resend_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS enquiry_replies_enquiry_id_idx ON enquiry_replies(enquiry_id);

-- ===========================================================================
-- CRM
-- ===========================================================================

CREATE TABLE IF NOT EXISTS customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  account_number TEXT,
  business_name TEXT,
  vat_number TEXT,
  address TEXT,
  notes TEXT,
  total_bookings INTEGER NOT NULL DEFAULT 0,
  xero_contact_id TEXT,
  xero_total_invoiced NUMERIC NOT NULL DEFAULT 0,
  xero_last_status TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Plain unique index (not a case-folding one): app/api/xero/contacts posts
-- `.upsert({...}, { onConflict: 'email' })`, and Postgres ON CONFLICT (email)
-- requires an index on exactly that column. The app always lowercases email
-- before writing it, so this is effectively case-insensitive in practice.
CREATE UNIQUE INDEX IF NOT EXISTS customers_email_idx ON customers(email);

-- ===========================================================================
-- Content library (social media asset planner)
-- ===========================================================================

CREATE TABLE IF NOT EXISTS content_media (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  storage_path TEXT NOT NULL UNIQUE,
  media_kind TEXT NOT NULL DEFAULT 'image',
  created_by_user_id UUID,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS content_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  media_id UUID REFERENCES content_media(id) ON DELETE SET NULL,
  scheduled_date DATE NOT NULL,
  platform TEXT NOT NULL,
  placement TEXT NOT NULL DEFAULT 'post',
  caption TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS content_allocations_date_idx ON content_allocations (scheduled_date);
CREATE INDEX IF NOT EXISTS content_allocations_platform_idx ON content_allocations (platform);

-- ===========================================================================
-- Xero integration
-- ===========================================================================

CREATE TABLE IF NOT EXISTS xero_tokens (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  access_token TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  tenant_id TEXT UNIQUE NOT NULL,
  org_name TEXT NOT NULL DEFAULT '',
  expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS xero_tracking_map (
  tour_type TEXT PRIMARY KEY,
  xero_category_id TEXT,
  xero_option_id TEXT,
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS xero_invoice_links (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  booking_id TEXT NOT NULL,
  booking_type TEXT NOT NULL DEFAULT 'tag_along',
  xero_invoice_id TEXT NOT NULL,
  xero_invoice_number TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- Unique, not just indexed: lib/xero-invoices.ts and app/api/fleet/bookings
-- upsert with onConflict: 'booking_id', which needs an index on exactly that
-- column to satisfy Postgres's ON CONFLICT target.
CREATE UNIQUE INDEX IF NOT EXISTS xero_invoice_links_booking_idx ON xero_invoice_links(booking_id);

-- Invoices an admin has removed from the Accounting list — display filter
-- only, never touches the record in Xero.
CREATE TABLE IF NOT EXISTS xero_hidden_invoices (
  xero_invoice_id TEXT PRIMARY KEY,
  invoice_number TEXT,
  contact_name TEXT,
  hidden_by_user_id UUID REFERENCES admin_users(id) ON DELETE SET NULL,
  hidden_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS xero_hidden_invoices_created_at_idx ON xero_hidden_invoices (created_at DESC);

-- Sequential invoice numbers: INV-0001, INV-0002, …
CREATE SEQUENCE IF NOT EXISTS vtc_invoice_seq START WITH 1 INCREMENT BY 1;

CREATE OR REPLACE FUNCTION next_invoice_number()
RETURNS TEXT
LANGUAGE sql
AS $$
  SELECT 'INV-' || LPAD(nextval('vtc_invoice_seq')::TEXT, 4, '0');
$$;
