-- ============================================================================
-- NEXORA PLATFORM — MISSING BACKEND TABLES, TRIGGERS, RPCs & RLS MIGRATION
-- ============================================================================
-- Completes Supabase backend coverage for all remaining platform workflows:
--   1. Missing schema columns (promo_codes, orders) & immutable ticket guards
--   2. Missing operational tables:
--        - organizer_integrations
--        - custom_webhooks & webhook_delivery_logs
--        - venue_rfps
--        - marketing_campaigns
--        - priority_tasks
--        - activity_feed
--        - integration_webhook_events (Zernio, Alchemy, OpenAI replay protection)
--        - email_delivery_logs (Zernio / MailerLite dispatch telemetry)
--        - cookie_consent_records (POPIA/GDPR consent audit)
--        - security_key_rotations (Admin key rotation generation & audit)
--   3. Missing atomic SECURITY DEFINER RPCs:
--        - transfer_ticket
--        - submit_refund_request & review_refund_request (with GAAP ledger reversal)
--        - join_waitlist, trigger_waitlist_reclamation (2h rollover), & claim_waitlist_ticket
--        - pair_cashless_wristband & topup_cashless_wristband
--        - validate_promo_code
--        - sync_offline_check_ins
--        - like_community_highlight
--        - record_inbound_webhook
--   4. Missing RLS policies & least-privilege REVOKE/GRANT permissions
-- ============================================================================
-- Safe & idempotent to run directly in the Supabase SQL Editor.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. SCHEMA ADDITIONS ON EXISTING TABLES
-- ----------------------------------------------------------------------------
ALTER TABLE public.promo_codes
  ADD COLUMN IF NOT EXISTS discount_minor BIGINT CHECK (discount_minor IS NULL OR discount_minor >= 0),
  ADD COLUMN IF NOT EXISTS currency TEXT DEFAULT 'ZAR',
  ADD COLUMN IF NOT EXISTS points_spent INTEGER CHECK (points_spent IS NULL OR points_spent >= 0),
  ADD COLUMN IF NOT EXISTS owner_email TEXT;

ALTER TABLE public.promo_codes
  DROP CONSTRAINT IF EXISTS promo_codes_discount_percentage_check;
ALTER TABLE public.promo_codes
  ADD CONSTRAINT promo_codes_discount_percentage_check
  CHECK (discount_percentage >= 0 AND discount_percentage <= 100);

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS custom_answers JSONB NOT NULL DEFAULT '{}'::jsonb;

-- ----------------------------------------------------------------------------
-- 2. MISSING OPERATIONAL & GATEWAY PERSISTENCE TABLES
-- ----------------------------------------------------------------------------

-- 2.1 Organizer third-party integration settings (non-secret metadata only)
CREATE TABLE IF NOT EXISTS public.organizer_integrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organizer_id UUID NOT NULL REFERENCES public.organizer_profiles(id) ON DELETE CASCADE,
  integration_key TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  enabled BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'disconnected'
    CHECK (status IN ('connected', 'disconnected', 'error', 'pending')),
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT unique_organizer_integration UNIQUE (organizer_id, integration_key)
);

-- 2.2 Outbound custom webhooks & delivery telemetry
CREATE TABLE IF NOT EXISTS public.custom_webhooks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organizer_id UUID NOT NULL REFERENCES public.organizer_profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  endpoint_url TEXT NOT NULL CHECK (endpoint_url ~* '^https://'),
  event_types TEXT[] NOT NULL DEFAULT ARRAY['order.succeeded']::TEXT[],
  signing_secret_hint TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  last_triggered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.webhook_delivery_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organizer_id UUID NOT NULL REFERENCES public.organizer_profiles(id) ON DELETE CASCADE,
  webhook_id UUID NOT NULL REFERENCES public.custom_webhooks(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status_code INTEGER,
  latency_ms INTEGER,
  success BOOLEAN NOT NULL DEFAULT false,
  response_preview TEXT,
  delivered_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 2.3 Organizer Venue RFPs
CREATE TABLE IF NOT EXISTS public.venue_rfps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organizer_id UUID NOT NULL REFERENCES public.organizer_profiles(id) ON DELETE CASCADE,
  event_id UUID REFERENCES public.events(id) ON DELETE SET NULL,
  venue_name TEXT NOT NULL,
  city TEXT NOT NULL,
  capacity_needed INTEGER NOT NULL CHECK (capacity_needed > 0),
  preferred_dates TEXT NOT NULL,
  budget_minor BIGINT CHECK (budget_minor IS NULL OR budget_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'ZAR',
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('draft', 'submitted', 'shortlisted', 'quoted', 'accepted', 'declined')),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 2.4 Marketing & social campaigns (Zernio, MailerLite, Meta Ads)
CREATE TABLE IF NOT EXISTS public.marketing_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organizer_id UUID NOT NULL REFERENCES public.organizer_profiles(id) ON DELETE CASCADE,
  event_id UUID REFERENCES public.events(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'whatsapp', 'social', 'sms', 'ads')),
  provider TEXT NOT NULL DEFAULT 'zernio' CHECK (provider IN ('zernio', 'mailerlite', 'meta_ads', 'internal')),
  audience_count INTEGER NOT NULL DEFAULT 0 CHECK (audience_count >= 0),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'active', 'paused', 'completed', 'failed')),
  external_campaign_id TEXT,
  scheduled_for TIMESTAMPTZ,
  metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 2.5 Organizer operational priority tasks
CREATE TABLE IF NOT EXISTS public.priority_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organizer_id UUID NOT NULL REFERENCES public.organizer_profiles(id) ON DELETE CASCADE,
  event_id UUID REFERENCES public.events(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'critical')),
  due_at TIMESTAMPTZ,
  resolved BOOLEAN NOT NULL DEFAULT false,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 2.6 Activity feed timeline
CREATE TABLE IF NOT EXISTS public.activity_feed (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organizer_id UUID REFERENCES public.organizer_profiles(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL DEFAULT 'System',
  type TEXT NOT NULL DEFAULT 'session',
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 2.7 Inbound third-party webhook ingestion & replay deduplication (Zernio, Alchemy, OpenAI, MailerLite)
CREATE TABLE IF NOT EXISTS public.integration_webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL CHECK (provider IN ('zernio', 'alchemy', 'openai', 'mailerlite', 'quicket', 'custom')),
  delivery_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  signature_verified BOOLEAN NOT NULL DEFAULT false,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  processed BOOLEAN NOT NULL DEFAULT true,
  received_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT unique_integration_webhook_delivery UNIQUE (provider, delivery_id)
);

-- 2.8 Transactional email dispatch logs (Zernio SMTP/Email & MailerLite)
CREATE TABLE IF NOT EXISTS public.email_delivery_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  event_id UUID REFERENCES public.events(id) ON DELETE SET NULL,
  recipient_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('zernio', 'mailerlite')),
  status TEXT NOT NULL CHECK (status IN ('sent', 'subscriber_synced', 'failed')),
  external_message_id TEXT,
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 2.9 POPIA / GDPR signed cookie consent ledger
CREATE TABLE IF NOT EXISTS public.cookie_consent_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  subject_hash TEXT NOT NULL,
  necessary BOOLEAN NOT NULL DEFAULT true,
  functional BOOLEAN NOT NULL DEFAULT false,
  analytics BOOLEAN NOT NULL DEFAULT false,
  marketing BOOLEAN NOT NULL DEFAULT false,
  selected_cookies JSONB NOT NULL DEFAULT '{}'::jsonb,
  policy_version TEXT NOT NULL DEFAULT '2026.1',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT unique_cookie_subject UNIQUE (subject_hash)
);

-- 2.10 Cryptographic key rotation audit table
CREATE TABLE IF NOT EXISTS public.security_key_rotations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  generation INTEGER NOT NULL,
  rotated_keys TEXT[] NOT NULL,
  fingerprints JSONB NOT NULL DEFAULT '{}'::jsonb,
  rotated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_label TEXT NOT NULL DEFAULT 'root-passkey-operator',
  rotated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Indexes for new tables
CREATE INDEX IF NOT EXISTS idx_org_integrations_org ON public.organizer_integrations(organizer_id);
CREATE INDEX IF NOT EXISTS idx_custom_webhooks_org ON public.custom_webhooks(organizer_id);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_hook ON public.webhook_delivery_logs(webhook_id, delivered_at DESC);
CREATE INDEX IF NOT EXISTS idx_venue_rfps_org ON public.venue_rfps(organizer_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_campaigns_org ON public.marketing_campaigns(organizer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_priority_tasks_org ON public.priority_tasks(organizer_id, resolved, due_at);
CREATE INDEX IF NOT EXISTS idx_activity_feed_org ON public.activity_feed(organizer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_integration_webhooks_provider ON public.integration_webhook_events(provider, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_logs_order ON public.email_delivery_logs(order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cookie_consent_user ON public.cookie_consent_records(user_id);

-- ----------------------------------------------------------------------------
-- 3. IMMUTABLE TICKET GUARD & TICKET TRANSFER SUPPORT
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_ticket_immutable_columns()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
BEGIN
  IF auth.uid() IS NOT NULL
     AND auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.is_admin() THEN
    -- Prevent attendees from altering pricing, event, order, tier, or check-in/refund state directly
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.ticket_code IS DISTINCT FROM OLD.ticket_code
       OR NEW.order_id IS DISTINCT FROM OLD.order_id
       OR NEW.event_id IS DISTINCT FROM OLD.event_id
       OR NEW.tier_id IS DISTINCT FROM OLD.tier_id
       OR NEW.price_minor IS DISTINCT FROM OLD.price_minor
       OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.checked_in_at IS DISTINCT FROM OLD.checked_in_at
       OR NEW.checked_in_by IS DISTINCT FROM OLD.checked_in_by
       OR NEW.gate IS DISTINCT FROM OLD.gate THEN
      RAISE EXCEPTION 'Insufficient privileges to modify immutable ticket financial or admission columns';
    END IF;

    IF OLD.status IS DISTINCT FROM 'valid'::public.ticket_status OR OLD.transfer_allowed IS NOT TRUE THEN
      RAISE EXCEPTION 'Only active, transferable tickets can be reassigned';
    END IF;
  END IF;

  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_ticket_immutable_columns ON public.tickets;
CREATE TRIGGER trg_protect_ticket_immutable_columns
  BEFORE UPDATE ON public.tickets
  FOR EACH ROW EXECUTE FUNCTION public.protect_ticket_immutable_columns();

CREATE OR REPLACE FUNCTION public.transfer_ticket(
  p_ticket_id UUID,
  p_new_name TEXT,
  p_new_email TEXT
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_ticket public.tickets%ROWTYPE;
  v_tier_name TEXT;
  v_clean_name TEXT := trim(COALESCE(p_new_name, ''));
  v_clean_email TEXT := lower(trim(COALESCE(p_new_email, '')));
  v_new_owner_id UUID;
  v_new_token TEXT;
  v_new_hash TEXT;
  v_new_qr TEXT;
  v_caller_email TEXT := lower(COALESCE(auth.jwt() ->> 'email', ''));
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF length(v_clean_name) < 2 OR v_clean_email = '' OR position('@' IN v_clean_email) = 0 THEN
    RAISE EXCEPTION 'A valid recipient name and email address are required for ticket transfer';
  END IF;

  SELECT * INTO v_ticket
  FROM public.tickets
  WHERE id = p_ticket_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Ticket not found.');
  END IF;

  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.is_admin()
     AND NOT (v_ticket.attendee_id IS NOT NULL AND v_ticket.attendee_id = auth.uid())
     AND lower(COALESCE(v_ticket.attendee_email, '')) IS DISTINCT FROM v_caller_email THEN
    RAISE EXCEPTION 'Unauthorized: you do not own this ticket';
  END IF;

  IF v_ticket.transfer_allowed IS NOT TRUE THEN
    RETURN jsonb_build_object('success', false, 'error', 'Transfers are disabled for this ticket tier.');
  END IF;

  IF v_ticket.status <> 'valid'::public.ticket_status THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only valid unused tickets can be transferred.');
  END IF;

  SELECT name INTO v_tier_name FROM public.ticket_tiers WHERE id = v_ticket.tier_id;
  SELECT id INTO v_new_owner_id FROM public.profiles WHERE lower(email) = v_clean_email LIMIT 1;

  v_new_token := encode(gen_random_bytes(16), 'hex');
  v_new_hash := encode(
    digest(v_ticket.ticket_code || '|' || v_ticket.event_id::text || '|' || v_new_token, 'sha256'),
    'hex'
  );
  v_new_qr := jsonb_build_object(
    'code', v_ticket.ticket_code,
    'eventId', v_ticket.event_id,
    'token', v_new_token,
    'tier', COALESCE(v_tier_name, 'General Admission'),
    'attendee', v_clean_name,
    'transferredAt', v_now
  )::text;

  UPDATE public.tickets
  SET attendee_id = v_new_owner_id,
      attendee_name = v_clean_name,
      attendee_email = v_clean_email,
      token = v_new_token,
      security_hash = v_new_hash,
      qr_payload = v_new_qr,
      updated_at = v_now
  WHERE id = v_ticket.id
  RETURNING * INTO v_ticket;

  INSERT INTO public.audit_logs (
    actor_id, actor_email, actor_role, action, entity_type, entity_id, new_state
  ) VALUES (
    auth.uid(),
    COALESCE(NULLIF(v_caller_email, ''), v_clean_email),
    COALESCE(public.current_user_role(), 'attendee'::public.user_role),
    'TICKET_TRANSFERRED',
    'ticket',
    v_ticket.id::text,
    jsonb_build_object('ticketCode', v_ticket.ticket_code, 'newEmail', v_clean_email, 'newName', v_clean_name)
  );

  RETURN jsonb_build_object('success', true, 'ticket', to_jsonb(v_ticket));
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. REFUND WORKFLOW & DOUBLE-ENTRY GAAP REVERSAL RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_refund_request(
  p_ticket_id UUID,
  p_reason TEXT
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_ticket public.tickets%ROWTYPE;
  v_clean_reason TEXT := trim(COALESCE(p_reason, ''));
  v_caller_email TEXT := lower(COALESCE(auth.jwt() ->> 'email', ''));
  v_req public.refund_requests%ROWTYPE;
BEGIN
  IF length(v_clean_reason) < 3 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Please provide a brief reason for your refund request.');
  END IF;

  SELECT * INTO v_ticket
  FROM public.tickets
  WHERE id = p_ticket_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Ticket not found.');
  END IF;

  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.is_admin()
     AND NOT (v_ticket.attendee_id IS NOT NULL AND v_ticket.attendee_id = auth.uid())
     AND lower(COALESCE(v_ticket.attendee_email, '')) IS DISTINCT FROM v_caller_email THEN
    RAISE EXCEPTION 'Unauthorized: cannot request refund for another attendee ticket';
  END IF;

  IF v_ticket.status <> 'valid'::public.ticket_status THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only unused valid tickets are eligible for refund.');
  END IF;

  IF v_ticket.price_minor <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Complimentary free tickets cannot be refunded.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.refund_requests
    WHERE ticket_id = p_ticket_id AND status IN ('pending', 'approved', 'processed')
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'A refund request already exists for this ticket.');
  END IF;

  INSERT INTO public.refund_requests (
    ticket_id, order_id, event_id, user_id, reason, amount_minor, currency, status
  ) VALUES (
    v_ticket.id, v_ticket.order_id, v_ticket.event_id, COALESCE(auth.uid(), v_ticket.attendee_id),
    v_clean_reason, v_ticket.price_minor, v_ticket.currency, 'pending'
  )
  RETURNING * INTO v_req;

  RETURN jsonb_build_object('success', true, 'request', to_jsonb(v_req));
END;
$$;

CREATE OR REPLACE FUNCTION public.review_refund_request(
  p_request_id UUID,
  p_approve BOOLEAN,
  p_rejection_reason TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_req public.refund_requests%ROWTYPE;
  v_ticket public.tickets%ROWTYPE;
  v_event public.events%ROWTYPE;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_ref TEXT;
BEGIN
  SELECT * INTO v_req
  FROM public.refund_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Refund request not found.');
  END IF;

  SELECT * INTO v_event FROM public.events WHERE id = v_req.event_id;

  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.is_admin()
     AND NOT public.is_organizer_member(v_event.organizer_id) THEN
    RAISE EXCEPTION 'Unauthorized: only the organizing team or platform admin may review refunds';
  END IF;

  IF v_req.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Refund request has already been processed.');
  END IF;

  IF NOT p_approve THEN
    UPDATE public.refund_requests
    SET status = 'rejected',
        rejection_reason = NULLIF(trim(COALESCE(p_rejection_reason, '')), ''),
        reviewed_by = auth.uid(),
        reviewed_at = v_now
    WHERE id = v_req.id
    RETURNING * INTO v_req;

    RETURN jsonb_build_object('success', true, 'request', to_jsonb(v_req));
  END IF;

  SELECT * INTO v_ticket
  FROM public.tickets
  WHERE id = v_req.ticket_id
  FOR UPDATE;

  IF v_ticket.status <> 'valid'::public.ticket_status THEN
    RETURN jsonb_build_object('success', false, 'error', 'Ticket is no longer refundable (' || v_ticket.status || ').');
  END IF;

  UPDATE public.tickets
  SET status = 'refunded'::public.ticket_status,
      refund_reason = v_req.reason,
      updated_at = v_now
  WHERE id = v_ticket.id;

  UPDATE public.ticket_tiers
  SET sold_count = GREATEST(0, sold_count - 1),
      status = CASE WHEN status = 'sold_out' AND GREATEST(0, sold_count - 1) < capacity THEN 'active' ELSE status END,
      updated_at = v_now
  WHERE id = v_ticket.tier_id;

  UPDATE public.refund_requests
  SET status = 'processed',
      reviewed_by = auth.uid(),
      reviewed_at = v_now
  WHERE id = v_req.id
  RETURNING * INTO v_req;

  -- Strictly balanced GAAP reversal pair
  v_ref := 'REF-' || upper(substring(encode(gen_random_bytes(5), 'hex'), 1, 10));
  INSERT INTO public.ledger_entries (
    order_id, event_id, organizer_id, type, account_code, account_name,
    debit_minor, credit_minor, currency, description, reference
  ) VALUES
  (
    v_req.order_id, v_req.event_id, v_event.organizer_id,
    'refund_reversal'::public.ledger_entry_type, '2020', 'Organizer Nexora Wallet Payable',
    v_req.amount_minor, 0, v_req.currency,
    'Refund approved for ticket ' || v_ticket.ticket_code,
    v_ref
  ),
  (
    v_req.order_id, v_req.event_id, v_event.organizer_id,
    'customer_clearing'::public.ledger_entry_type, '1010', 'Gateway Clearing Receivable',
    0, v_req.amount_minor, v_req.currency,
    'Gateway refund disbursement for ticket ' || v_ticket.ticket_code,
    v_ref
  );

  RETURN jsonb_build_object(
    'success', true,
    'request', to_jsonb(v_req),
    'ticketCode', v_ticket.ticket_code,
    'refundReference', v_ref
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. WAITLIST QUEUE, 2-HOUR RECLAMATION & CLAIM ENGINE RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.join_waitlist(
  p_event_id UUID,
  p_tier_id UUID DEFAULT NULL,
  p_email TEXT DEFAULT NULL,
  p_name TEXT DEFAULT NULL,
  p_phone TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_clean_email TEXT := lower(trim(COALESCE(p_email, auth.jwt() ->> 'email', '')));
  v_next_pos INTEGER;
  v_entry public.waitlist_entries%ROWTYPE;
BEGIN
  IF v_clean_email = '' OR position('@' IN v_clean_email) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'A valid email address is required.');
  END IF;

  SELECT * INTO v_entry
  FROM public.waitlist_entries
  WHERE event_id = p_event_id AND lower(email) = v_clean_email;

  IF FOUND THEN
    RETURN jsonb_build_object('success', true, 'alreadyJoined', true, 'entry', to_jsonb(v_entry));
  END IF;

  SELECT COALESCE(MAX(position), 0) + 1
  INTO v_next_pos
  FROM public.waitlist_entries
  WHERE event_id = p_event_id;

  INSERT INTO public.waitlist_entries (
    event_id, tier_id, user_id, email, phone, name, position, status
  ) VALUES (
    p_event_id, p_tier_id, auth.uid(), v_clean_email,
    NULLIF(trim(COALESCE(p_phone, '')), ''),
    NULLIF(trim(COALESCE(p_name, '')), ''),
    v_next_pos,
    'waiting'::public.waitlist_status
  )
  RETURNING * INTO v_entry;

  RETURN jsonb_build_object('success', true, 'alreadyJoined', false, 'entry', to_jsonb(v_entry));
END;
$$;

CREATE OR REPLACE FUNCTION public.trigger_waitlist_reclamation(
  p_event_id UUID,
  p_ticket_count INTEGER DEFAULT 1
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_event public.events%ROWTYPE;
  v_slots INTEGER := GREATEST(1, LEAST(COALESCE(p_ticket_count, 1), 25));
  v_expired_count INTEGER := 0;
  v_candidate RECORD;
  v_token TEXT;
  v_expires TIMESTAMPTZ;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
  v_promoted JSONB := '[]'::jsonb;
BEGIN
  SELECT * INTO v_event FROM public.events WHERE id = p_event_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Event not found.');
  END IF;

  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.is_admin()
     AND NOT public.is_organizer_member(v_event.organizer_id) THEN
    RAISE EXCEPTION 'Unauthorized: only organizers or admins can trigger waitlist reclamation';
  END IF;

  -- Expire timed-out 2-hour notification windows first so slots roll over
  UPDATE public.waitlist_entries
  SET status = 'expired'::public.waitlist_status
  WHERE event_id = p_event_id
    AND status = 'notified'::public.waitlist_status
    AND claim_expires_at IS NOT NULL
    AND claim_expires_at <= v_now;
  GET DIAGNOSTICS v_expired_count = ROW_COUNT;

  FOR v_candidate IN
    SELECT *
    FROM public.waitlist_entries
    WHERE event_id = p_event_id
      AND status = 'waiting'::public.waitlist_status
    ORDER BY position ASC
    LIMIT v_slots
    FOR UPDATE
  LOOP
    v_token := 'CLAIM-' || upper(substring(encode(gen_random_bytes(5), 'hex'), 1, 10));
    v_expires := v_now + interval '2 hours';

    UPDATE public.waitlist_entries
    SET status = 'notified'::public.waitlist_status,
        claim_token = v_token,
        claim_expires_at = v_expires,
        notified_at = v_now,
        dispatch_log = jsonb_build_object(
          'claimWindowMinutes', 120,
          'triggeredAt', v_now,
          'rolloverPolicy', 'Auto-expires after 120 minutes'
        )
    WHERE id = v_candidate.id;

    v_promoted := v_promoted || jsonb_build_array(
      jsonb_build_object(
        'entryId', v_candidate.id,
        'email', v_candidate.email,
        'position', v_candidate.position,
        'claimToken', v_token,
        'claimExpiresAt', v_expires
      )
    );
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'expiredRolledOver', v_expired_count,
    'promotedCount', jsonb_array_length(v_promoted),
    'promoted', v_promoted
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_waitlist_ticket(p_claim_token TEXT)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_clean_token TEXT := upper(trim(COALESCE(p_claim_token, '')));
  v_entry public.waitlist_entries%ROWTYPE;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF v_clean_token = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Claim token is required.');
  END IF;

  SELECT * INTO v_entry
  FROM public.waitlist_entries
  WHERE upper(claim_token) = v_clean_token
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid waitlist claim token.');
  END IF;

  IF v_entry.status = 'claimed'::public.waitlist_status THEN
    RETURN jsonb_build_object('success', true, 'entry', to_jsonb(v_entry));
  END IF;

  IF v_entry.status <> 'notified'::public.waitlist_status THEN
    RETURN jsonb_build_object('success', false, 'error', 'This waitlist hold is no longer active (' || v_entry.status || ').');
  END IF;

  IF v_entry.claim_expires_at IS NOT NULL AND v_entry.claim_expires_at <= v_now THEN
    UPDATE public.waitlist_entries
    SET status = 'expired'::public.waitlist_status
    WHERE id = v_entry.id;
    RETURN jsonb_build_object('success', false, 'error', 'Your 2-hour waitlist claim window has expired.');
  END IF;

  UPDATE public.waitlist_entries
  SET status = 'claimed'::public.waitlist_status,
      claimed_at = v_now
  WHERE id = v_entry.id
  RETURNING * INTO v_entry;

  RETURN jsonb_build_object('success', true, 'entry', to_jsonb(v_entry));
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. CASHLESS RFID WRISTBAND PAIRING & TOP-UP RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pair_cashless_wristband(
  p_uid TEXT,
  p_event_id UUID,
  p_attendee_name TEXT,
  p_attendee_email TEXT,
  p_attendee_phone TEXT DEFAULT NULL,
  p_linked_ticket_id UUID DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_clean_uid TEXT := upper(trim(COALESCE(p_uid, '')));
  v_clean_email TEXT := lower(trim(COALESCE(p_attendee_email, '')));
  v_clean_name TEXT := trim(COALESCE(p_attendee_name, ''));
  v_event public.events%ROWTYPE;
  v_user_id UUID;
  v_wb public.cashless_wristbands%ROWTYPE;
BEGIN
  IF length(v_clean_uid) < 4 OR v_clean_name = '' OR position('@' IN v_clean_email) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Valid wristband UID, attendee name, and email are required.');
  END IF;

  SELECT * INTO v_event FROM public.events WHERE id = p_event_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Event not found.');
  END IF;

  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.is_admin()
     AND COALESCE(public.current_user_role()::text, '') NOT IN ('scanner', 'gate_supervisor')
     AND NOT public.is_organizer_member(v_event.organizer_id)
     AND lower(COALESCE(auth.jwt() ->> 'email', '')) IS DISTINCT FROM v_clean_email THEN
    RAISE EXCEPTION 'Unauthorized wristband pairing attempt';
  END IF;

  SELECT id INTO v_user_id FROM public.profiles WHERE lower(email) = v_clean_email LIMIT 1;

  INSERT INTO public.cashless_wristbands (
    uid, user_id, event_id, linked_ticket_id, attendee_name, attendee_email, attendee_phone, currency, status
  ) VALUES (
    v_clean_uid, v_user_id, p_event_id, p_linked_ticket_id, v_clean_name, v_clean_email,
    NULLIF(trim(COALESCE(p_attendee_phone, '')), ''), v_event.currency, 'active'::public.wristband_status
  )
  ON CONFLICT (uid) DO UPDATE
    SET attendee_name = EXCLUDED.attendee_name,
        attendee_email = EXCLUDED.attendee_email,
        attendee_phone = COALESCE(EXCLUDED.attendee_phone, public.cashless_wristbands.attendee_phone),
        linked_ticket_id = COALESCE(EXCLUDED.linked_ticket_id, public.cashless_wristbands.linked_ticket_id),
        last_tapped_at = timezone('utc'::text, now())
  RETURNING * INTO v_wb;

  RETURN jsonb_build_object('success', true, 'wristband', to_jsonb(v_wb));
END;
$$;

CREATE OR REPLACE FUNCTION public.topup_cashless_wristband(
  p_uid TEXT,
  p_amount_minor BIGINT,
  p_payment_method TEXT DEFAULT 'card'
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_clean_uid TEXT := upper(trim(COALESCE(p_uid, '')));
  v_wb public.cashless_wristbands%ROWTYPE;
  v_event public.events%ROWTYPE;
  v_new_bal BIGINT;
  v_ref TEXT;
BEGIN
  IF p_amount_minor IS NULL OR p_amount_minor <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Top-up amount must be positive.');
  END IF;

  SELECT * INTO v_wb
  FROM public.cashless_wristbands
  WHERE upper(uid) = v_clean_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Wristband UID not found.');
  END IF;

  SELECT * INTO v_event FROM public.events WHERE id = v_wb.event_id;

  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.is_admin()
     AND NOT (v_wb.user_id IS NOT NULL AND v_wb.user_id = auth.uid())
     AND lower(COALESCE(auth.jwt() ->> 'email', '')) IS DISTINCT FROM lower(v_wb.attendee_email)
     AND NOT public.is_organizer_member(v_event.organizer_id) THEN
    RAISE EXCEPTION 'Unauthorized wristband top-up';
  END IF;

  IF v_wb.status <> 'active'::public.wristband_status THEN
    RETURN jsonb_build_object('success', false, 'error', 'Wristband is ' || v_wb.status || '.');
  END IF;

  v_new_bal := v_wb.balance_minor + p_amount_minor;
  v_ref := 'TOP-' || upper(substring(encode(gen_random_bytes(5), 'hex'), 1, 10));

  UPDATE public.cashless_wristbands
  SET balance_minor = v_new_bal,
      last_tapped_at = timezone('utc'::text, now())
  WHERE id = v_wb.id
  RETURNING * INTO v_wb;

  INSERT INTO public.wristband_transactions (
    wristband_id, wristband_uid, type, amount_minor, balance_after_minor, currency, vendor_name, vendor_user_id, reference
  ) VALUES (
    v_wb.id, v_wb.uid, 'topup'::public.wristband_tx_type, p_amount_minor, v_new_bal,
    v_wb.currency, 'Wallet Top-Up (' || COALESCE(NULLIF(trim(COALESCE(p_payment_method, '')), ''), 'card') || ')',
    auth.uid(), v_ref
  );

  RETURN jsonb_build_object('success', true, 'wristband', to_jsonb(v_wb), 'reference', v_ref);
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. PROMO VALIDATION, OFFLINE SCAN SYNC, COMMUNITY LIKES & WEBHOOK INGESTION
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validate_promo_code(
  p_code TEXT,
  p_event_id UUID DEFAULT NULL
)
RETURNS JSONB
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_clean_code TEXT := upper(trim(COALESCE(p_code, '')));
  v_promo public.promo_codes%ROWTYPE;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF v_clean_code = '' THEN
    RETURN jsonb_build_object('valid', false, 'error', 'Promo code is required.');
  END IF;

  SELECT * INTO v_promo
  FROM public.promo_codes
  WHERE upper(code) = v_clean_code
    AND active = true
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('valid', false, 'error', 'Promo code not found or inactive.');
  END IF;

  IF v_promo.times_used >= v_promo.max_uses THEN
    RETURN jsonb_build_object('valid', false, 'error', 'Promo code redemption limit reached.');
  END IF;

  IF v_promo.valid_from > v_now OR (v_promo.valid_to IS NOT NULL AND v_promo.valid_to < v_now) THEN
    RETURN jsonb_build_object('valid', false, 'error', 'Promo code is outside its valid window.');
  END IF;

  IF v_promo.event_id IS NOT NULL AND p_event_id IS NOT NULL AND v_promo.event_id <> p_event_id THEN
    RETURN jsonb_build_object('valid', false, 'error', 'Promo code is not valid for this event.');
  END IF;

  RETURN jsonb_build_object('valid', true, 'promo', to_jsonb(v_promo));
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_offline_check_ins(p_scans JSONB)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_scan JSONB;
  v_res JSONB;
  v_results JSONB := '[]'::jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.is_admin()
     AND COALESCE(public.current_user_role()::text, '') NOT IN ('scanner', 'gate_supervisor', 'organizer') THEN
    RAISE EXCEPTION 'Unauthorized offline gate scan synchronization';
  END IF;

  IF p_scans IS NULL OR jsonb_typeof(p_scans) <> 'array' THEN
    RETURN jsonb_build_object('success', false, 'error', 'p_scans must be a JSON array');
  END IF;

  FOR v_scan IN SELECT * FROM jsonb_array_elements(p_scans)
  LOOP
    v_res := public.record_ticket_scan(
      p_ticket_code => COALESCE(v_scan->>'ticketCode', v_scan->>'code', ''),
      p_staff_name => COALESCE(v_scan->>'staffName', 'Offline Gate Device'),
      p_gate => COALESCE(v_scan->>'gate', 'Main Gate'),
      p_scanner_user_id => auth.uid()
    );
    v_results := v_results || jsonb_build_array(
      jsonb_build_object('ticketCode', COALESCE(v_scan->>'ticketCode', v_scan->>'code', ''), 'outcome', v_res)
    );
  END LOOP;

  RETURN jsonb_build_object('success', true, 'syncedCount', jsonb_array_length(v_results), 'results', v_results);
END;
$$;

CREATE OR REPLACE FUNCTION public.like_community_highlight(p_highlight_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_row public.community_highlights%ROWTYPE;
BEGIN
  UPDATE public.community_highlights
  SET likes_count = likes_count + 1
  WHERE id = p_highlight_id
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Highlight not found.');
  END IF;

  RETURN jsonb_build_object('success', true, 'likesCount', v_row.likes_count);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_inbound_webhook(
  p_provider TEXT,
  p_delivery_id TEXT,
  p_event_type TEXT,
  p_signature_verified BOOLEAN,
  p_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_existing UUID;
  v_inserted_id UUID;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only backend service role or platform admins may record inbound webhook events';
  END IF;

  SELECT id INTO v_existing
  FROM public.integration_webhook_events
  WHERE provider = p_provider AND delivery_id = p_delivery_id;

  IF FOUND THEN
    RETURN jsonb_build_object('received', true, 'duplicate', true, 'id', v_existing);
  END IF;

  INSERT INTO public.integration_webhook_events (
    provider, delivery_id, event_type, signature_verified, payload
  ) VALUES (
    p_provider, p_delivery_id, p_event_type, p_signature_verified, COALESCE(p_payload, '{}'::jsonb)
  )
  RETURNING id INTO v_inserted_id;

  RETURN jsonb_build_object('received', true, 'duplicate', false, 'id', v_inserted_id);
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. ROW-LEVEL SECURITY (RLS) FOR NEW & MISSING POLICIES
-- ----------------------------------------------------------------------------
ALTER TABLE public.organizer_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_delivery_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.venue_rfps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.priority_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_feed ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_delivery_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cookie_consent_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_key_rotations ENABLE ROW LEVEL SECURITY;

-- Missing DELETE policy on public.events (only draft/cancelled or zero-ticket events)
DROP POLICY IF EXISTS "Organizers can delete their own draft or empty events" ON public.events;
CREATE POLICY "Organizers can delete their own draft or empty events"
  ON public.events FOR DELETE TO authenticated
  USING (
    public.is_admin() OR (
      public.is_organizer_member(organizer_id)
      AND NOT EXISTS (SELECT 1 FROM public.tickets t WHERE t.event_id = id)
    )
  );

-- Missing column-guarded UPDATE policy on public.tickets for recipient transfers
DROP POLICY IF EXISTS "Ticket holders or organizers can update transferable tickets" ON public.tickets;
CREATE POLICY "Ticket holders or organizers can update transferable tickets"
  ON public.tickets FOR UPDATE TO authenticated
  USING (
    public.is_admin()
    OR auth.uid() = attendee_id
    OR lower(attendee_email) = lower(COALESCE(auth.jwt() ->> 'email', ''))
  )
  WITH CHECK (
    public.is_admin()
    OR transfer_allowed = true
  );

-- Expand cashless_wristbands & wristband_transactions visibility to event organizers/scanners
DROP POLICY IF EXISTS "Event organizers and scanners can view event wristbands" ON public.cashless_wristbands;
CREATE POLICY "Event organizers and scanners can view event wristbands"
  ON public.cashless_wristbands FOR SELECT TO authenticated
  USING (
    public.current_user_role() IN ('scanner', 'gate_supervisor')
    OR EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.id = event_id AND public.is_organizer_member(e.organizer_id)
    )
  );

DROP POLICY IF EXISTS "Event organizers view wristband transactions" ON public.wristband_transactions;
CREATE POLICY "Event organizers view wristband transactions"
  ON public.wristband_transactions FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.cashless_wristbands w
      JOIN public.events e ON e.id = w.event_id
      WHERE w.id = wristband_id AND public.is_organizer_member(e.organizer_id)
    )
  );

-- Organizer Integrations
DROP POLICY IF EXISTS "Org members and admins manage organizer integrations" ON public.organizer_integrations;
CREATE POLICY "Org members and admins manage organizer integrations"
  ON public.organizer_integrations FOR ALL TO authenticated
  USING (public.is_admin() OR public.is_organizer_member(organizer_id))
  WITH CHECK (public.is_admin() OR public.is_organizer_member(organizer_id));

-- Custom Webhooks & Delivery Logs
DROP POLICY IF EXISTS "Org members and admins manage custom webhooks" ON public.custom_webhooks;
CREATE POLICY "Org members and admins manage custom webhooks"
  ON public.custom_webhooks FOR ALL TO authenticated
  USING (public.is_admin() OR public.is_organizer_member(organizer_id))
  WITH CHECK (public.is_admin() OR public.is_organizer_member(organizer_id));

DROP POLICY IF EXISTS "Org members and admins view webhook delivery logs" ON public.webhook_delivery_logs;
CREATE POLICY "Org members and admins view webhook delivery logs"
  ON public.webhook_delivery_logs FOR SELECT TO authenticated
  USING (public.is_admin() OR public.is_organizer_member(organizer_id));

DROP POLICY IF EXISTS "Org members and admins insert webhook delivery logs" ON public.webhook_delivery_logs;
CREATE POLICY "Org members and admins insert webhook delivery logs"
  ON public.webhook_delivery_logs FOR INSERT TO authenticated
  WITH CHECK (public.is_admin() OR public.is_organizer_member(organizer_id));

-- Venue RFPs
DROP POLICY IF EXISTS "Org members and admins manage venue RFPs" ON public.venue_rfps;
CREATE POLICY "Org members and admins manage venue RFPs"
  ON public.venue_rfps FOR ALL TO authenticated
  USING (public.is_admin() OR public.is_organizer_member(organizer_id))
  WITH CHECK (public.is_admin() OR public.is_organizer_member(organizer_id));

-- Marketing Campaigns
DROP POLICY IF EXISTS "Org members and admins manage marketing campaigns" ON public.marketing_campaigns;
CREATE POLICY "Org members and admins manage marketing campaigns"
  ON public.marketing_campaigns FOR ALL TO authenticated
  USING (public.is_admin() OR public.is_organizer_member(organizer_id))
  WITH CHECK (public.is_admin() OR public.is_organizer_member(organizer_id));

-- Priority Tasks
DROP POLICY IF EXISTS "Org members and admins manage priority tasks" ON public.priority_tasks;
CREATE POLICY "Org members and admins manage priority tasks"
  ON public.priority_tasks FOR ALL TO authenticated
  USING (public.is_admin() OR public.is_organizer_member(organizer_id))
  WITH CHECK (public.is_admin() OR public.is_organizer_member(organizer_id));

-- Activity Feed
DROP POLICY IF EXISTS "Org members and admins read activity feed" ON public.activity_feed;
CREATE POLICY "Org members and admins read activity feed"
  ON public.activity_feed FOR SELECT TO authenticated
  USING (public.is_admin() OR (organizer_id IS NOT NULL AND public.is_organizer_member(organizer_id)));

DROP POLICY IF EXISTS "Org members and admins append activity feed" ON public.activity_feed;
CREATE POLICY "Org members and admins append activity feed"
  ON public.activity_feed FOR INSERT TO authenticated
  WITH CHECK (public.is_admin() OR (organizer_id IS NOT NULL AND public.is_organizer_member(organizer_id)));

-- Integration Webhook Events & Email Logs & Key Rotations (Admin / Service Role Only)
DROP POLICY IF EXISTS "Only admins read integration webhook events" ON public.integration_webhook_events;
CREATE POLICY "Only admins read integration webhook events"
  ON public.integration_webhook_events FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "Email logs readable by recipient, organizer, or admin" ON public.email_delivery_logs;
CREATE POLICY "Email logs readable by recipient, organizer, or admin"
  ON public.email_delivery_logs FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR lower(recipient_email) = lower(COALESCE(auth.jwt() ->> 'email', ''))
    OR EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.id = event_id AND public.is_organizer_member(e.organizer_id)
    )
  );

DROP POLICY IF EXISTS "Only admins read security key rotations" ON public.security_key_rotations;
CREATE POLICY "Only admins read security key rotations"
  ON public.security_key_rotations FOR SELECT TO authenticated
  USING (public.is_admin());

-- Cookie Consent Records (User Owns Own Record)
DROP POLICY IF EXISTS "Users manage own cookie consent records" ON public.cookie_consent_records;
CREATE POLICY "Users manage own cookie consent records"
  ON public.cookie_consent_records FOR ALL TO authenticated
  USING (user_id = auth.uid() OR public.is_admin())
  WITH CHECK (user_id = auth.uid() OR public.is_admin());

-- Fix public.events SELECT policy so anon visitors can browse published events without needing SELECT grant on organizer_profiles
DROP POLICY IF EXISTS "Public events readable by everyone" ON public.events;
CREATE POLICY "Public events readable by everyone"
  ON public.events FOR SELECT
  USING (status = 'published' OR public.is_admin() OR public.is_organizer_member(organizer_id));

-- Harden record_ticket_scan against NULL role bypass
CREATE OR REPLACE FUNCTION public.record_ticket_scan(
  p_ticket_code TEXT,
  p_staff_name TEXT,
  p_gate TEXT,
  p_scanner_user_id UUID DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_ticket RECORD;
  v_result TEXT;
  v_msg TEXT;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.is_admin()
     AND COALESCE(public.current_user_role()::text, '') NOT IN ('scanner', 'gate_supervisor', 'organizer') THEN
    RAISE EXCEPTION 'Unauthorized gate scanner operation';
  END IF;

  SELECT * INTO v_ticket
  FROM public.tickets
  WHERE ticket_code = p_ticket_code
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.check_ins (
      ticket_id, ticket_code, event_id, staff_name, scanner_user_id, gate, result, message
    ) VALUES (
      NULL, p_ticket_code, NULL, p_staff_name, p_scanner_user_id, p_gate, 'invalid', 'Ticket code not found in registry.'
    );
    RETURN jsonb_build_object('success', false, 'result', 'invalid', 'message', 'Invalid Ticket Code.');
  END IF;

  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.is_admin()
     AND COALESCE(public.current_user_role()::text, '') = 'organizer'
     AND NOT EXISTS (
       SELECT 1 FROM public.events e
       WHERE e.id = v_ticket.event_id AND public.is_organizer_member(e.organizer_id)
     ) THEN
    RAISE EXCEPTION 'Unauthorized: ticket does not belong to your organization';
  END IF;

  IF v_ticket.status = 'checked_in' THEN
    v_result := 'already_checked_in';
    v_msg := 'PASSBACK REJECTED: Ticket was already checked in at ' || to_char(v_ticket.checked_in_at, 'HH24:MI:SS') || ' at ' || COALESCE(v_ticket.gate, 'Gate Alpha');
    INSERT INTO public.check_ins (
      ticket_id, ticket_code, event_id, staff_name, scanner_user_id, gate, result, message
    ) VALUES (
      v_ticket.id, v_ticket.ticket_code, v_ticket.event_id, p_staff_name, p_scanner_user_id, p_gate, v_result, v_msg
    );
    RETURN jsonb_build_object('success', false, 'result', v_result, 'message', v_msg, 'ticket', row_to_json(v_ticket));
  ELSIF v_ticket.status IN ('refunded', 'cancelled', 'revoked') THEN
    v_result := 'refunded';
    v_msg := 'ADMISSION DENIED: Ticket has been ' || v_ticket.status || '.';
    INSERT INTO public.check_ins (
      ticket_id, ticket_code, event_id, staff_name, scanner_user_id, gate, result, message
    ) VALUES (
      v_ticket.id, v_ticket.ticket_code, v_ticket.event_id, p_staff_name, p_scanner_user_id, p_gate, v_result, v_msg
    );
    RETURN jsonb_build_object('success', false, 'result', v_result, 'message', v_msg);
  END IF;

  UPDATE public.tickets
  SET status = 'checked_in',
      checked_in_at = timezone('utc'::text, now()),
      checked_in_by = p_staff_name,
      gate = p_gate,
      updated_at = timezone('utc'::text, now())
  WHERE id = v_ticket.id;

  INSERT INTO public.check_ins (
    ticket_id, ticket_code, event_id, staff_name, scanner_user_id, gate, result, message
  ) VALUES (
    v_ticket.id, v_ticket.ticket_code, v_ticket.event_id, p_staff_name, p_scanner_user_id, p_gate, 'valid', 'Access Granted: Verified Attendee Pass.'
  );

  RETURN jsonb_build_object(
    'success', true,
    'result', 'valid',
    'message', 'Approved: Welcome ' || v_ticket.attendee_name || '!',
    'attendeeName', v_ticket.attendee_name,
    'tierName', (SELECT name FROM public.ticket_tiers WHERE id = v_ticket.tier_id)
  );
END;
$$;

-- Revoke Supabase default anon grants on newly created operational & audit tables
REVOKE ALL ON TABLE
  public.organizer_integrations,
  public.custom_webhooks,
  public.webhook_delivery_logs,
  public.venue_rfps,
  public.marketing_campaigns,
  public.priority_tasks,
  public.activity_feed,
  public.integration_webhook_events,
  public.email_delivery_logs,
  public.cookie_consent_records,
  public.security_key_rotations
FROM PUBLIC, anon;

-- Table grants for authenticated sessions (gated by RLS)
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.organizer_integrations,
  public.custom_webhooks,
  public.webhook_delivery_logs,
  public.venue_rfps,
  public.marketing_campaigns,
  public.priority_tasks,
  public.activity_feed,
  public.cookie_consent_records
TO authenticated;

GRANT SELECT ON
  public.integration_webhook_events,
  public.email_delivery_logs,
  public.security_key_rotations
TO authenticated;

-- Least-privilege RPC execution grants
REVOKE ALL ON FUNCTION public.record_ticket_scan(TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_ticket_scan(TEXT, TEXT, TEXT, UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.process_wristband_charge(TEXT, BIGINT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_wristband_charge(TEXT, BIGINT, TEXT, UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.has_confirmed_bank_details(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_confirmed_bank_details(UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.transfer_ticket(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transfer_ticket(UUID, TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_refund_request(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_refund_request(UUID, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.review_refund_request(UUID, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_refund_request(UUID, BOOLEAN, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.join_waitlist(UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.join_waitlist(UUID, UUID, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.trigger_waitlist_reclamation(UUID, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.trigger_waitlist_reclamation(UUID, INTEGER) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.claim_waitlist_ticket(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_waitlist_ticket(TEXT) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.pair_cashless_wristband(TEXT, UUID, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pair_cashless_wristband(TEXT, UUID, TEXT, TEXT, TEXT, UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.topup_cashless_wristband(TEXT, BIGINT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.topup_cashless_wristband(TEXT, BIGINT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.validate_promo_code(TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.validate_promo_code(TEXT, UUID) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.sync_offline_check_ins(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_offline_check_ins(JSONB) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.like_community_highlight(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.like_community_highlight(UUID) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.record_inbound_webhook(TEXT, TEXT, TEXT, BOOLEAN, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_inbound_webhook(TEXT, TEXT, TEXT, BOOLEAN, JSONB) TO authenticated, service_role;
