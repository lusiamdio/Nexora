-- ============================================================================
-- NEXORA EVENT COMMERCE PLATFORM — COMPLETE MISSING SQL BACKEND MIGRATION
-- ============================================================================
-- Consolidates and adds all remaining backend database structures required by
-- server.ts and src/lib/*:
--   1. Enum & Legacy Column Alignment (payment_provider, ledger_entry_type, launch gates)
--   2. Durable Stripe Checkout Sessions (`public.payment_sessions`)
--   3. Durable Stripe & EFT Webhook Replay Protection (`public.payment_webhook_deliveries`)
--   4. Stripe Connect & T+4 Business-Day EFT Batch Settlement Engine (`public.eft_settlement_batches`)
--   5. Quicket Event/Guest/Order/Discount Sync Persistence (`public.quicket_sync_logs`, `public.quicket_guest_passes`, `public.events` external columns)
--   6. Atomic SECURITY DEFINER RPCs, Stale Order/Inventory Expiration, Hardened Privilege Triggers, RLS Policies, & Realtime Publication
-- ============================================================================
-- Safe & idempotent to run directly in the Supabase SQL Editor.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. ENUM & SCHEMA ALIGNMENT
-- ----------------------------------------------------------------------------
ALTER TYPE public.payment_provider ADD VALUE IF NOT EXISTS 'stripe_card';
ALTER TYPE public.payment_provider ADD VALUE IF NOT EXISTS 'nexora_credits';
ALTER TYPE public.payment_provider ADD VALUE IF NOT EXISTS 'eft';
ALTER TYPE public.payment_provider ADD VALUE IF NOT EXISTS 'sandbox';

ALTER TYPE public.ledger_entry_type ADD VALUE IF NOT EXISTS 'credit_token_mint';
ALTER TYPE public.ledger_entry_type ADD VALUE IF NOT EXISTS 'credit_token_redeem';

ALTER TABLE public.country_launch_gates
  ALTER COLUMN supported_gateways SET DEFAULT ARRAY['stripe_card']::public.payment_provider[];

-- Stripe Connect & T+4 EFT fields on organizer_profiles
ALTER TABLE public.organizer_profiles
  ADD COLUMN IF NOT EXISTS bank_country TEXT DEFAULT 'ZA',
  ADD COLUMN IF NOT EXISTS bank_currency TEXT DEFAULT 'ZAR',
  ADD COLUMN IF NOT EXISTS bank_swift_code TEXT,
  ADD COLUMN IF NOT EXISTS eft_verification_status TEXT NOT NULL DEFAULT 'unverified',
  ADD COLUMN IF NOT EXISTS eft_auto_settle BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS stripe_connect_account_id TEXT,
  ADD COLUMN IF NOT EXISTS stripe_external_bank_id TEXT,
  ADD COLUMN IF NOT EXISTS stripe_connect_payouts_enabled BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.organizer_profiles
  DROP CONSTRAINT IF EXISTS organizer_profiles_eft_verification_check;
ALTER TABLE public.organizer_profiles
  ADD CONSTRAINT organizer_profiles_eft_verification_check
  CHECK (eft_verification_status IN ('unverified', 'verified', 'requires_action'));

-- External platform sync columns on events (Quicket / imported events)
ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS external_source TEXT NOT NULL DEFAULT 'nexora',
  ADD COLUMN IF NOT EXISTS external_event_id TEXT,
  ADD COLUMN IF NOT EXISTS external_synced_at TIMESTAMPTZ;

ALTER TABLE public.events
  DROP CONSTRAINT IF EXISTS events_external_source_check;
ALTER TABLE public.events
  ADD CONSTRAINT events_external_source_check
  CHECK (external_source IN ('nexora', 'quicket', 'imported'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_events_external_source_id
  ON public.events (external_source, external_event_id)
  WHERE external_event_id IS NOT NULL;

-- Stripe session & payment intent tracing columns on orders
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS stripe_session_id TEXT,
  ADD COLUMN IF NOT EXISTS stripe_payment_intent_id TEXT;

CREATE INDEX IF NOT EXISTS idx_orders_stripe_session_id
  ON public.orders (stripe_session_id)
  WHERE stripe_session_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. DURABLE PAYMENT SESSIONS (STRIPE CHECKOUT)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_reference TEXT NOT NULL UNIQUE,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  provider public.payment_provider NOT NULL DEFAULT 'stripe_card'::public.payment_provider,
  stripe_session_id TEXT UNIQUE,
  stripe_payment_intent_id TEXT,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL DEFAULT 'ZAR',
  customer_email TEXT NOT NULL,
  authorization_url TEXT,
  status TEXT NOT NULL DEFAULT 'initialized'
    CHECK (status IN ('initialized', 'pending', 'succeeded', 'failed', 'expired', 'cancelled')),
  verified_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_payment_sessions_order_id ON public.payment_sessions(order_id);
CREATE INDEX IF NOT EXISTS idx_payment_sessions_status ON public.payment_sessions(status, created_at DESC);

-- ----------------------------------------------------------------------------
-- 3. DURABLE PAYMENT & EFT WEBHOOK REPLAY DEDUPLICATION
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_webhook_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'stripe_card', 'eft', 'stripe_connect')),
  delivery_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  signature_verified BOOLEAN NOT NULL DEFAULT false,
  order_reference TEXT,
  transfer_reference TEXT,
  mapped_status TEXT,
  payload_summary TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  received_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT unique_payment_webhook_delivery UNIQUE (provider, delivery_id)
);

CREATE INDEX IF NOT EXISTS idx_payment_webhook_deliveries_received
  ON public.payment_webhook_deliveries(provider, received_at DESC);

-- ----------------------------------------------------------------------------
-- 4. T+4 BUSINESS-DAY EFT SETTLEMENT BATCHES
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.eft_settlement_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organizer_id UUID NOT NULL REFERENCES public.organizer_profiles(id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  payout_request_id UUID REFERENCES public.payout_requests(id) ON DELETE SET NULL,
  event_end_at TIMESTAMPTZ,
  unlock_at TIMESTAMPTZ,
  gross_proceeds_minor BIGINT NOT NULL DEFAULT 0 CHECK (gross_proceeds_minor >= 0),
  refunds_reversed_minor BIGINT NOT NULL DEFAULT 0 CHECK (refunds_reversed_minor >= 0),
  net_settlement_minor BIGINT NOT NULL DEFAULT 0 CHECK (net_settlement_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'ZAR',
  status TEXT NOT NULL DEFAULT 'holding'
    CHECK (status IN ('holding', 'cleared_t4', 'disbursing', 'settled', 'failed')),
  stripe_transfer_id TEXT,
  last_error TEXT,
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT unique_eft_settlement_org_event UNIQUE (organizer_id, event_id)
);

CREATE INDEX IF NOT EXISTS idx_eft_batches_org_status
  ON public.eft_settlement_batches(organizer_id, status, unlock_at);

-- ----------------------------------------------------------------------------
-- 5. QUICKET SYNC LOGS & GUEST PASS CACHE
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.quicket_sync_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organizer_id UUID REFERENCES public.organizer_profiles(id) ON DELETE CASCADE,
  event_id UUID REFERENCES public.events(id) ON DELETE SET NULL,
  quicket_event_id TEXT NOT NULL,
  sync_type TEXT NOT NULL CHECK (sync_type IN ('event_import', 'guest_sync', 'order_sync', 'checkin', 'discount_code')),
  records_synced INTEGER NOT NULL DEFAULT 0 CHECK (records_synced >= 0),
  status TEXT NOT NULL DEFAULT 'succeeded' CHECK (status IN ('succeeded', 'partial', 'failed')),
  detail TEXT,
  synced_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.quicket_guest_passes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organizer_id UUID NOT NULL REFERENCES public.organizer_profiles(id) ON DELETE CASCADE,
  event_id UUID REFERENCES public.events(id) ON DELETE SET NULL,
  quicket_event_id TEXT NOT NULL,
  quicket_ticket_id TEXT NOT NULL,
  quicket_order_id TEXT,
  barcode TEXT,
  ticket_type TEXT,
  attendee_name TEXT NOT NULL DEFAULT 'Quicket Guest',
  attendee_email TEXT,
  checked_in BOOLEAN NOT NULL DEFAULT false,
  checked_in_at TIMESTAMPTZ,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT unique_quicket_guest_ticket UNIQUE (organizer_id, quicket_event_id, quicket_ticket_id)
);

CREATE INDEX IF NOT EXISTS idx_quicket_sync_logs_org ON public.quicket_sync_logs(organizer_id, synced_at DESC);
CREATE INDEX IF NOT EXISTS idx_quicket_guests_event ON public.quicket_guest_passes(organizer_id, quicket_event_id);
CREATE INDEX IF NOT EXISTS idx_quicket_guests_barcode ON public.quicket_guest_passes(quicket_event_id, barcode) WHERE barcode IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 6. UPDATED_AT TRIGGER HELPER
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_touch_payment_sessions ON public.payment_sessions;
CREATE TRIGGER trg_touch_payment_sessions
  BEFORE UPDATE ON public.payment_sessions
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS trg_touch_eft_batches ON public.eft_settlement_batches;
CREATE TRIGGER trg_touch_eft_batches
  BEFORE UPDATE ON public.eft_settlement_batches
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- ----------------------------------------------------------------------------
-- 7. HARDENED ORGANIZER PRIVILEGED-COLUMN TRIGGER
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_organizer_privileged_columns()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_bank_changed BOOLEAN;
  v_bypass TEXT := current_setting('app.bypass_org_guard', true);
BEGIN
  IF auth.uid() IS NOT NULL
     AND auth.role() IS DISTINCT FROM 'service_role'
     AND COALESCE(v_bypass, '') <> 'on'
     AND NOT public.is_admin() THEN
    IF NEW.owner_id IS DISTINCT FROM OLD.owner_id
       OR NEW.verified IS DISTINCT FROM OLD.verified
       OR NEW.verification_status IS DISTINCT FROM OLD.verification_status
       OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
       OR NEW.subscription_plan IS DISTINCT FROM OLD.subscription_plan
       OR NEW.commission_rate IS DISTINCT FROM OLD.commission_rate
       OR NEW.total_revenue_minor IS DISTINCT FROM OLD.total_revenue_minor
       OR NEW.stripe_connect_account_id IS DISTINCT FROM OLD.stripe_connect_account_id
       OR NEW.stripe_external_bank_id IS DISTINCT FROM OLD.stripe_external_bank_id
       OR NEW.stripe_connect_payouts_enabled IS DISTINCT FROM OLD.stripe_connect_payouts_enabled
       OR NEW.eft_verification_status IS DISTINCT FROM OLD.eft_verification_status THEN
      RAISE EXCEPTION 'Insufficient privileges to modify restricted organizer compliance, Stripe Connect, or billing columns';
    END IF;
  END IF;

  v_bank_changed := (
    NEW.bank_name IS DISTINCT FROM OLD.bank_name
    OR NEW.bank_account_number IS DISTINCT FROM OLD.bank_account_number
    OR NEW.bank_account_holder IS DISTINCT FROM OLD.bank_account_holder
    OR NEW.bank_branch_code IS DISTINCT FROM OLD.bank_branch_code
    OR NEW.bank_account_type IS DISTINCT FROM OLD.bank_account_type
    OR NEW.bank_swift_code IS DISTINCT FROM OLD.bank_swift_code
    OR NEW.bank_country IS DISTINCT FROM OLD.bank_country
    OR NEW.bank_currency IS DISTINCT FROM OLD.bank_currency
  );

  IF v_bank_changed THEN
    NEW.bank_details_updated_at := timezone('utc'::text, now());
    IF (NEW.bank_name IS DISTINCT FROM OLD.bank_name
        OR NEW.bank_account_number IS DISTINCT FROM OLD.bank_account_number
        OR NEW.bank_account_holder IS DISTINCT FROM OLD.bank_account_holder)
       AND NEW.bank_details_confirmed IS NOT TRUE THEN
      NEW.bank_details_confirmed := false;
      NEW.bank_details_confirmed_at := NULL;
      NEW.eft_verification_status := 'unverified';
    END IF;
  END IF;

  IF NEW.bank_details_confirmed = true THEN
    IF length(trim(COALESCE(NEW.bank_name, ''))) < 2
       OR length(trim(COALESCE(NEW.bank_account_holder, ''))) < 2
       OR length(trim(COALESCE(NEW.bank_account_number, ''))) < 5 THEN
      RAISE EXCEPTION 'Bank name, account holder, and a valid account number are required to confirm settlement banking details';
    END IF;
    IF OLD.bank_details_confirmed IS DISTINCT FROM true OR v_bank_changed THEN
      NEW.bank_details_confirmed_at := timezone('utc'::text, now());
    END IF;
  ELSE
    NEW.bank_details_confirmed_at := NULL;
  END IF;

  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_organizer_privileged_columns ON public.organizer_profiles;
CREATE TRIGGER trg_protect_organizer_privileged_columns
  BEFORE UPDATE ON public.organizer_profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_organizer_privileged_columns();

-- ----------------------------------------------------------------------------
-- 8. ATOMIC BACKEND RPCs (PAYMENTS, WEBHOOKS, T+4 SWEEP, EXPIRY, QUICKET)
-- ----------------------------------------------------------------------------

-- 8.1 Record or update a Stripe Checkout session durably
CREATE OR REPLACE FUNCTION public.record_payment_session(
  p_order_reference TEXT,
  p_amount_minor BIGINT,
  p_currency TEXT,
  p_customer_email TEXT,
  p_stripe_session_id TEXT DEFAULT NULL,
  p_authorization_url TEXT DEFAULT NULL,
  p_order_id UUID DEFAULT NULL,
  p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS public.payment_sessions
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_row public.payment_sessions%ROWTYPE;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: payment session persistence requires service_role or admin';
  END IF;

  INSERT INTO public.payment_sessions (
    order_reference, order_id, provider, stripe_session_id,
    amount_minor, currency, customer_email, authorization_url,
    status, metadata, created_at, updated_at
  ) VALUES (
    trim(p_order_reference),
    p_order_id,
    'stripe_card'::public.payment_provider,
    NULLIF(trim(COALESCE(p_stripe_session_id, '')), ''),
    p_amount_minor,
    upper(COALESCE(NULLIF(trim(p_currency), ''), 'ZAR')),
    lower(trim(p_customer_email)),
    NULLIF(trim(COALESCE(p_authorization_url, '')), ''),
    'initialized',
    COALESCE(p_metadata, '{}'::jsonb),
    v_now,
    v_now
  )
  ON CONFLICT (order_reference) DO UPDATE
    SET order_id = COALESCE(EXCLUDED.order_id, public.payment_sessions.order_id),
        stripe_session_id = COALESCE(EXCLUDED.stripe_session_id, public.payment_sessions.stripe_session_id),
        authorization_url = COALESCE(EXCLUDED.authorization_url, public.payment_sessions.authorization_url),
        metadata = public.payment_sessions.metadata || EXCLUDED.metadata,
        updated_at = v_now
  RETURNING * INTO v_row;

  IF p_stripe_session_id IS NOT NULL THEN
    UPDATE public.orders
    SET stripe_session_id = p_stripe_session_id,
        updated_at = v_now
    WHERE (p_order_id IS NOT NULL AND id = p_order_id)
       OR order_reference = trim(p_order_reference);
  END IF;

  RETURN v_row;
END;
$$;

-- 8.2 Mark payment session verification / webhook result atomically
CREATE OR REPLACE FUNCTION public.mark_payment_session_status(
  p_order_reference TEXT,
  p_status TEXT,
  p_stripe_session_id TEXT DEFAULT NULL,
  p_payment_intent_id TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_row public.payment_sessions%ROWTYPE;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: payment session status updates require service_role or admin';
  END IF;

  UPDATE public.payment_sessions
  SET status = p_status,
      stripe_session_id = COALESCE(NULLIF(trim(COALESCE(p_stripe_session_id, '')), ''), stripe_session_id),
      stripe_payment_intent_id = COALESCE(NULLIF(trim(COALESCE(p_payment_intent_id, '')), ''), stripe_payment_intent_id),
      verified_at = CASE WHEN p_status = 'succeeded' THEN COALESCE(verified_at, v_now) ELSE verified_at END,
      updated_at = v_now
  WHERE order_reference = trim(COALESCE(p_order_reference, ''))
     OR (p_stripe_session_id IS NOT NULL AND stripe_session_id = trim(p_stripe_session_id))
  RETURNING * INTO v_row;

  IF FOUND AND p_status = 'succeeded' THEN
    UPDATE public.orders
    SET payment_status = 'succeeded'::public.order_status,
        payment_provider = 'stripe_card'::public.payment_provider,
        payment_rail = COALESCE(payment_rail, 'card'),
        stripe_session_id = COALESCE(v_row.stripe_session_id, stripe_session_id),
        stripe_payment_intent_id = COALESCE(v_row.stripe_payment_intent_id, stripe_payment_intent_id),
        transaction_reference = COALESCE(v_row.stripe_payment_intent_id, v_row.stripe_session_id, transaction_reference),
        completed_at = COALESCE(completed_at, v_now),
        updated_at = v_now
    WHERE (v_row.order_id IS NOT NULL AND id = v_row.order_id)
       OR order_reference = v_row.order_reference;
  END IF;

  RETURN jsonb_build_object(
    'found', FOUND,
    'order_reference', COALESCE(v_row.order_reference, p_order_reference),
    'status', COALESCE(v_row.status, p_status)
  );
END;
$$;

-- 8.3 Idempotent Payment & EFT Webhook Delivery Deduplication
CREATE OR REPLACE FUNCTION public.record_payment_webhook_delivery(
  p_provider TEXT,
  p_delivery_id TEXT,
  p_event_type TEXT,
  p_signature_verified BOOLEAN,
  p_order_reference TEXT DEFAULT NULL,
  p_transfer_reference TEXT DEFAULT NULL,
  p_mapped_status TEXT DEFAULT NULL,
  p_payload_summary TEXT DEFAULT NULL,
  p_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_inserted_id UUID;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: webhook delivery persistence requires service_role or admin';
  END IF;

  INSERT INTO public.payment_webhook_deliveries (
    provider, delivery_id, event_type, signature_verified,
    order_reference, transfer_reference, mapped_status,
    payload_summary, payload
  ) VALUES (
    lower(trim(p_provider)),
    trim(p_delivery_id),
    trim(p_event_type),
    COALESCE(p_signature_verified, false),
    NULLIF(trim(COALESCE(p_order_reference, '')), ''),
    NULLIF(trim(COALESCE(p_transfer_reference, '')), ''),
    NULLIF(trim(COALESCE(p_mapped_status, '')), ''),
    COALESCE(p_payload_summary, p_event_type),
    COALESCE(p_payload, '{}'::jsonb)
  )
  ON CONFLICT (provider, delivery_id) DO NOTHING
  RETURNING id INTO v_inserted_id;

  RETURN jsonb_build_object(
    'duplicate', (v_inserted_id IS NULL),
    'delivery_id', p_delivery_id,
    'provider', p_provider
  );
END;
$$;

-- 8.4 T+4 Business-Day EFT Batch Sweep RPC
CREATE OR REPLACE FUNCTION public.sweep_organizer_eft_settlements(p_organizer_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_cleared_count INTEGER := 0;
  v_holding_count INTEGER := 0;
  v_total_cleared_minor BIGINT := 0;
  v_batches JSONB := '[]'::jsonb;
  v_rec RECORD;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.is_admin()
     AND NOT public.is_organizer_member(p_organizer_id) THEN
    RAISE EXCEPTION 'Unauthorized: cannot sweep EFT batches for another organizer';
  END IF;

  FOR v_rec IN
    SELECT
      e.id AS event_id,
      e.end_date,
      public.event_eft_unlock_at(e.status, e.end_date) AS unlock_at,
      public.is_event_cleared_for_eft(e.status, e.end_date) AS is_cleared,
      COALESCE(e.currency, MAX(le.currency), 'ZAR') AS currency,
      COALESCE(SUM(CASE WHEN le.type = 'organizer_payable'::public.ledger_entry_type THEN le.credit_minor ELSE 0 END), 0)::BIGINT AS gross_minor,
      COALESCE(SUM(CASE WHEN le.type = 'refund_reversal'::public.ledger_entry_type THEN le.debit_minor ELSE 0 END), 0)::BIGINT AS refunds_minor
    FROM public.events e
    JOIN public.ledger_entries le ON le.event_id = e.id AND le.organizer_id = p_organizer_id
    WHERE e.organizer_id = p_organizer_id
      AND e.status <> 'cancelled'::public.event_status
    GROUP BY e.id, e.end_date, e.status, e.currency
  LOOP
    DECLARE
      v_net BIGINT := GREATEST(0::BIGINT, v_rec.gross_minor - v_rec.refunds_minor);
      v_target_status TEXT := CASE WHEN v_rec.is_cleared THEN 'cleared_t4' ELSE 'holding' END;
      v_batch public.eft_settlement_batches%ROWTYPE;
    BEGIN
      IF v_net <= 0 THEN
        CONTINUE;
      END IF;

      INSERT INTO public.eft_settlement_batches (
        organizer_id, event_id, event_end_at, unlock_at,
        gross_proceeds_minor, refunds_reversed_minor, net_settlement_minor,
        currency, status
      ) VALUES (
        p_organizer_id, v_rec.event_id, v_rec.end_date, v_rec.unlock_at,
        v_rec.gross_minor, v_rec.refunds_minor, v_net,
        v_rec.currency, v_target_status
      )
      ON CONFLICT (organizer_id, event_id) DO UPDATE
        SET event_end_at = EXCLUDED.event_end_at,
            unlock_at = EXCLUDED.unlock_at,
            gross_proceeds_minor = EXCLUDED.gross_proceeds_minor,
            refunds_reversed_minor = EXCLUDED.refunds_reversed_minor,
            net_settlement_minor = EXCLUDED.net_settlement_minor,
            status = CASE
              WHEN public.eft_settlement_batches.status IN ('disbursing', 'settled') THEN public.eft_settlement_batches.status
              ELSE EXCLUDED.status
            END,
            updated_at = v_now
      RETURNING * INTO v_batch;

      IF v_batch.status = 'cleared_t4' THEN
        v_cleared_count := v_cleared_count + 1;
        v_total_cleared_minor := v_total_cleared_minor + v_batch.net_settlement_minor;
      ELSIF v_batch.status = 'holding' THEN
        v_holding_count := v_holding_count + 1;
      END IF;

      v_batches := v_batches || jsonb_build_array(to_jsonb(v_batch));
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'sweptAtUtc', v_now,
    'clearedBatchCount', v_cleared_count,
    'holdingBatchCount', v_holding_count,
    'totalClearedMinor', v_total_cleared_minor,
    'batches', v_batches
  );
END;
$$;

-- 8.5 Reclaim Stale Unpaid Orders & Expired Waitlist Holds
CREATE OR REPLACE FUNCTION public.expire_stale_orders()
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_expired_orders INTEGER := 0;
  v_expired_waitlist INTEGER := 0;
  v_ord RECORD;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: order expiration requires service_role or admin';
  END IF;

  FOR v_ord IN
    SELECT id
    FROM public.orders
    WHERE payment_status IN ('created'::public.order_status, 'pending'::public.order_status)
      AND expires_at < v_now
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.ticket_tiers tt
    SET reserved_count = GREATEST(0, tt.reserved_count - oi.quantity),
        updated_at = v_now
    FROM public.order_items oi
    WHERE oi.order_id = v_ord.id
      AND tt.id = oi.tier_id;

    UPDATE public.orders
    SET payment_status = 'failed'::public.order_status,
        updated_at = v_now
    WHERE id = v_ord.id;

    UPDATE public.payment_sessions
    SET status = 'expired',
        updated_at = v_now
    WHERE order_id = v_ord.id
      AND status IN ('initialized', 'pending');

    v_expired_orders := v_expired_orders + 1;
  END LOOP;

  UPDATE public.waitlist_entries
  SET status = 'expired'::public.waitlist_status
  WHERE status = 'notified'::public.waitlist_status
    AND claim_expires_at IS NOT NULL
    AND claim_expires_at < v_now;

  GET DIAGNOSTICS v_expired_waitlist = ROW_COUNT;

  RETURN jsonb_build_object(
    'expiredOrders', v_expired_orders,
    'expiredWaitlistEntries', v_expired_waitlist,
    'ranAtUtc', v_now
  );
END;
$$;

-- 8.6 Record Quicket Sync Activity & Guest Snapshot Batch
CREATE OR REPLACE FUNCTION public.record_quicket_sync(
  p_organizer_id UUID,
  p_quicket_event_id TEXT,
  p_sync_type TEXT,
  p_event_id UUID DEFAULT NULL,
  p_guests JSONB DEFAULT '[]'::jsonb,
  p_detail TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_count INTEGER := 0;
  v_guest JSONB;
  v_log_id UUID;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.is_admin()
     AND NOT public.is_organizer_member(p_organizer_id) THEN
    RAISE EXCEPTION 'Unauthorized: only organizer members or admins can record Quicket syncs';
  END IF;

  IF p_sync_type = 'guest_sync' AND jsonb_typeof(p_guests) = 'array' THEN
    FOR v_guest IN SELECT * FROM jsonb_array_elements(p_guests)
    LOOP
      INSERT INTO public.quicket_guest_passes (
        organizer_id, event_id, quicket_event_id, quicket_ticket_id,
        quicket_order_id, barcode, ticket_type, attendee_name, attendee_email,
        checked_in, checked_in_at, raw_payload, synced_at
      ) VALUES (
        p_organizer_id,
        p_event_id,
        trim(p_quicket_event_id),
        COALESCE(NULLIF(trim(v_guest->>'ticketId'), ''), NULLIF(trim(v_guest->>'id'), ''), gen_random_uuid()::text),
        NULLIF(trim(COALESCE(v_guest->>'orderId', '')), ''),
        NULLIF(trim(COALESCE(v_guest->>'barcode', '')), ''),
        NULLIF(trim(COALESCE(v_guest->>'ticketType', '')), ''),
        COALESCE(NULLIF(trim(COALESCE(v_guest->>'name', '')), ''), 'Quicket Guest'),
        NULLIF(lower(trim(COALESCE(v_guest->>'email', ''))), ''),
        COALESCE((v_guest->>'checkedIn')::boolean, false),
        CASE WHEN NULLIF(v_guest->>'checkedInAt', '') IS NOT NULL THEN (v_guest->>'checkedInAt')::timestamptz ELSE NULL END,
        v_guest,
        v_now
      )
      ON CONFLICT (organizer_id, quicket_event_id, quicket_ticket_id) DO UPDATE
        SET checked_in = EXCLUDED.checked_in,
            checked_in_at = COALESCE(EXCLUDED.checked_in_at, public.quicket_guest_passes.checked_in_at),
            barcode = COALESCE(EXCLUDED.barcode, public.quicket_guest_passes.barcode),
            attendee_name = EXCLUDED.attendee_name,
            attendee_email = COALESCE(EXCLUDED.attendee_email, public.quicket_guest_passes.attendee_email),
            raw_payload = EXCLUDED.raw_payload,
            synced_at = v_now;

      v_count := v_count + 1;
    END LOOP;
  ELSIF jsonb_typeof(p_guests) = 'array' THEN
    v_count := jsonb_array_length(p_guests);
  END IF;

  INSERT INTO public.quicket_sync_logs (
    organizer_id, event_id, quicket_event_id, sync_type,
    records_synced, status, detail, synced_by, synced_at
  ) VALUES (
    p_organizer_id, p_event_id, trim(p_quicket_event_id), p_sync_type,
    v_count, 'succeeded', p_detail, auth.uid(), v_now
  )
  RETURNING id INTO v_log_id;

  IF p_event_id IS NOT NULL THEN
    UPDATE public.events
    SET external_source = 'quicket',
        external_event_id = trim(p_quicket_event_id),
        external_synced_at = v_now,
        updated_at = v_now
    WHERE id = p_event_id AND organizer_id = p_organizer_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'logId', v_log_id,
    'recordsSynced', v_count,
    'syncedAt', v_now
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. ROW-LEVEL SECURITY (RLS) & LEAST-PRIVILEGE PERMISSIONS
-- ----------------------------------------------------------------------------
ALTER TABLE public.payment_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eft_settlement_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quicket_sync_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quicket_guest_passes ENABLE ROW LEVEL SECURITY;

-- payment_sessions
DROP POLICY IF EXISTS "Service role full access on payment_sessions" ON public.payment_sessions;
CREATE POLICY "Service role full access on payment_sessions"
  ON public.payment_sessions FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Payment sessions readable by owner or admin" ON public.payment_sessions;
CREATE POLICY "Payment sessions readable by owner or admin"
  ON public.payment_sessions FOR SELECT
  USING (
    public.is_admin() OR EXISTS (
      SELECT 1 FROM public.orders o
      WHERE (o.id = order_id OR o.order_reference = order_reference)
        AND o.customer_id = auth.uid()
    )
  );

-- payment_webhook_deliveries (strictly admin / service_role)
DROP POLICY IF EXISTS "Service role full access on payment_webhook_deliveries" ON public.payment_webhook_deliveries;
CREATE POLICY "Service role full access on payment_webhook_deliveries"
  ON public.payment_webhook_deliveries FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Admins read payment webhook deliveries" ON public.payment_webhook_deliveries;
CREATE POLICY "Admins read payment webhook deliveries"
  ON public.payment_webhook_deliveries FOR SELECT
  USING (public.is_admin());

-- eft_settlement_batches
DROP POLICY IF EXISTS "Service role full access on eft_settlement_batches" ON public.eft_settlement_batches;
CREATE POLICY "Service role full access on eft_settlement_batches"
  ON public.eft_settlement_batches FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "EFT batches readable by organizer or admin" ON public.eft_settlement_batches;
CREATE POLICY "EFT batches readable by organizer or admin"
  ON public.eft_settlement_batches FOR SELECT
  USING (public.is_admin() OR public.is_organizer_member(organizer_id));

-- quicket_sync_logs
DROP POLICY IF EXISTS "Service role full access on quicket_sync_logs" ON public.quicket_sync_logs;
CREATE POLICY "Service role full access on quicket_sync_logs"
  ON public.quicket_sync_logs FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Quicket sync logs readable by organizer or admin" ON public.quicket_sync_logs;
CREATE POLICY "Quicket sync logs readable by organizer or admin"
  ON public.quicket_sync_logs FOR SELECT
  USING (public.is_admin() OR public.is_organizer_member(organizer_id));

-- quicket_guest_passes
DROP POLICY IF EXISTS "Service role full access on quicket_guest_passes" ON public.quicket_guest_passes;
CREATE POLICY "Service role full access on quicket_guest_passes"
  ON public.quicket_guest_passes FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Quicket guest passes managed by organizer or admin" ON public.quicket_guest_passes;
CREATE POLICY "Quicket guest passes managed by organizer or admin"
  ON public.quicket_guest_passes FOR ALL
  USING (public.is_admin() OR public.is_organizer_member(organizer_id))
  WITH CHECK (public.is_admin() OR public.is_organizer_member(organizer_id));

-- Table grants
REVOKE ALL ON public.payment_sessions, public.payment_webhook_deliveries, public.eft_settlement_batches, public.quicket_sync_logs, public.quicket_guest_passes FROM PUBLIC, anon;
GRANT SELECT ON public.payment_sessions, public.eft_settlement_batches, public.quicket_sync_logs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.quicket_guest_passes TO authenticated;
GRANT ALL ON public.payment_sessions, public.payment_webhook_deliveries, public.eft_settlement_batches, public.quicket_sync_logs, public.quicket_guest_passes TO service_role;

-- Least-privilege RPC execution grants
REVOKE ALL ON FUNCTION public.record_payment_session(TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_payment_session(TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.mark_payment_session_status(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_payment_session_status(TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.record_payment_webhook_delivery(TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_payment_webhook_delivery(TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.sweep_organizer_eft_settlements(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sweep_organizer_eft_settlements(UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.expire_stale_orders() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_orders() TO service_role;

REVOKE ALL ON FUNCTION public.record_quicket_sync(UUID, TEXT, TEXT, UUID, JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_quicket_sync(UUID, TEXT, TEXT, UUID, JSONB, TEXT) TO authenticated, service_role;

-- Realtime broadcasts for live events, ticket tiers, payments & EFT settlement tables
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.events; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.ticket_tiers; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.organizer_profiles; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.community_highlights; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.payment_sessions; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.eft_settlement_batches; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.quicket_guest_passes; EXCEPTION WHEN duplicate_object THEN NULL; END;
  END IF;
END $$;

-- Community Pulse 7-day auto-expiry migration & cleanup RPC
ALTER TABLE public.community_highlights
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL DEFAULT (timezone('utc'::text, now()) + interval '7 days');

ALTER TABLE public.community_highlights
  ALTER COLUMN author_avatar SET DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_community_highlights_created_at ON public.community_highlights (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_community_highlights_expires_at ON public.community_highlights (expires_at);

DROP POLICY IF EXISTS "Community pulse readable by all" ON public.community_highlights;
CREATE POLICY "Community pulse readable by all"
  ON public.community_highlights FOR SELECT
  USING (
    created_at >= timezone('utc'::text, now()) - interval '7 days'
    AND (expires_at IS NULL OR expires_at > timezone('utc'::text, now()))
  );

DROP POLICY IF EXISTS "Service role full access on community_highlights" ON public.community_highlights;
CREATE POLICY "Service role full access on community_highlights"
  ON public.community_highlights FOR ALL TO service_role
  USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.cleanup_expired_community_highlights()
RETURNS INTEGER
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_deleted INTEGER := 0;
BEGIN
  DELETE FROM public.community_highlights
  WHERE created_at < timezone('utc'::text, now()) - interval '7 days'
     OR (expires_at IS NOT NULL AND expires_at <= timezone('utc'::text, now()));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_expired_community_highlights() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_community_highlights() TO service_role;
