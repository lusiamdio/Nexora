-- ============================================================================
-- NEXORA PLATFORM — REAL-TIME EFT & T+4 BUSINESS-DAY SETTLEMENT MIGRATION
-- ============================================================================
-- Enforces:
--   1. Extended Organizer EFT Banking Columns (Country, Currency, SWIFT/BIC, Verification, Auto-Settle)
--   2. Real-Time EFT Settlement Metadata on `public.payout_requests`
--   3. Exact Mon–Fri `add_business_days(TIMESTAMPTZ, 4)` Post-Event Clearing Rule
--      (Funds unlock for EFT 4 business days after each event concludes)
--   4. Updated `v_organizer_wallet_summary`, `get_organizer_wallet_summary`,
--      `upsert_organizer_bank_details`, & `request_organizer_payout`
--   5. Supabase Realtime Publication on `payout_requests`, `ledger_entries`, `events`, `organizer_profiles`
-- ============================================================================
-- Safe & idempotent to run directly in the Supabase SQL Editor.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. SCHEMA ADDITIONS ON ORGANIZER PROFILES & PAYOUT REQUESTS
-- ----------------------------------------------------------------------------
ALTER TABLE public.organizer_profiles
  ADD COLUMN IF NOT EXISTS bank_country TEXT DEFAULT 'ZA',
  ADD COLUMN IF NOT EXISTS bank_currency TEXT DEFAULT 'ZAR',
  ADD COLUMN IF NOT EXISTS bank_swift_code TEXT,
  ADD COLUMN IF NOT EXISTS eft_verification_status TEXT NOT NULL DEFAULT 'unverified',
  ADD COLUMN IF NOT EXISTS eft_auto_settle BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE public.organizer_profiles
  DROP CONSTRAINT IF EXISTS organizer_profiles_eft_verification_check;
ALTER TABLE public.organizer_profiles
  ADD CONSTRAINT organizer_profiles_eft_verification_check
  CHECK (eft_verification_status IN ('unverified', 'verified', 'requires_action'));

ALTER TABLE public.payout_requests
  ADD COLUMN IF NOT EXISTS payout_rail TEXT NOT NULL DEFAULT 'eft',
  ADD COLUMN IF NOT EXISTS settlement_unlock_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS eft_provider TEXT,
  ADD COLUMN IF NOT EXISTS eft_trace_id TEXT;

ALTER TABLE public.payout_requests
  DROP CONSTRAINT IF EXISTS payout_requests_payout_rail_check;
ALTER TABLE public.payout_requests
  ADD CONSTRAINT payout_requests_payout_rail_check
  CHECK (payout_rail IN ('eft', 'stripe_connect', 'mpesa_b2c'));

-- ----------------------------------------------------------------------------
-- 2. T+4 BUSINESS DAYS CALCULATION & EFT CLEARING FUNCTIONS
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.add_business_days(
  p_start TIMESTAMPTZ,
  p_business_days INTEGER DEFAULT 4
)
RETURNS TIMESTAMPTZ
IMMUTABLE
LANGUAGE plpgsql AS $$
DECLARE
  v_cursor TIMESTAMPTZ := p_start;
  v_counted INTEGER := 0;
  v_target INTEGER := GREATEST(0, COALESCE(p_business_days, 4));
  v_guard INTEGER := 0;
  v_isodow INTEGER;
BEGIN
  IF p_start IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_target = 0 THEN
    RETURN p_start;
  END IF;

  WHILE v_counted < v_target AND v_guard < 365 LOOP
    v_cursor := v_cursor + interval '1 day';
    v_isodow := EXTRACT(ISODOW FROM v_cursor AT TIME ZONE 'UTC')::INTEGER;
    IF v_isodow BETWEEN 1 AND 5 THEN
      v_counted := v_counted + 1;
    END IF;
    v_guard := v_guard + 1;
  END LOOP;

  RETURN v_cursor;
END;
$$;

CREATE OR REPLACE FUNCTION public.event_eft_unlock_at(
  p_status public.event_status,
  p_end_date TIMESTAMPTZ
)
RETURNS TIMESTAMPTZ
IMMUTABLE
LANGUAGE sql AS $$
  SELECT CASE
    WHEN p_status IN ('cancelled'::public.event_status, 'draft'::public.event_status) OR p_end_date IS NULL
      THEN NULL
    ELSE public.add_business_days(p_end_date, 4)
  END;
$$;

CREATE OR REPLACE FUNCTION public.is_event_cleared_for_eft(
  p_status public.event_status,
  p_end_date TIMESTAMPTZ
)
RETURNS BOOLEAN
STABLE
LANGUAGE sql AS $$
  SELECT (
    public.is_event_completed(p_status, p_end_date)
    AND p_end_date IS NOT NULL
    AND timezone('utc'::text, now()) >= public.add_business_days(p_end_date, 4)
  );
$$;

-- ----------------------------------------------------------------------------
-- 3. UPDATED BANK DETAILS UPSERT RPC WITH EFT METADATA
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.upsert_organizer_bank_details(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN);

CREATE OR REPLACE FUNCTION public.upsert_organizer_bank_details(
  p_organizer_id UUID,
  p_bank_name TEXT,
  p_account_holder TEXT,
  p_account_number TEXT,
  p_confirm_account_number TEXT,
  p_branch_code TEXT DEFAULT NULL,
  p_account_type TEXT DEFAULT 'Business Cheque',
  p_confirmed BOOLEAN DEFAULT true,
  p_swift_code TEXT DEFAULT NULL,
  p_country TEXT DEFAULT 'ZA',
  p_currency TEXT DEFAULT 'ZAR',
  p_auto_settle BOOLEAN DEFAULT true
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_org public.organizer_profiles%ROWTYPE;
  v_bank TEXT := trim(COALESCE(p_bank_name, ''));
  v_holder TEXT := trim(COALESCE(p_account_holder, ''));
  v_acc TEXT := regexp_replace(trim(COALESCE(p_account_number, '')), '\s+', '', 'g');
  v_confirm_acc TEXT := regexp_replace(trim(COALESCE(p_confirm_account_number, '')), '\s+', '', 'g');
  v_branch TEXT := regexp_replace(trim(COALESCE(p_branch_code, '')), '\s+', '', 'g');
  v_swift TEXT := upper(regexp_replace(trim(COALESCE(p_swift_code, '')), '\s+', '', 'g'));
  v_country TEXT := COALESCE(NULLIF(upper(trim(COALESCE(p_country, ''))), ''), 'ZA');
  v_currency TEXT := COALESCE(NULLIF(upper(trim(COALESCE(p_currency, ''))), ''), 'ZAR');
  v_type TEXT := COALESCE(NULLIF(trim(COALESCE(p_account_type, '')), ''), 'Business Cheque');
  v_auto_settle BOOLEAN := COALESCE(p_auto_settle, true);
  v_actor_email TEXT;
  v_actor_role public.user_role;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.is_admin()
     AND NOT EXISTS (
       SELECT 1 FROM public.organizer_profiles o
       WHERE o.id = p_organizer_id AND o.owner_id = auth.uid()
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.team_members tm
       WHERE tm.organization_id = p_organizer_id
         AND tm.user_id = auth.uid()
         AND tm.status = 'active'
         AND tm.role IN ('Organization Owner', 'Administrator', 'Finance Manager')
     ) THEN
    RAISE EXCEPTION 'Unauthorized: only organization owners, admins, or finance managers can update settlement bank details';
  END IF;

  IF p_confirmed IS NOT TRUE THEN
    RAISE EXCEPTION 'You must confirm your settlement bank account details before saving';
  END IF;

  IF length(v_bank) < 2 OR length(v_holder) < 2 OR length(v_acc) < 5 THEN
    RAISE EXCEPTION 'Provide a valid bank name, account holder name, and account number (minimum 5 characters)';
  END IF;

  IF v_acc <> v_confirm_acc THEN
    RAISE EXCEPTION 'Account number and confirmation account number do not match';
  END IF;

  IF length(v_swift) > 0 AND v_swift !~ '^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$' THEN
    RAISE EXCEPTION 'SWIFT / BIC code must be 8 or 11 valid ISO 9362 characters';
  END IF;

  UPDATE public.organizer_profiles
  SET bank_name = v_bank,
      bank_account_holder = v_holder,
      bank_account_number = v_acc,
      bank_branch_code = NULLIF(v_branch, ''),
      bank_swift_code = NULLIF(v_swift, ''),
      bank_country = v_country,
      bank_currency = v_currency,
      bank_account_type = v_type,
      eft_verification_status = 'verified',
      eft_auto_settle = v_auto_settle,
      bank_details_confirmed = true,
      bank_details_confirmed_at = v_now,
      bank_details_updated_at = v_now,
      updated_at = v_now
  WHERE id = p_organizer_id
  RETURNING * INTO v_org;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organizer profile not found';
  END IF;

  UPDATE public.events
  SET payout_settings = jsonb_build_object(
        'bankName', v_bank,
        'accountNumber', v_acc,
        'accountHolder', v_holder,
        'branchCode', NULLIF(v_branch, ''),
        'swiftCode', NULLIF(v_swift, ''),
        'country', v_country,
        'currency', v_currency,
        'accountType', v_type,
        'eftAutoSettle', v_auto_settle,
        'settlementBusinessDays', 4,
        'confirmed', true,
        'confirmedAt', v_now
      ),
      updated_at = v_now
  WHERE organizer_id = p_organizer_id;

  SELECT email, role INTO v_actor_email, v_actor_role
  FROM public.profiles
  WHERE id = auth.uid();

  INSERT INTO public.audit_logs (
    actor_id, actor_email, actor_role, action, entity_type, entity_id, new_state
  ) VALUES (
    auth.uid(),
    COALESCE(v_actor_email, v_org.email),
    COALESCE(v_actor_role, 'organizer'::public.user_role),
    'SETTLEMENT_EFT_BANK_CONFIRMED',
    'organizer_profile',
    p_organizer_id::text,
    jsonb_build_object(
      'bank_name', v_bank,
      'account_holder', v_holder,
      'masked_account', '••••' || right(v_acc, 4),
      'branch_code', NULLIF(v_branch, ''),
      'swift_code', NULLIF(v_swift, ''),
      'country', v_country,
      'currency', v_currency,
      'eft_auto_settle', v_auto_settle,
      'confirmed_at', v_now
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'organizer_id', v_org.id,
    'bank_name', v_org.bank_name,
    'account_holder', v_org.bank_account_holder,
    'masked_account', '••••' || right(v_acc, 4),
    'bank_country', v_org.bank_country,
    'bank_currency', v_org.bank_currency,
    'bank_swift_code', v_org.bank_swift_code,
    'eft_verification_status', v_org.eft_verification_status,
    'eft_auto_settle', v_org.eft_auto_settle,
    'confirmed', v_org.bank_details_confirmed,
    'confirmed_at', v_org.bank_details_confirmed_at
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. UPDATED T+4 BUSINESS-DAY WALLET SUMMARY VIEW & RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.v_organizer_wallet_summary
WITH (security_invoker = true) AS
WITH event_ledger AS (
  SELECT
    le.organizer_id,
    le.event_id,
    le.currency,
    SUM(CASE WHEN le.type = 'organizer_payable'::public.ledger_entry_type THEN le.credit_minor ELSE 0 END)::BIGINT AS credited_minor,
    SUM(CASE WHEN le.type = 'refund_reversal'::public.ledger_entry_type THEN le.debit_minor ELSE 0 END)::BIGINT AS reversed_minor
  FROM public.ledger_entries le
  WHERE le.organizer_id IS NOT NULL
  GROUP BY le.organizer_id, le.event_id, le.currency
),
event_holdings AS (
  SELECT
    el.organizer_id,
    GREATEST(0::BIGINT, el.credited_minor - el.reversed_minor) AS net_wallet_minor,
    public.is_event_completed(e.status, e.end_date) AS is_completed,
    public.is_event_cleared_for_eft(e.status, e.end_date) AS is_cleared_for_eft
  FROM event_ledger el
  LEFT JOIN public.events e ON e.id = el.event_id
),
org_totals AS (
  SELECT
    eh.organizer_id,
    SUM(eh.net_wallet_minor)::BIGINT AS net_proceeds_minor,
    SUM(CASE WHEN NOT eh.is_cleared_for_eft THEN eh.net_wallet_minor ELSE 0 END)::BIGINT AS escrow_locked_minor,
    SUM(CASE WHEN eh.is_cleared_for_eft THEN eh.net_wallet_minor ELSE 0 END)::BIGINT AS unlocked_gross_minor,
    SUM(CASE WHEN eh.is_completed AND NOT eh.is_cleared_for_eft THEN eh.net_wallet_minor ELSE 0 END)::BIGINT AS clearing_t4_minor
  FROM event_holdings eh
  GROUP BY eh.organizer_id
),
payout_totals AS (
  SELECT
    pr.organizer_id,
    SUM(CASE WHEN pr.status IN ('pending', 'approved', 'processing', 'completed') THEN pr.amount_minor ELSE 0 END)::BIGINT AS payouts_completed_minor
  FROM public.payout_requests pr
  GROUP BY pr.organizer_id
)
SELECT
  op.id AS organizer_id,
  op.name AS organizer_name,
  op.bank_details_confirmed,
  op.bank_details_confirmed_at,
  COALESCE(ot.net_proceeds_minor, 0)::BIGINT AS net_proceeds_minor,
  COALESCE(ot.escrow_locked_minor, 0)::BIGINT AS escrow_locked_minor,
  COALESCE(ot.unlocked_gross_minor, 0)::BIGINT AS unlocked_gross_minor,
  COALESCE(pt.payouts_completed_minor, 0)::BIGINT AS payouts_completed_minor,
  GREATEST(0::BIGINT, COALESCE(ot.net_proceeds_minor, 0) - COALESCE(pt.payouts_completed_minor, 0))::BIGINT AS wallet_balance_minor,
  LEAST(
    GREATEST(0::BIGINT, COALESCE(ot.net_proceeds_minor, 0) - COALESCE(pt.payouts_completed_minor, 0)),
    GREATEST(0::BIGINT, COALESCE(ot.unlocked_gross_minor, 0) - COALESCE(pt.payouts_completed_minor, 0))
  )::BIGINT AS available_payout_minor,
  COALESCE(ot.clearing_t4_minor, 0)::BIGINT AS clearing_t4_minor
FROM public.organizer_profiles op
LEFT JOIN org_totals ot ON ot.organizer_id = op.id
LEFT JOIN payout_totals pt ON pt.organizer_id = op.id;

CREATE OR REPLACE FUNCTION public.get_organizer_wallet_summary(p_organizer_id UUID)
RETURNS JSONB
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_org public.organizer_profiles%ROWTYPE;
  v_summary RECORD;
  v_holdings JSONB;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.is_admin()
     AND NOT public.is_organizer_member(p_organizer_id) THEN
    RAISE EXCEPTION 'Unauthorized: cannot inspect another organizer wallet';
  END IF;

  SELECT * INTO v_org
  FROM public.organizer_profiles
  WHERE id = p_organizer_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organizer profile not found';
  END IF;

  SELECT
    COALESCE(SUM(CASE WHEN le.type = 'organizer_payable'::public.ledger_entry_type THEN le.credit_minor ELSE 0 END), 0)::BIGINT AS gross_minor,
    COALESCE(SUM(CASE WHEN le.type = 'platform_commission'::public.ledger_entry_type THEN le.credit_minor ELSE 0 END), 0)::BIGINT AS platform_fee_minor,
    COALESCE(SUM(CASE WHEN le.type = 'refund_reversal'::public.ledger_entry_type THEN le.debit_minor ELSE 0 END), 0)::BIGINT AS refunds_reversed_minor
  INTO v_summary
  FROM public.ledger_entries le
  WHERE le.organizer_id = p_organizer_id;

  WITH per_event AS (
    SELECT
      le.event_id,
      e.title AS event_title,
      e.end_date,
      public.event_eft_unlock_at(e.status, e.end_date) AS unlock_at,
      COALESCE(e.currency, MAX(le.currency), 'ZAR') AS currency,
      COALESCE(e.status::text, 'published') AS status,
      public.is_event_completed(e.status, e.end_date) AS is_completed,
      public.is_event_cleared_for_eft(e.status, e.end_date) AS is_cleared_for_eft,
      GREATEST(
        0::BIGINT,
        SUM(CASE WHEN le.type = 'organizer_payable'::public.ledger_entry_type THEN le.credit_minor ELSE 0 END)
        - SUM(CASE WHEN le.type = 'refund_reversal'::public.ledger_entry_type THEN le.debit_minor ELSE 0 END)
      )::BIGINT AS net_wallet_minor
    FROM public.ledger_entries le
    LEFT JOIN public.events e ON e.id = le.event_id
    WHERE le.organizer_id = p_organizer_id
    GROUP BY le.event_id, e.title, e.end_date, e.currency, e.status
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'eventId', pe.event_id,
        'eventTitle', COALESCE(pe.event_title, 'Event Settlement'),
        'endDate', pe.end_date,
        'unlockAt', pe.unlock_at,
        'currency', pe.currency,
        'status', pe.status,
        'netWalletMinor', pe.net_wallet_minor,
        'isCompleted', pe.is_completed,
        'isClearedForEft', pe.is_cleared_for_eft,
        'unlockLabel',
          CASE
            WHEN pe.status = 'cancelled' THEN 'Cancelled — Held for Refunds'
            WHEN pe.is_cleared_for_eft THEN 'Cleared T+4 Business Days · Ready for EFT'
            WHEN pe.is_completed THEN 'Event Ended · Clears T+4 Business Days (' || COALESCE(to_char(pe.unlock_at, 'DD Mon YYYY'), 'TBD') || ')'
            ELSE 'Locked until ' || COALESCE(to_char(pe.unlock_at, 'DD Mon YYYY'), 'TBD') || ' (T+4 Business Days)'
          END
      )
      ORDER BY pe.end_date ASC NULLS LAST
    ),
    '[]'::jsonb
  )
  INTO v_holdings
  FROM per_event pe
  WHERE pe.net_wallet_minor > 0;

  RETURN (
    SELECT jsonb_build_object(
      'organizerId', w.organizer_id,
      'grossMinor', v_summary.gross_minor,
      'platformFeeMinor', v_summary.platform_fee_minor,
      'refundsReversedMinor', v_summary.refunds_reversed_minor,
      'payoutsCompletedMinor', w.payouts_completed_minor,
      'walletBalanceMinor', w.wallet_balance_minor,
      'escrowLockedMinor', w.escrow_locked_minor,
      'clearingT4Minor', w.clearing_t4_minor,
      'availablePayoutMinor', w.available_payout_minor,
      'settlementBusinessDays', 4,
      'bankDetailsConfirmed', public.has_confirmed_bank_details(p_organizer_id),
      'bankDetailsConfirmedAt', v_org.bank_details_confirmed_at,
      'bankCountry', v_org.bank_country,
      'bankCurrency', v_org.bank_currency,
      'bankSwiftCode', v_org.bank_swift_code,
      'eftVerificationStatus', v_org.eft_verification_status,
      'eftAutoSettle', v_org.eft_auto_settle,
      'maskedBankAccount',
        CASE
          WHEN length(trim(COALESCE(v_org.bank_account_number, ''))) >= 4
          THEN trim(v_org.bank_name) || ' ••••' || right(trim(v_org.bank_account_number), 4)
          ELSE NULL
        END,
      'eventHoldings', v_holdings
    )
    FROM public.v_organizer_wallet_summary w
    WHERE w.organizer_id = p_organizer_id
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. T+4 BUSINESS-DAY EFT GATE ON PAYOUT INSERT & WITHDRAWAL RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_payout_post_event_and_bank_gate()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_available BIGINT;
BEGIN
  IF NOT public.has_confirmed_bank_details(NEW.organizer_id) THEN
    RAISE EXCEPTION 'Add and confirm your settlement bank account details before initiating an EFT payout';
  END IF;

  SELECT COALESCE(w.available_payout_minor, 0)
  INTO v_available
  FROM public.v_organizer_wallet_summary w
  WHERE w.organizer_id = NEW.organizer_id;

  IF v_available <= 0 THEN
    RAISE EXCEPTION 'EFT payouts unlock 4 business days after your event ends. All ticket proceeds remain safely held in your Nexora Wallet';
  END IF;

  IF NEW.amount_minor > v_available THEN
    RAISE EXCEPTION 'Requested EFT withdrawal exceeds your T+4 business-day cleared Nexora Wallet balance';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.request_organizer_payout(
  p_organizer_id UUID,
  p_amount_minor BIGINT,
  p_currency TEXT DEFAULT 'ZAR'
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql AS $$
DECLARE
  v_org public.organizer_profiles%ROWTYPE;
  v_available BIGINT;
  v_payout public.payout_requests%ROWTYPE;
  v_tx_ref TEXT;
  v_masked_dest TEXT;
  v_rail TEXT;
  v_actor_email TEXT;
  v_actor_role public.user_role;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT public.is_admin()
     AND NOT EXISTS (
       SELECT 1 FROM public.organizer_profiles o
       WHERE o.id = p_organizer_id AND o.owner_id = auth.uid()
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.team_members tm
       WHERE tm.organization_id = p_organizer_id
         AND tm.user_id = auth.uid()
         AND tm.status = 'active'
         AND tm.role IN ('Organization Owner', 'Administrator', 'Finance Manager')
     ) THEN
    RAISE EXCEPTION 'Unauthorized: only the organization owner, admin, or finance manager can withdraw wallet funds';
  END IF;

  IF p_amount_minor IS NULL OR p_amount_minor <= 0 THEN
    RAISE EXCEPTION 'EFT withdrawal amount must be greater than zero';
  END IF;

  SELECT * INTO v_org
  FROM public.organizer_profiles
  WHERE id = p_organizer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organizer profile not found';
  END IF;

  IF NOT public.has_confirmed_bank_details(p_organizer_id) THEN
    RAISE EXCEPTION 'Add and confirm your settlement bank account details before initiating an EFT withdrawal';
  END IF;

  SELECT COALESCE(w.available_payout_minor, 0)
  INTO v_available
  FROM public.v_organizer_wallet_summary w
  WHERE w.organizer_id = p_organizer_id;

  IF v_available <= 0 THEN
    RAISE EXCEPTION 'EFT payouts unlock 4 business days after your event ends. All ticket proceeds remain safely held in your Nexora Wallet';
  END IF;

  IF p_amount_minor > v_available THEN
    RAISE EXCEPTION 'Requested EFT withdrawal exceeds your T+4 business-day cleared Nexora Wallet balance';
  END IF;

  v_tx_ref := 'EFT-' || upper(substring(encode(gen_random_bytes(5), 'hex'), 1, 10));
  v_masked_dest := trim(v_org.bank_name) || ' ••••' || right(trim(v_org.bank_account_number), 4);
  v_rail := CASE
    WHEN lower(trim(COALESCE(v_org.bank_name, ''))) LIKE '%mpesa%'
      OR lower(trim(COALESCE(v_org.bank_name, ''))) LIKE '%m-pesa%'
    THEN 'mpesa_b2c'
    ELSE 'eft'
  END;

  INSERT INTO public.payout_requests (
    organizer_id,
    amount_minor,
    currency,
    status,
    destination_bank_name,
    destination_account_number,
    destination_account_holder,
    destination_branch_code,
    destination_account_type,
    wallet_source,
    payout_rail,
    settlement_unlock_at,
    transaction_reference,
    notes,
    requested_at,
    processed_at
  ) VALUES (
    p_organizer_id,
    p_amount_minor,
    COALESCE(NULLIF(trim(COALESCE(p_currency, '')), ''), 'ZAR'),
    'approved'::public.payout_status,
    trim(v_org.bank_name),
    trim(v_org.bank_account_number),
    trim(v_org.bank_account_holder),
    v_org.bank_branch_code,
    v_org.bank_account_type,
    'nexora_wallet',
    v_rail,
    v_now,
    v_tx_ref,
    'T+4 business-day cleared EFT settlement to ' || v_masked_dest,
    v_now,
    v_now
  )
  RETURNING * INTO v_payout;

  INSERT INTO public.ledger_entries (
    organizer_id, type, account_code, account_name,
    debit_minor, credit_minor, currency, description, reference
  ) VALUES
  (
    p_organizer_id,
    'payout_transfer'::public.ledger_entry_type, '2020', 'Organizer Nexora Wallet Payable',
    p_amount_minor, 0, v_payout.currency,
    'T+4 EFT withdrawal to ' || v_masked_dest,
    v_tx_ref
  ),
  (
    p_organizer_id,
    'payout_transfer'::public.ledger_entry_type, '1020', 'Settlement Bank Clearing',
    0, p_amount_minor, v_payout.currency,
    'Bank EFT disbursement to ' || v_masked_dest,
    v_tx_ref
  );

  SELECT email, role INTO v_actor_email, v_actor_role
  FROM public.profiles
  WHERE id = auth.uid();

  INSERT INTO public.audit_logs (
    actor_id, actor_email, actor_role, action, entity_type, entity_id, new_state
  ) VALUES (
    auth.uid(),
    COALESCE(v_actor_email, v_org.email),
    COALESCE(v_actor_role, 'organizer'::public.user_role),
    'NEXORA_EFT_PAYOUT_REQUESTED',
    'payout_request',
    v_payout.id::text,
    jsonb_build_object(
      'organizer_id', p_organizer_id,
      'amount_minor', p_amount_minor,
      'currency', v_payout.currency,
      'payout_rail', v_rail,
      'destination', v_masked_dest,
      'transaction_reference', v_tx_ref
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'id', v_payout.id,
    'payout', jsonb_build_object(
      'id', v_payout.id,
      'organizerId', v_payout.organizer_id,
      'amountMinor', v_payout.amount_minor,
      'currency', v_payout.currency,
      'status', v_payout.status,
      'payoutRail', v_payout.payout_rail,
      'destinationAccount', v_masked_dest,
      'transactionReference', v_payout.transaction_reference,
      'requestedAt', v_payout.requested_at,
      'processedAt', v_payout.processed_at
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. LEAST-PRIVILEGE RPC GRANTS & SUPABASE REALTIME PUBLICATION
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.add_business_days(TIMESTAMPTZ, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.add_business_days(TIMESTAMPTZ, INTEGER) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.event_eft_unlock_at(public.event_status, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.event_eft_unlock_at(public.event_status, TIMESTAMPTZ) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_event_cleared_for_eft(public.event_status, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_event_cleared_for_eft(public.event_status, TIMESTAMPTZ) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.upsert_organizer_bank_details(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_organizer_bank_details(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, BOOLEAN) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_organizer_wallet_summary(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_organizer_wallet_summary(UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.request_organizer_payout(UUID, BIGINT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_organizer_payout(UUID, BIGINT, TEXT) TO authenticated, service_role;

GRANT SELECT ON public.v_organizer_wallet_summary TO authenticated, service_role;

-- Enable live Postgres Realtime broadcasts for wallet & EFT state changes
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.payout_requests; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.ledger_entries; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.organizer_profiles; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.events; EXCEPTION WHEN duplicate_object THEN NULL; END;
  END IF;
END $$;
