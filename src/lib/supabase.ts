import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type {
  Event,
  EventCategory,
  EventFormat,
  LedgerEntry,
  Order,
  OrganizerProfile,
  PayoutRequest,
  Ticket,
  TicketTier,
} from '../types';
import { isSafeHttpsUrl, normalizePlatformRole, PlatformRole, safeJsonParse, sanitizeSelfSignupRole } from './security';

// Retrieve credentials with priority:
// 1. Runtime rotated keys from sessionStorage/localStorage (if Super Admin rotated them in-session)
// 2. Injected Vite env vars (from Supabase_project_url / Supabase_anon_key / VITE_SUPABASE_*)
// 3. Defaults matching active project

const STORAGE_KEY_CONFIG = 'nexora_supabase_rotated_config';

interface SupabaseConfig {
  url: string;
  anonKey: string;
  projectId: string;
  rotatedAt: string;
  fingerprint: string;
}

function getInitialConfig(): SupabaseConfig {
  const saved = typeof window !== 'undefined' ? sessionStorage.getItem(STORAGE_KEY_CONFIG) : null;
  if (saved) {
    const parsed = safeJsonParse<Partial<SupabaseConfig>>(saved, {});
    if (parsed.url && parsed.anonKey && isSafeHttpsUrl(parsed.url)) {
      return {
        url: parsed.url,
        anonKey: parsed.anonKey,
        projectId: parsed.projectId || 'kunabampibfcmnbyjads',
        rotatedAt: parsed.rotatedAt || new Date().toISOString(),
        fingerprint: parsed.fingerprint || 'rotated',
      };
    }
  }

  const url = import.meta.env.VITE_SUPABASE_URL || 'https://kunabampibfcmnbyjads.supabase.co';
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || '';
  const projectId = import.meta.env.VITE_SUPABASE_PROJECT_ID || 'kunabampibfcmnbyjads';
  
  // Safe fingerprint for auditing
  const fingerprint = anonKey.length > 12 
    ? `${anonKey.slice(0, 6)}...${anonKey.slice(-4)}`
    : 'not-configured';

  return {
    url,
    anonKey,
    projectId,
    rotatedAt: new Date().toISOString(),
    fingerprint,
  };
}

let activeConfig: SupabaseConfig = getInitialConfig();

// Create the active Supabase client instance
export let supabase: SupabaseClient = createClient(
  activeConfig.url,
  activeConfig.anonKey || 'placeholder-anon-key',
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  }
);

/**
 * Returns current configuration metadata without exposing secret keys
 */
export function getSupabaseConfig(): SupabaseConfig {
  return { ...activeConfig };
}

/**
 * Verifies if valid Supabase credentials have been injected or rotated
 */
export function isSupabaseConfigured(): boolean {
  return Boolean(
    activeConfig.url && 
    activeConfig.anonKey && 
    !activeConfig.anonKey.includes('placeholder')
  );
}

/**
 * Rotates the active Supabase keys at runtime across all sessions.
 * Recreates the Supabase client seamlessly.
 */
export function rotateSupabaseKeys(newUrl?: string, newKey?: string, newProjectId?: string): { success: boolean; config: SupabaseConfig } {
  const candidateUrl = (newUrl || activeConfig.url).trim();
  if (!isSafeHttpsUrl(candidateUrl)) {
    throw new Error('Rejected unsafe Supabase URL. Must be a public HTTPS endpoint.');
  }
  const url = candidateUrl;
  const anonKey = (newKey || activeConfig.anonKey).trim();
  const projectId = (newProjectId || activeConfig.projectId || 'kunabampibfcmnbyjads').trim();
  const rotatedAt = new Date().toISOString();
  
  const fingerprint = anonKey.length > 12 
    ? `${anonKey.slice(0, 6)}...${anonKey.slice(-4)}`
    : 'rotated-empty';

  activeConfig = {
    url,
    anonKey,
    projectId,
    rotatedAt,
    fingerprint,
  };

  if (typeof window !== 'undefined') {
    sessionStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(activeConfig));
  }

  // Re-instantiate client with rotated credentials
  supabase = createClient(activeConfig.url, activeConfig.anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });

  return {
    success: true,
    config: { ...activeConfig },
  };
}

/**
 * Performs a comprehensive real-time health check on the Supabase instance:
 * 1. Checks GoTrue Authentication Gateway
 * 2. Checks Database REST Table Ingress
 */
export async function checkSupabaseHealth(): Promise<{
  connected: boolean;
  authAlive: boolean;
  databaseAlive: boolean;
  schemaDeployed: boolean;
  latencyMs: number;
  project: string;
  url: string;
  version?: string;
  error?: string;
}> {
  const startTime = Date.now();
  const result = {
    connected: false,
    authAlive: false,
    databaseAlive: false,
    schemaDeployed: false,
    latencyMs: 0,
    project: activeConfig.projectId,
    url: activeConfig.url,
    version: 'GoTrue v2.197.0',
    error: undefined as string | undefined,
  };

  try {
    // 1. Test Auth Gateway via public /auth/v1/health or getSession
    const authPromise = fetch(`${activeConfig.url}/auth/v1/health`, {
      headers: {
        apikey: activeConfig.anonKey,
      },
      signal: AbortSignal.timeout(5000),
    })
      .then(async (res) => {
        if (res.ok) {
          result.authAlive = true;
          try {
            const data = await res.json();
            if (data.version) result.version = `${data.name || 'GoTrue'} ${data.version}`;
          } catch {
            // non-json response
          }
        }
      })
      .catch((err) => {
        console.warn('Supabase Auth health check failed:', err);
      });

    // 2. Test Database REST endpoint
    const dbPromise = fetch(`${activeConfig.url}/rest/v1/events?select=count`, {
      headers: {
        apikey: activeConfig.anonKey,
        Authorization: `Bearer ${activeConfig.anonKey}`,
      },
      signal: AbortSignal.timeout(5000),
    })
      .then(async (res) => {
        if (res.ok) {
          result.databaseAlive = true;
          result.schemaDeployed = true;
        } else if (res.status === 404 || res.status === 400) {
          const body = await res.json().catch(() => ({}));
          // If message is "Could not find the table ... in the schema cache",
          // REST connection is authenticated and active, but schema needs to be run!
          if (body.code === 'PGRST205' || body.message?.includes('schema cache')) {
            result.databaseAlive = true;
            result.schemaDeployed = false;
          }
        }
      })
      .catch((err) => {
        console.warn('Supabase DB health check failed:', err);
      });

    await Promise.allSettled([authPromise, dbPromise]);
    result.latencyMs = Date.now() - startTime;
    result.connected = result.authAlive || result.databaseAlive;
    return result;
  } catch (err: any) {
    result.latencyMs = Date.now() - startTime;
    result.error = err.message || 'Network timeout contacting Supabase endpoint';
    return result;
  }
}

// -------------------------------------------------------------
// Authentication Wrappers
// -------------------------------------------------------------
export async function supabaseSignUp(email: string, password: string, fullName: string, role: string = 'attendee') {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase is not configured with active credentials.');
  }

  const safeRole = sanitizeSelfSignupRole(role);
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        full_name: fullName,
        role: safeRole,
      },
    },
  });

  if (error) throw error;
  return data;
}

export async function supabaseSignIn(email: string, password: string) {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase is not configured with active credentials.');
  }

  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error) throw error;
  return data;
}

export async function supabaseSignOut() {
  if (!isSupabaseConfigured()) return;
  const { error } = await supabase.auth.signOut();
  if (error) console.error('Supabase SignOut error:', error);
}

export async function supabaseGetSession() {
  if (!isSupabaseConfigured()) return null;
  const { data, error } = await supabase.auth.getSession();
  if (error) return null;
  return data.session;
}

export async function supabaseGetAccessToken(): Promise<string | null> {
  const session = await supabaseGetSession();
  return session?.access_token ?? null;
}

// -------------------------------------------------------------
// Database Synchronization Functions
// -------------------------------------------------------------

/**
 * Fetches country launch gates from public.country_launch_gates in Supabase
 */
export async function fetchLaunchGatesFromSupabase() {
  if (!isSupabaseConfigured()) return null;
  try {
    const { data, error } = await supabase
      .from('country_launch_gates')
      .select('*')
      .order('wave', { ascending: true });

    if (error) {
      console.warn('Supabase fetchLaunchGates error:', error);
      return null;
    }
    return data;
  } catch (err) {
    console.warn('Network error fetching launch gates:', err);
    return null;
  }
}

/**
 * Fetches user profiles from public.profiles in Supabase
 */
export async function fetchProfilesFromSupabase() {
  if (!isSupabaseConfigured()) return null;
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) {
      console.warn('Supabase fetchProfiles error:', error);
      return null;
    }
    return data;
  } catch (err) {
    console.warn('Network error fetching profiles:', err);
    return null;
  }
}

/**
 * Updates a specific launch gate attribute in Supabase
 */
export async function updateLaunchGateInSupabase(countryCode: string, updates: Record<string, any>) {
  if (!isSupabaseConfigured()) return null;
  try {
    const { data, error } = await supabase
      .from('country_launch_gates')
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq('country_code', countryCode)
      .select();

    if (error) {
      console.warn('Supabase updateLaunchGate error:', error);
      return null;
    }
    return data;
  } catch (err) {
    console.warn('Network error updating launch gate:', err);
    return null;
  }
}

const VALID_EVENT_CATEGORIES = new Set<EventCategory>([
  'Concerts & Music',
  'Tech & Innovation',
  'Food & Wine',
  'Arts & Culture',
  'Business & Summits',
  'Sports & Wellness',
  'Nightlife & Parties',
  'Faith & Community',
]);

function normalizeEventCategory(category?: string): EventCategory {
  if (category && VALID_EVENT_CATEGORIES.has(category as EventCategory)) {
    return category as EventCategory;
  }
  return 'Tech & Innovation';
}

function normalizeEventFormat(format?: string): EventFormat {
  if (format === 'online' || format === 'hybrid' || format === 'in_person') {
    return format;
  }
  return 'in_person';
}

function sanitizeEventMediaUrl(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/') || trimmed.startsWith('data:image/')) {
    return trimmed;
  }
  if (isSafeHttpsUrl(trimmed)) {
    return trimmed;
  }
  return '';
}

export function mapSupabaseOrganizerRow(row: any): OrganizerProfile {
  return {
    id: String(row.id),
    name: String(row.name || 'Nexora Organizer'),
    legalEntityName: String(row.legal_entity_name || row.name || ''),
    email: String(row.email || ''),
    phone: String(row.phone || ''),
    country: String(row.country || 'ZA'),
    city: String(row.city || ''),
    address: row.address ? String(row.address) : undefined,
    bio: row.bio ? String(row.bio) : undefined,
    website: row.website ? String(row.website) : undefined,
    logoUrl: row.logo_url ? sanitizeEventMediaUrl(String(row.logo_url)) || undefined : undefined,
    bannerUrl: row.banner_url ? sanitizeEventMediaUrl(String(row.banner_url)) || undefined : undefined,
    taxNumber: row.tax_number ? String(row.tax_number) : undefined,
    socialLinks: row.social_links && typeof row.social_links === 'object' ? row.social_links : undefined,
    verified: Boolean(row.verified),
    verificationStatus: (row.verification_status || 'unverified') as OrganizerProfile['verificationStatus'],
    verificationDocName: row.verification_doc_name ? String(row.verification_doc_name) : undefined,
    subscriptionPlan: (row.subscription_plan || 'growth') as OrganizerProfile['subscriptionPlan'],
    commissionRate: Number(row.commission_rate ?? 0.05),
    bankDetails: {
      bankName: String(row.bank_name || ''),
      accountNumber: String(row.bank_account_number || ''),
      accountHolder: String(row.bank_account_holder || ''),
      branchCode: row.bank_branch_code ? String(row.bank_branch_code) : undefined,
      swiftCode: row.bank_swift_code ? String(row.bank_swift_code) : undefined,
      country: row.bank_country ? String(row.bank_country) : row.country ? String(row.country) : 'ZA',
      currency: row.bank_currency ? String(row.bank_currency) : undefined,
      accountType: row.bank_account_type ? String(row.bank_account_type) : 'Business Cheque',
      confirmed: Boolean(row.bank_details_confirmed),
      confirmedAt: row.bank_details_confirmed_at ? String(row.bank_details_confirmed_at) : undefined,
      eftVerificationStatus: (row.eft_verification_status ||
        (row.bank_details_confirmed ? 'verified' : 'unverified')) as OrganizerProfile['bankDetails']['eftVerificationStatus'],
      eftAutoSettle: row.eft_auto_settle !== undefined ? Boolean(row.eft_auto_settle) : true,
    },
  };
}

function mapSupabaseTierRow(t: any): TicketTier {
  const capacity = Number(t.capacity || 0);
  const sold = Number(t.sold_count || 0);
  const reserved = Number(t.reserved_count || 0);
  return {
    id: String(t.id),
    eventId: String(t.event_id),
    name: String(t.name || 'General Admission'),
    description: String(t.description || ''),
    priceMinor: Number(t.price_minor || 0),
    currency: String(t.currency || 'ZAR'),
    capacity,
    remaining: Math.max(0, capacity - sold - reserved),
    minPerOrder: Number(t.min_per_order || 1),
    maxPerOrder: Number(t.max_per_order || 10),
    salesStart: String(t.sales_start || new Date().toISOString()),
    salesEnd: String(t.sales_end || new Date().toISOString()),
    status: (t.status || 'active') as TicketTier['status'],
  };
}

export function mapSupabaseEventRow(row: any, orgLookup?: Map<string, OrganizerProfile>): Event {
  const rawTiers = Array.isArray(row.ticket_tiers) ? row.ticket_tiers : [];
  const tickets: TicketTier[] = rawTiers
    .map(mapSupabaseTierRow)
    .sort((a: TicketTier, b: TicketTier) => a.priceMinor - b.priceMinor);

  const computedMinPrice =
    tickets.length > 0
      ? Math.min(...tickets.map((t) => t.priceMinor))
      : Number(row.min_price_minor || 0);

  const orgId = String(row.organizer_id);
  const matchedOrg = orgLookup?.get(orgId);
  const safeMeta = row.payout_settings && typeof row.payout_settings === 'object' ? row.payout_settings : null;

  return {
    id: String(row.id),
    slug: String(row.slug || row.id),
    title: String(row.title || 'Untitled Event'),
    category: normalizeEventCategory(row.category),
    format: normalizeEventFormat(row.format),
    description: String(row.description || ''),
    shortSummary: String(row.short_summary || ''),
    coverImage: sanitizeEventMediaUrl(row.cover_image) || '',
    bannerImage: row.banner_image ? sanitizeEventMediaUrl(row.banner_image) || undefined : undefined,
    gallery: Array.isArray(row.gallery)
      ? row.gallery.map((g: unknown) => sanitizeEventMediaUrl(typeof g === 'string' ? g : '')).filter(Boolean)
      : undefined,
    startDate: String(row.start_date || new Date().toISOString()),
    endDate: String(row.end_date || new Date().toISOString()),
    timezone: String(row.timezone || 'Africa/Johannesburg'),
    venue: {
      name: String(row.venue_name || 'TBA'),
      address: String(row.venue_address || ''),
      city: String(row.venue_city || ''),
      country: String(row.venue_country || 'South Africa'),
      postalCode: row.venue_postal_code ? String(row.venue_postal_code) : undefined,
      coordinates:
        row.latitude != null && row.longitude != null
          ? { lat: Number(row.latitude), lng: Number(row.longitude) }
          : undefined,
    },
    virtualUrl: row.virtual_url ? sanitizeEventMediaUrl(row.virtual_url) || undefined : undefined,
    organizer: {
      id: orgId,
      name: matchedOrg?.name || (typeof safeMeta?.organizerName === 'string' ? safeMeta.organizerName : '') || 'Nexora Verified Organizer',
      verified: matchedOrg ? matchedOrg.verified : true,
      rating: 4.9,
      avatar: matchedOrg?.logoUrl,
      bio: matchedOrg?.bio,
    },
    tickets,
    status: (row.status || 'published') as Event['status'],
    featured: Boolean(row.featured),
    ageRestriction: row.age_restriction ? String(row.age_restriction) : undefined,
    refundPolicy: String(row.refund_policy || 'Refunds permitted up to 7 days prior to event commencement.'),
    tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
    agenda: Array.isArray(row.agenda) ? row.agenda : undefined,
    performers: Array.isArray(row.performers) ? row.performers : undefined,
    currency: String(row.currency || 'ZAR'),
    minPriceMinor: computedMinPrice,
    capacityCap: row.capacity_cap != null ? Number(row.capacity_cap) : undefined,
    visibility: (row.visibility || 'public') as Event['visibility'],
    sponsors: Array.isArray(row.sponsors) ? row.sponsors : undefined,
    faqs: Array.isArray(row.faqs) ? row.faqs : undefined,
    customQuestions: Array.isArray(row.custom_questions) ? row.custom_questions : undefined,
    themePreset: row.theme_preset ? String(row.theme_preset) : undefined,
  };
}

/**
 * Fetches organizer profiles accessible to the signed-in session (verified public orgs + own orgs).
 */
export async function fetchOrganizerProfilesFromSupabase(): Promise<OrganizerProfile[] | null> {
  if (!isSupabaseConfigured()) return null;
  try {
    const session = await supabaseGetSession();
    if (!session) return null;

    const { data, error } = await supabase
      .from('organizer_profiles')
      .select('*')
      .order('created_at', { ascending: false });

    if (error || !Array.isArray(data)) {
      return null;
    }
    return data.map(mapSupabaseOrganizerRow);
  } catch {
    return null;
  }
}

/**
 * Fetches events and ticket tiers directly from public.events for all marketplace visitors.
 */
export async function fetchEventsFromSupabase(orgLookup?: Map<string, OrganizerProfile>): Promise<Event[] | null> {
  if (!isSupabaseConfigured()) return null;
  try {
    const { data, error } = await supabase
      .from('events')
      .select('*, ticket_tiers(*)')
      .order('start_date', { ascending: true });

    if (error) {
      console.warn('Supabase fetchEvents error:', error);
      return null;
    }
    return Array.isArray(data) ? data.map((row) => mapSupabaseEventRow(row, orgLookup)) : [];
  } catch (err) {
    console.warn('Network error fetching events:', err);
    return null;
  }
}

/**
 * Inserts a balanced ledger journal entry into public.ledger_entries
 */
export async function insertLedgerEntryInSupabase(entry: {
  order_id?: string;
  event_id?: string;
  organizer_id?: string;
  type:
    | 'customer_clearing'
    | 'organizer_payable'
    | 'platform_commission'
    | 'processing_fee'
    | 'payout_transfer'
    | 'refund_reserve'
    | 'refund_reversal'
    | 'credit_token_mint'
    | 'credit_token_redeem';
  account_code: string;
  account_name: string;
  debit_minor: number;
  credit_minor: number;
  currency: string;
  description: string;
  reference: string;
}) {
  if (!isSupabaseConfigured()) return null;
  try {
    const { data, error } = await supabase
      .from('ledger_entries')
      .insert([entry])
      .select();

    if (error) {
      console.warn('Supabase insertLedgerEntry error:', error);
      return null;
    }
    return data;
  } catch (err) {
    console.warn('Network error inserting ledger entry:', err);
    return null;
  }
}

/**
 * Checks in a ticket using the anti-passback record_ticket_scan RPC (with safe table fallback)
 */
export async function checkInTicketInSupabase(
  ticketCode: string,
  gate: string,
  staffName = 'Gate Officer',
  scannerUserId?: string
) {
  if (!isSupabaseConfigured()) return null;
  try {
    const { data: rpcData, error: rpcError } = await supabase.rpc('record_ticket_scan', {
      p_ticket_code: ticketCode,
      p_staff_name: staffName,
      p_gate: gate,
      p_scanner_user_id: scannerUserId || null,
    });

    if (!rpcError && rpcData) {
      return rpcData;
    }

    const { data: ticket, error: ticketErr } = await supabase
      .from('tickets')
      .select('*')
      .eq('ticket_code', ticketCode)
      .single();

    if (ticketErr || !ticket) {
      return { success: false, result: 'invalid', reason: 'TICKET_NOT_FOUND' };
    }

    if (ticket.status === 'checked_in') {
      return { success: false, result: 'already_checked_in', reason: 'ALREADY_CHECKED_IN', ticket };
    }

    const checkedInAt = new Date().toISOString();
    const { data: updated, error: updateErr } = await supabase
      .from('tickets')
      .update({
        status: 'checked_in',
        checked_in_at: checkedInAt,
        checked_in_by: staffName,
        gate,
      })
      .eq('id', ticket.id)
      .select()
      .single();

    if (updateErr) {
      return { success: false, result: 'invalid', reason: 'UPDATE_FAILED', error: updateErr.message };
    }

    await supabase.from('check_ins').insert([{
      ticket_id: ticket.id,
      ticket_code: ticket.ticket_code,
      event_id: ticket.event_id,
      staff_name: staffName,
      scanner_user_id: scannerUserId || null,
      gate,
      result: 'valid',
      message: 'Access Granted: Verified Attendee Pass.',
    }]);

    return { success: true, result: 'valid', ticket: updated };
  } catch (err: any) {
    return { success: false, result: 'invalid', reason: 'NETWORK_ERROR', error: err.message };
  }
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(value?: string | null): boolean {
  return Boolean(value && UUID_REGEX.test(value.trim()));
}

/**
 * Syncs organizer bank details via Supabase RPC `upsert_organizer_bank_details` when authenticated with a UUID organizer record.
 */
export async function upsertOrganizerBankDetailsInSupabase(params: {
  organizerId: string;
  bankName: string;
  accountHolder: string;
  accountNumber: string;
  confirmAccountNumber: string;
  branchCode?: string;
  accountType?: string;
  confirmed: boolean;
  swiftCode?: string;
  country?: string;
  currency?: string;
  eftAutoSettle?: boolean;
}): Promise<{ synced: boolean; error?: string; data?: any }> {
  if (!isSupabaseConfigured() || !isValidUuid(params.organizerId)) {
    return { synced: false };
  }
  try {
    const session = await supabaseGetSession();
    if (!session) return { synced: false };

    const extendedPayload = {
      p_organizer_id: params.organizerId,
      p_bank_name: params.bankName.trim(),
      p_account_holder: params.accountHolder.trim(),
      p_account_number: params.accountNumber.trim(),
      p_confirm_account_number: params.confirmAccountNumber.trim(),
      p_branch_code: params.branchCode?.trim() || null,
      p_account_type: params.accountType || 'Business Cheque',
      p_confirmed: params.confirmed,
      p_swift_code: params.swiftCode?.trim().toUpperCase() || null,
      p_country: params.country?.trim().toUpperCase() || 'ZA',
      p_currency: params.currency?.trim().toUpperCase() || 'ZAR',
      p_auto_settle: params.eftAutoSettle ?? true,
    };

    let { data, error } = await supabase.rpc('upsert_organizer_bank_details', extendedPayload);

    // Fallback to classic 8-arg RPC signature if incremental EFT T+4 SQL migration hasn't been executed yet
    if (error && /could not find the function|upsert_organizer_bank_details/i.test(error.message || '')) {
      const legacyRetry = await supabase.rpc('upsert_organizer_bank_details', {
        p_organizer_id: params.organizerId,
        p_bank_name: params.bankName.trim(),
        p_account_holder: params.accountHolder.trim(),
        p_account_number: params.accountNumber.trim(),
        p_confirm_account_number: params.confirmAccountNumber.trim(),
        p_branch_code: params.branchCode?.trim() || null,
        p_account_type: params.accountType || 'Business Cheque',
        p_confirmed: params.confirmed,
      });
      data = legacyRetry.data;
      error = legacyRetry.error;
    }

    if (error) {
      return { synced: false, error: error.message };
    }
    return { synced: true, data };
  } catch (err: any) {
    return { synced: false, error: err?.message || 'Unable to sync bank details with database.' };
  }
}

/**
 * Fetches live EFT payout request records for an organizer from Supabase.
 */
export async function fetchOrganizerPayoutsFromSupabase(organizerId: string): Promise<PayoutRequest[]> {
  if (!isSupabaseConfigured() || !isValidUuid(organizerId)) return [];
  try {
    const session = await supabaseGetSession();
    if (!session) return [];

    const { data, error } = await supabase
      .from('payout_requests')
      .select('*')
      .eq('organizer_id', organizerId)
      .order('requested_at', { ascending: false })
      .limit(50);

    if (error || !Array.isArray(data)) return [];
    return data.map((row: any) => {
      const acc = String(row.destination_account_number || '');
      const bank = String(row.destination_bank_name || 'Bank');
      const masked = acc.length >= 4 ? `${bank} ••••${acc.slice(-4)}` : bank;
      const refSuffix = row.transaction_reference ? ` · Ref ${row.transaction_reference}` : '';
      return {
        id: String(row.id),
        organizerId: String(row.organizer_id),
        amountMinor: Number(row.amount_minor || 0),
        currency: String(row.currency || 'ZAR'),
        status: (row.status || 'pending') as PayoutRequest['status'],
        requestedAt: String(row.requested_at || row.created_at || new Date().toISOString()),
        processedAt: row.processed_at ? String(row.processed_at) : undefined,
        destinationAccount: `${masked}${refSuffix}`,
        payoutRail: row.payout_rail ? (row.payout_rail as PayoutRequest['payoutRail']) : 'eft',
        eftProvider: row.eft_provider ? String(row.eft_provider) : undefined,
        transactionReference: row.transaction_reference ? String(row.transaction_reference) : undefined,
        settlementUnlockAt: row.settlement_unlock_at ? String(row.settlement_unlock_at) : undefined,
      };
    });
  } catch {
    return [];
  }
}

/**
 * Fetches live double-entry GAAP ledger entries for an organizer from Supabase.
 */
export async function fetchOrganizerLedgerFromSupabase(organizerId: string): Promise<LedgerEntry[]> {
  if (!isSupabaseConfigured() || !isValidUuid(organizerId)) return [];
  try {
    const session = await supabaseGetSession();
    if (!session) return [];

    const { data, error } = await supabase
      .from('ledger_entries')
      .select('*')
      .eq('organizer_id', organizerId)
      .order('created_at', { ascending: false })
      .limit(200);

    if (error || !Array.isArray(data)) return [];
    return data.map((row: any) => ({
      id: String(row.id),
      orderId: row.order_id ? String(row.order_id) : undefined,
      eventId: row.event_id ? String(row.event_id) : undefined,
      organizerId: String(row.organizer_id),
      type: (row.type || 'organizer_payable') as LedgerEntry['type'],
      debitMinor: Number(row.debit_minor || 0),
      creditMinor: Number(row.credit_minor || 0),
      currency: String(row.currency || 'ZAR'),
      description: String(row.description || ''),
      timestamp: String(row.created_at || new Date().toISOString()),
    }));
  } catch {
    return [];
  }
}

/**
 * Subscribes to real-time Postgres changes across payouts, GAAP ledger, events, and organizer bank settings.
 */
export function subscribeToOrganizerEftRealtime(
  organizerId: string,
  onEvent: (table: 'payout_requests' | 'ledger_entries' | 'events' | 'organizer_profiles') => void
): () => void {
  if (!isSupabaseConfigured() || !isValidUuid(organizerId)) {
    return () => {};
  }

  const channel = supabase
    .channel(`nexora-eft-live-${organizerId}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'payout_requests', filter: `organizer_id=eq.${organizerId}` },
      () => onEvent('payout_requests')
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'ledger_entries', filter: `organizer_id=eq.${organizerId}` },
      () => onEvent('ledger_entries')
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'events', filter: `organizer_id=eq.${organizerId}` },
      () => onEvent('events')
    )
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'organizer_profiles', filter: `id=eq.${organizerId}` },
      () => onEvent('organizer_profiles')
    )
    .subscribe();

  return () => {
    supabase.removeChannel(channel).catch(() => {});
  };
}

/**
 * Subscribes to real-time Postgres changes on public.events and public.ticket_tiers
 * so all marketplace visitors and portals receive newly published events and inventory updates live.
 */
export function subscribeToMarketplaceEventsRealtime(
  onCatalogChange: () => void
): () => void {
  if (!isSupabaseConfigured()) {
    return () => {};
  }

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  const triggerDebounced = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      onCatalogChange();
    }, 200);
  };

  const channel = supabase
    .channel('nexora-marketplace-events-live')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'events' },
      triggerDebounced
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'ticket_tiers' },
      triggerDebounced
    )
    .subscribe();

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    supabase.removeChannel(channel).catch(() => {});
  };
}

/**
 * Subscribes to real-time Postgres changes on public.community_highlights
 * so newly shared attendee photos/comments and automatic 7-day cleanups sync live.
 */
export function subscribeToCommunityPulseRealtime(
  onPulseChange: () => void
): () => void {
  if (!isSupabaseConfigured()) {
    return () => {};
  }

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  const triggerDebounced = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      onPulseChange();
    }, 200);
  };

  const channel = supabase
    .channel('nexora-community-pulse-live')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'community_highlights' },
      triggerDebounced
    )
    .subscribe();

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    supabase.removeChannel(channel).catch(() => {});
  };
}

/**
 * Queries organizer Nexora Wallet & post-event unlock summary from Supabase RPC.
 */
export async function getOrganizerWalletSummaryInSupabase(organizerId: string) {
  if (!isSupabaseConfigured() || !isValidUuid(organizerId)) return null;
  try {
    const session = await supabaseGetSession();
    if (!session) return null;

    const { data, error } = await supabase.rpc('get_organizer_wallet_summary', {
      p_organizer_id: organizerId,
    });
    if (error) return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * Submits a post-event Nexora Wallet payout withdrawal via Supabase RPC `request_organizer_payout`.
 */
export async function requestOrganizerPayoutInSupabase(
  organizerId: string,
  amountMinor: number,
  currency = 'ZAR'
): Promise<{ synced: boolean; error?: string; data?: any }> {
  if (!isSupabaseConfigured() || !isValidUuid(organizerId)) {
    return { synced: false };
  }
  try {
    const session = await supabaseGetSession();
    if (!session) return { synced: false };

    const { data, error } = await supabase.rpc('request_organizer_payout', {
      p_organizer_id: organizerId,
      p_amount_minor: amountMinor,
      p_currency: currency,
    });

    if (error) {
      return { synced: false, error: error.message };
    }
    return { synced: true, data };
  } catch (err: any) {
    return { synced: false, error: err?.message || 'Unable to process Supabase payout withdrawal.' };
  }
}

/**
 * Checks whether an event organizer has confirmed settlement bank details in Supabase.
 */
export async function canOrganizerReceivePaymentInSupabase(eventId: string, totalMinor?: number) {
  if (!isSupabaseConfigured() || !isValidUuid(eventId)) return null;
  try {
    const { data, error } = await supabase.rpc('can_organizer_receive_payment', {
      p_event_id: eventId,
      p_total_minor: typeof totalMinor === 'number' ? totalMinor : null,
    });
    if (error) return null;
    return data as { allowed: boolean; reason?: string };
  } catch {
    return null;
  }
}

/**
 * Requests a server-signed HMAC-SHA256 NXR credit token signature from /api/tokens/credits/sign
 */
export async function signCreditTokenPayload(params: {
  email: string;
  txType: string;
  tokensAmount: number;
  currency?: string;
  reference?: string;
}): Promise<{ tokenSignature: string; fingerprint: string; issuedAt: string } | null> {
  try {
    const res = await fetch('/api/tokens/credits/sign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function mintCreditTokensInSupabase(params: {
  email: string;
  tokensAmount: number;
  txType?: string;
  currency?: string;
  displayName?: string;
  orderId?: string;
  eventId?: string;
  organizerId?: string;
  voucherCode?: string;
  tokenSignature?: string;
  description?: string;
}) {
  if (!isSupabaseConfigured()) return null;
  try {
    const session = await supabaseGetSession();
    if (!session) return null;
    const { data, error } = await supabase.rpc('mint_credit_tokens', {
      p_email: params.email,
      p_tokens_amount: params.tokensAmount,
      p_tx_type: params.txType || 'mint_cashback',
      p_currency: params.currency || 'ZAR',
      p_display_name: params.displayName || 'Attendee',
      p_order_id: isValidUuid(params.orderId) ? params.orderId : null,
      p_event_id: isValidUuid(params.eventId) ? params.eventId : null,
      p_organizer_id: isValidUuid(params.organizerId) ? params.organizerId : null,
      p_voucher_code: params.voucherCode || null,
      p_token_signature: params.tokenSignature || null,
      p_description: params.description || 'NXR Cashless & Loyalty Credit issuance',
    });
    if (error) return { synced: false, error: error.message };
    return { synced: true, data };
  } catch {
    return null;
  }
}

export async function redeemCreditTokensInSupabase(params: {
  email: string;
  tokensAmount: number;
  txType?: 'redeem_checkout' | 'convert_wristband';
  currency?: string;
  orderId?: string;
  eventId?: string;
  organizerId?: string;
  wristbandUid?: string;
  description?: string;
}) {
  if (!isSupabaseConfigured()) return null;
  try {
    const session = await supabaseGetSession();
    if (!session) return null;
    const { data, error } = await supabase.rpc('redeem_credit_tokens', {
      p_email: params.email,
      p_tokens_amount: params.tokensAmount,
      p_tx_type: params.txType || 'redeem_checkout',
      p_currency: params.currency || 'ZAR',
      p_order_id: isValidUuid(params.orderId) ? params.orderId : null,
      p_event_id: isValidUuid(params.eventId) ? params.eventId : null,
      p_organizer_id: isValidUuid(params.organizerId) ? params.organizerId : null,
      p_wristband_uid: params.wristbandUid || null,
      p_description: params.description || 'Redeemed NXR Cashless & Loyalty Credits',
    });
    if (error) return { synced: false, error: error.message };
    return { synced: true, data };
  } catch {
    return null;
  }
}

export async function claimCreditVoucherInSupabase(params: {
  code: string;
  email: string;
  displayName?: string;
}) {
  if (!isSupabaseConfigured()) return null;
  try {
    const session = await supabaseGetSession();
    if (!session) return null;
    const { data, error } = await supabase.rpc('claim_credit_voucher', {
      p_code: params.code,
      p_email: params.email,
      p_display_name: params.displayName || 'Attendee',
    });
    if (error) return { synced: false, error: error.message };
    return { synced: true, data };
  } catch {
    return null;
  }
}

export async function transferCreditTokensInSupabase(params: {
  fromEmail: string;
  toEmail: string;
  tokensAmount: number;
  toName?: string;
  note?: string;
}) {
  if (!isSupabaseConfigured()) return null;
  try {
    const session = await supabaseGetSession();
    if (!session) return null;
    const { data, error } = await supabase.rpc('transfer_credit_tokens', {
      p_from_email: params.fromEmail,
      p_to_email: params.toEmail,
      p_tokens_amount: params.tokensAmount,
      p_to_name: params.toName || 'Attendee',
      p_note: params.note || 'Peer-to-peer NXR Credit transfer',
    });
    if (error) return { synced: false, error: error.message };
    return { synced: true, data };
  } catch {
    return null;
  }
}

// -------------------------------------------------------------
// Direct Orders & Tickets Persistence (Supabase PostgreSQL)
// -------------------------------------------------------------

async function resolveSupabaseEventContext(
  eventId: string,
  eventSlug?: string,
  eventTitle?: string
): Promise<{ supabaseEventId: string; tierIdByName: Map<string, string> } | null> {
  if (!isSupabaseConfigured()) return null;
  try {
    let resolvedEventId: string | null = isValidUuid(eventId) ? eventId.trim() : null;

    if (!resolvedEventId && (eventSlug || eventId)) {
      const slugCandidate = (eventSlug || eventId).trim();
      const { data: bySlug } = await supabase
        .from('events')
        .select('id')
        .eq('slug', slugCandidate)
        .maybeSingle();
      if (bySlug?.id && isValidUuid(bySlug.id)) {
        resolvedEventId = bySlug.id;
      }
    }

    if (!resolvedEventId && eventTitle) {
      const { data: byTitle } = await supabase
        .from('events')
        .select('id')
        .eq('title', eventTitle.trim())
        .maybeSingle();
      if (byTitle?.id && isValidUuid(byTitle.id)) {
        resolvedEventId = byTitle.id;
      }
    }

    if (!resolvedEventId) return null;

    const { data: tiers } = await supabase
      .from('ticket_tiers')
      .select('id, name')
      .eq('event_id', resolvedEventId);

    const tierIdByName = new Map<string, string>();
    if (Array.isArray(tiers)) {
      for (const t of tiers) {
        if (t?.id && t?.name) {
          tierIdByName.set(String(t.name).trim().toLowerCase(), String(t.id));
        }
      }
    }

    return { supabaseEventId: resolvedEventId, tierIdByName };
  } catch {
    return null;
  }
}

function mapSupabaseOrderRow(row: any): Order {
  const rawItems = Array.isArray(row?.order_items) ? row.order_items : [];
  return {
    id: String(row.id),
    orderReference: String(row.order_reference),
    customerName: String(row.customer_name || ''),
    customerEmail: String(row.customer_email || ''),
    customerPhone: String(row.customer_phone || ''),
    eventId: String(row.event_id),
    eventTitle: String(row.event_title || ''),
    items: rawItems.map((it: any) => ({
      tierId: String(it.tier_id),
      tierName: String(it.tier_name),
      quantity: Number(it.quantity || 1),
      unitPriceMinor: Number(it.unit_price_minor || 0),
      totalPriceMinor: Number(it.total_price_minor || 0),
    })),
    subtotalMinor: Number(row.subtotal_minor || 0),
    feeMinor: Number(row.fee_minor || 0),
    discountMinor: Number(row.discount_minor || 0),
    taxMinor: Number(row.tax_minor || 0),
    totalMinor: Number(row.total_minor || 0),
    currency: String(row.currency || 'ZAR'),
    paymentStatus: (row.payment_status || 'created') as Order['paymentStatus'],
    paymentMethod: String(row.payment_method || ''),
    paymentProvider: (row.payment_provider || 'stripe_card') as Order['paymentProvider'],
    transactionReference: String(row.transaction_reference || ''),
    promoCodeApplied: row.promo_code_applied || undefined,
    creditsRedeemedTokens: Number(row.credits_redeemed_tokens || 0),
    creditsRedeemedMinor: Number(row.credits_redeemed_minor || 0),
    creditsMintedTokens: Number(row.credits_minted_tokens || 0),
    createdAt: String(row.created_at || new Date().toISOString()),
    expiresAt: String(row.expires_at || new Date().toISOString()),
  };
}

function mapSupabaseTicketRow(row: any, fallbackEvent?: { title?: string; date?: string; venue?: string; tierName?: string }): Ticket {
  const evt = row?.events;
  const venueStr = evt
    ? [evt.venue_name, evt.venue_city].filter(Boolean).join(', ')
    : fallbackEvent?.venue || 'Venue Confirmed';

  return {
    id: String(row.id),
    ticketCode: String(row.ticket_code),
    token: String(row.token),
    securityHash: row.security_hash ? String(row.security_hash) : undefined,
    orderId: String(row.order_id),
    eventId: String(row.event_id),
    eventTitle: String(evt?.title || fallbackEvent?.title || 'NEXORA Event'),
    eventDate: String(evt?.start_date || fallbackEvent?.date || new Date().toISOString()),
    eventVenue: venueStr,
    tierId: String(row.tier_id),
    tierName: String(row.tier_name || row.ticket_tiers?.name || fallbackEvent?.tierName || 'General Admission'),
    attendeeName: String(row.attendee_name || ''),
    attendeeEmail: String(row.attendee_email || ''),
    attendeePhone: String(row.attendee_phone || ''),
    priceMinor: Number(row.price_minor || 0),
    currency: String(row.currency || 'ZAR'),
    status: (row.status || 'valid') as Ticket['status'],
    checkedInAt: row.checked_in_at ? String(row.checked_in_at) : undefined,
    checkedInBy: row.checked_in_by ? String(row.checked_in_by) : undefined,
    gate: row.gate ? String(row.gate) : undefined,
    qrPayload: String(row.qr_payload || ''),
    refundReason: row.refund_reason ? String(row.refund_reason) : undefined,
    customAnswers: row.custom_answers && typeof row.custom_answers === 'object' ? row.custom_answers : undefined,
  };
}

/**
 * Creates a server-authoritative order and its line items in Supabase `public.orders` and `public.order_items`,
 * supporting both guest buyers and signed-in accounts.
 */
export async function createOrderInSupabase(
  order: Order,
  eventSlug?: string
): Promise<{ synced: boolean; supabaseOrderId?: string; order?: Order; error?: string }> {
  if (!isSupabaseConfigured()) {
    return { synced: false };
  }

  try {
    const session = await supabaseGetSession();
    const ctx = await resolveSupabaseEventContext(order.eventId, eventSlug, order.eventTitle);
    if (!ctx) {
      return { synced: false, error: 'Event inventory record could not be resolved in Supabase.' };
    }

    const orderUuid = isValidUuid(order.id) ? order.id : crypto.randomUUID();
    const resolvedItems = order.items
      .map((item) => {
        const tierUuid = isValidUuid(item.tierId)
          ? item.tierId
          : ctx.tierIdByName.get(item.tierName.trim().toLowerCase()) || null;
        return tierUuid ? { tierId: tierUuid, quantity: item.quantity } : null;
      })
      .filter((it): it is { tierId: string; quantity: number } => Boolean(it));

    if (resolvedItems.length === 0) {
      return { synced: false, error: 'Selected ticket tiers could not be matched in Supabase.' };
    }

    const res = await fetch('/api/orders/create', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'NexoraWeb',
        ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
      },
      body: JSON.stringify({
        orderId: orderUuid,
        orderReference: order.orderReference,
        eventId: ctx.supabaseEventId,
        customerName: order.customerName,
        customerEmail: order.customerEmail,
        customerPhone: order.customerPhone || '',
        items: resolvedItems,
        promoCode: order.promoCodeApplied || undefined,
      }),
    });

    const data = (await res.json().catch(() => null)) as {
      synced?: boolean;
      supabaseOrderId?: string;
      order?: any;
      items?: any[];
      error?: string;
    } | null;

    if (!res.ok || !data?.synced) {
      return {
        synced: false,
        error: data?.error || 'Unable to register order in Supabase.',
      };
    }

    const mappedOrder = data.order
      ? mapSupabaseOrderRow({ ...data.order, order_items: data.items || data.order.order_items || [] })
      : order;

    return {
      synced: true,
      supabaseOrderId: data.supabaseOrderId || mappedOrder.id,
      order: mappedOrder,
    };
  } catch (err: any) {
    return { synced: false, error: err?.message || 'Unable to write order to Supabase.' };
  }
}

/**
 * Settles payment, verifies Stripe capture for paid orders, decrements tier capacity,
 * issues cryptographic tickets, and records GAAP ledger entries via `/api/orders/finalize`.
 */
export async function finalizeOrderPaymentInSupabase(params: {
  order: Order;
  paymentProvider: Order['paymentProvider'];
  paymentMethod: string;
  gatewayReference?: string;
  eventDate?: string;
  eventVenue?: string;
}): Promise<{
  synced: boolean;
  order?: Order;
  tickets?: Ticket[];
  error?: string;
}> {
  if (!isSupabaseConfigured() || !isValidUuid(params.order.id)) {
    return { synced: false };
  }

  try {
    const res = await fetch('/api/orders/finalize', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'NexoraWeb',
      },
      body: JSON.stringify({
        orderId: params.order.id,
        paymentMethod: params.paymentMethod,
        gatewayReference: params.gatewayReference,
        customAnswers: params.order.customAnswers,
      }),
    });

    const data = (await res.json().catch(() => null)) as {
      synced?: boolean;
      order?: any;
      tickets?: any[];
      error?: string;
    } | null;

    if (!res.ok || !data?.synced) {
      return {
        synced: false,
        error: data?.error || 'Supabase payment finalization declined.',
      };
    }

    const mappedOrder = data.order ? mapSupabaseOrderRow(data.order) : params.order;
    const rawTickets = Array.isArray(data.tickets) ? data.tickets : [];
    const tierNameById = new Map(params.order.items.map((it) => [it.tierId, it.tierName]));
    const mappedTickets: Ticket[] = rawTickets.map((t: any) =>
      mapSupabaseTicketRow(t, {
        title: params.order.eventTitle,
        date: params.eventDate,
        venue: params.eventVenue,
        tierName: tierNameById.get(String(t.tier_id)) || params.order.items[0]?.tierName,
      })
    );

    return {
      synced: true,
      order: mappedOrder,
      tickets: mappedTickets,
    };
  } catch (err: any) {
    return { synced: false, error: err?.message || 'Unable to finalize order payment in Supabase.' };
  }
}

export async function recoverStripeOrderFromServer(params: {
  sessionId: string;
  orderReference: string;
}): Promise<{
  recovered: boolean;
  paid?: boolean;
  sessionId?: string;
  paymentIntentId?: string;
  eventId?: string;
  selectedItems?: Array<{ tierId: string; quantity: number }>;
  order?: Order;
  error?: string;
}> {
  try {
    const res = await fetch('/api/orders/recover-stripe-return', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'NexoraWeb',
      },
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => null)) as {
      recovered?: boolean;
      paid?: boolean;
      sessionId?: string;
      paymentIntentId?: string;
      eventId?: string;
      selectedItems?: Array<{ tierId: string; quantity: number }>;
      order?: any;
      error?: string;
    } | null;

    if (!res.ok || !data?.recovered || !data.order) {
      return { recovered: false, error: data?.error || 'Unable to recover Stripe checkout session.' };
    }

    return {
      recovered: true,
      paid: Boolean(data.paid),
      sessionId: data.sessionId || params.sessionId,
      paymentIntentId: data.paymentIntentId || params.sessionId,
      eventId: data.eventId || String(data.order.event_id || ''),
      selectedItems: Array.isArray(data.selectedItems) ? data.selectedItems : [],
      order: mapSupabaseOrderRow(data.order),
    };
  } catch (err: any) {
    return { recovered: false, error: err?.message || 'Unable to recover Stripe checkout session.' };
  }
}

/**
 * Loads authenticated user's persisted orders and tickets directly from Supabase.
 */
export async function fetchOrdersAndTicketsFromSupabase(_userEmail?: string): Promise<{
  orders: Order[];
  tickets: Ticket[];
} | null> {
  if (!isSupabaseConfigured()) return null;
  try {
    const session = await supabaseGetSession();
    if (!session) return null;

    const ordersQuery = supabase
      .from('orders')
      .select('*, order_items(*)')
      .order('created_at', { ascending: false });

    const ticketsQuery = supabase
      .from('tickets')
      .select('*, events(title, start_date, venue_name, venue_city), ticket_tiers(name)')
      .order('created_at', { ascending: false });

    const [ordersRes, ticketsRes] = await Promise.all([ordersQuery, ticketsQuery]);
    if (ordersRes.error && ticketsRes.error) {
      return null;
    }

    const orders: Order[] = Array.isArray(ordersRes.data)
      ? ordersRes.data.map(mapSupabaseOrderRow)
      : [];

    const tickets: Ticket[] = Array.isArray(ticketsRes.data)
      ? ticketsRes.data.map((row: any) => mapSupabaseTicketRow(row))
      : [];

    return { orders, tickets };
  } catch {
    return null;
  }
}

/**
 * Syncs ticket recipient transfer fields directly in Supabase `public.tickets`.
 */
export async function transferTicketInSupabase(ticket: Ticket): Promise<boolean> {
  if (!isSupabaseConfigured() || !isValidUuid(ticket.id)) return false;
  try {
    const session = await supabaseGetSession();
    if (!session) return false;
    const { error } = await supabase
      .from('tickets')
      .update({
        attendee_name: ticket.attendeeName,
        attendee_email: ticket.attendeeEmail,
        token: ticket.token,
        security_hash: ticket.securityHash,
        qr_payload: ticket.qrPayload,
      })
      .eq('id', ticket.id);
    return !error;
  } catch {
    return false;
  }
}

/**
 * Resolves the authoritative platform role from `public.profiles.role` for the signed-in user,
 * falling back cleanly to `user_metadata.role` normalized across all 6 Supabase enum roles.
 */
export async function fetchUserRoleFromSupabase(
  userId: string,
  fallbackRawRole?: unknown
): Promise<PlatformRole> {
  const fallback = normalizePlatformRole(fallbackRawRole, 'attendee');
  if (!isSupabaseConfigured() || !isValidUuid(userId)) {
    return fallback;
  }
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', userId)
      .maybeSingle();
    if (!error && data?.role) {
      return normalizePlatformRole(data.role, fallback);
    }
  } catch {
    // Non-fatal fallback
  }
  return fallback;
}

/**
 * Ensures the signed-in Supabase user has a persisted `public.profiles` and `public.organizer_profiles` row,
 * returning the live Supabase UUID organizer profile.
 */
export async function ensureOrganizerProfileInSupabase(params?: {
  organizerId?: string;
  role?: PlatformRole;
  name?: string;
  legalEntityName?: string;
  email?: string;
  phone?: string;
  country?: string;
  city?: string;
  address?: string;
  bio?: string;
  website?: string;
  logoUrl?: string;
  bannerUrl?: string;
  taxNumber?: string;
  socialLinks?: OrganizerProfile['socialLinks'];
}): Promise<{ synced: boolean; organizer?: OrganizerProfile; error?: string }> {
  if (!isSupabaseConfigured()) {
    return { synced: false, error: 'Supabase is not configured.' };
  }
  try {
    const session = await supabaseGetSession();
    if (!session) {
      return { synced: false, error: 'Please sign in with an active Supabase account first.' };
    }

    const userId = session.user.id;
    const userEmail = (params?.email || session.user.email || '').trim();
    const userName = (
      params?.name ||
      session.user.user_metadata?.full_name ||
      userEmail.split('@')[0] ||
      'Organizer'
    ).trim();
    const resolvedRole = normalizePlatformRole(
      params?.role ?? session.user.user_metadata?.role,
      'organizer'
    );

    // Ensure FK parent row in public.profiles exists for this user
    const { data: existingProfile } = await supabase
      .from('profiles')
      .select('id, role')
      .eq('id', userId)
      .maybeSingle();

    if (!existingProfile?.id) {
      const { error: profileErr } = await supabase.from('profiles').insert([
        {
          id: userId,
          role: resolvedRole,
          name: userName,
          email: userEmail || `org-${userId.slice(0, 8)}@nexora.africa`,
          country: params?.country || 'ZA',
          city: params?.city || 'Cape Town',
        },
      ]);
      if (profileErr) {
        return { synced: false, error: profileErr.message };
      }
    }

    // Look up existing organizer_profiles row by UUID or owner_id
    let existingOrg: any = null;
    if (isValidUuid(params?.organizerId)) {
      const { data } = await supabase
        .from('organizer_profiles')
        .select('*')
        .eq('id', params!.organizerId!.trim())
        .maybeSingle();
      existingOrg = data;
    }
    if (!existingOrg) {
      const { data } = await supabase
        .from('organizer_profiles')
        .select('*')
        .eq('owner_id', userId)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      existingOrg = data;
    }

    if (existingOrg) {
      return { synced: true, organizer: mapSupabaseOrganizerRow(existingOrg) };
    }

    const cleanOrgName = (params?.name || `${userName} Events`).trim() || 'Nexora Event Organizer';
    const { data: created, error: createErr } = await supabase
      .from('organizer_profiles')
      .insert([
        {
          owner_id: userId,
          name: cleanOrgName,
          legal_entity_name: (params?.legalEntityName || cleanOrgName).trim(),
          email: userEmail || `org-${userId.slice(0, 8)}@nexora.africa`,
          phone: (params?.phone || '+27 00 000 0000').trim(),
          country: (params?.country || 'ZA').trim(),
          city: (params?.city || 'Cape Town').trim(),
          address: params?.address?.trim() || null,
          bio: params?.bio?.trim() || null,
          website: params?.website?.trim() || null,
          logo_url: sanitizeEventMediaUrl(params?.logoUrl) || null,
          banner_url: sanitizeEventMediaUrl(params?.bannerUrl) || null,
          tax_number: params?.taxNumber?.trim() || null,
          social_links: params?.socialLinks || {},
        },
      ])
      .select('*')
      .single();

    if (createErr || !created) {
      return { synced: false, error: createErr?.message || 'Unable to create organizer profile in Supabase.' };
    }

    return { synced: true, organizer: mapSupabaseOrganizerRow(created) };
  } catch (err: any) {
    return { synced: false, error: err?.message || 'Failed to sync organizer profile with Supabase.' };
  }
}

/**
 * Updates editable organizer profile columns (and optionally confirms bank details via RPC) in Supabase.
 */
export async function updateOrganizerProfileInSupabase(
  organizerId: string,
  updates: Partial<OrganizerProfile>,
  fallbackUser?: { name?: string; email?: string }
): Promise<{ synced: boolean; organizer?: OrganizerProfile; error?: string }> {
  if (!isSupabaseConfigured()) {
    return { synced: false };
  }
  try {
    const session = await supabaseGetSession();
    if (!session) return { synced: false };

    const ensured = await ensureOrganizerProfileInSupabase({
      organizerId,
      name: updates.name || fallbackUser?.name,
      legalEntityName: updates.legalEntityName,
      email: updates.email || fallbackUser?.email,
      phone: updates.phone,
      country: updates.country,
      city: updates.city,
      address: updates.address,
      bio: updates.bio,
      website: updates.website,
      logoUrl: updates.logoUrl,
      bannerUrl: updates.bannerUrl,
      taxNumber: updates.taxNumber,
      socialLinks: updates.socialLinks,
    });

    if (!ensured.synced || !ensured.organizer) {
      return { synced: false, error: ensured.error };
    }

    const dbOrgId = ensured.organizer.id;
    const patch: Record<string, any> = {};
    if (updates.name !== undefined) patch.name = updates.name.trim();
    if (updates.legalEntityName !== undefined) patch.legal_entity_name = updates.legalEntityName.trim() || ensured.organizer.name;
    if (updates.email !== undefined && updates.email.trim()) patch.email = updates.email.trim();
    if (updates.phone !== undefined && updates.phone.trim()) patch.phone = updates.phone.trim();
    if (updates.country !== undefined && updates.country.trim()) patch.country = updates.country.trim();
    if (updates.city !== undefined && updates.city.trim()) patch.city = updates.city.trim();
    if (updates.address !== undefined) patch.address = updates.address.trim() || null;
    if (updates.bio !== undefined) patch.bio = updates.bio.trim() || null;
    if (updates.website !== undefined) patch.website = updates.website.trim() || null;
    if (updates.logoUrl !== undefined) patch.logo_url = sanitizeEventMediaUrl(updates.logoUrl) || null;
    if (updates.bannerUrl !== undefined) patch.banner_url = sanitizeEventMediaUrl(updates.bannerUrl) || null;
    if (updates.taxNumber !== undefined) patch.tax_number = updates.taxNumber.trim() || null;
    if (updates.socialLinks !== undefined) patch.social_links = updates.socialLinks;

    let latestOrg = ensured.organizer;

    if (Object.keys(patch).length > 0) {
      const { data: updatedRow, error: updateErr } = await supabase
        .from('organizer_profiles')
        .update(patch)
        .eq('id', dbOrgId)
        .select('*')
        .single();

      if (updateErr) {
        return { synced: false, error: updateErr.message };
      }
      if (updatedRow) {
        latestOrg = mapSupabaseOrganizerRow(updatedRow);
      }
    }

    if (
      updates.bankDetails?.confirmed &&
      updates.bankDetails.bankName?.trim() &&
      updates.bankDetails.accountHolder?.trim() &&
      updates.bankDetails.accountNumber?.trim()
    ) {
      const bankRes = await upsertOrganizerBankDetailsInSupabase({
        organizerId: dbOrgId,
        bankName: updates.bankDetails.bankName,
        accountHolder: updates.bankDetails.accountHolder,
        accountNumber: updates.bankDetails.accountNumber,
        confirmAccountNumber: updates.bankDetails.accountNumber,
        branchCode: updates.bankDetails.branchCode,
        accountType: updates.bankDetails.accountType,
        confirmed: true,
      });
      if (bankRes.error) {
        return { synced: false, error: bankRes.error };
      }
      const { data: refreshed } = await supabase
        .from('organizer_profiles')
        .select('*')
        .eq('id', dbOrgId)
        .single();
      if (refreshed) {
        latestOrg = mapSupabaseOrganizerRow(refreshed);
      }
    }

    return { synced: true, organizer: latestOrg };
  } catch (err: any) {
    return { synced: false, error: err?.message || 'Unable to update organizer profile in Supabase.' };
  }
}

/**
 * Publishes or saves an event and its ticket tiers directly to Supabase `public.events` and `public.ticket_tiers`.
 * Inserts initially as draft, creates tiers, and then transitions to `published` so the DB bank-account gate validates paid tiers cleanly.
 */
export async function publishEventInSupabase(
  eventInput: Omit<Event, 'id' | 'minPriceMinor'>,
  options?: {
    organizerProfile?: Partial<OrganizerProfile>;
    bankDetails?: {
      bankName: string;
      accountHolder: string;
      accountNumber: string;
      confirmAccountNumber: string;
      branchCode?: string;
      accountType?: string;
      confirmed: boolean;
    };
  }
): Promise<{ synced: boolean; event?: Event; organizer?: OrganizerProfile; error?: string }> {
  if (!isSupabaseConfigured()) {
    return { synced: false, error: 'Supabase is not configured.' };
  }
  try {
    const session = await supabaseGetSession();
    if (!session) {
      return { synced: false, error: 'Please sign in with an active Supabase organizer account before publishing.' };
    }

    const ensuredOrg = await ensureOrganizerProfileInSupabase({
      organizerId: eventInput.organizer.id,
      name: options?.organizerProfile?.name || eventInput.organizer.name,
      legalEntityName: options?.organizerProfile?.legalEntityName,
      email: options?.organizerProfile?.email || session.user.email,
      phone: options?.organizerProfile?.phone,
      country: options?.organizerProfile?.country || eventInput.venue.country,
      city: options?.organizerProfile?.city || eventInput.venue.city,
    });

    if (!ensuredOrg.synced || !ensuredOrg.organizer) {
      return { synced: false, error: ensuredOrg.error || 'Could not resolve your organizer profile in Supabase.' };
    }

    let organizer = ensuredOrg.organizer;

    if (options?.bankDetails?.confirmed) {
      const bankRes = await upsertOrganizerBankDetailsInSupabase({
        organizerId: organizer.id,
        bankName: options.bankDetails.bankName,
        accountHolder: options.bankDetails.accountHolder,
        accountNumber: options.bankDetails.accountNumber,
        confirmAccountNumber: options.bankDetails.confirmAccountNumber,
        branchCode: options.bankDetails.branchCode,
        accountType: options.bankDetails.accountType,
        confirmed: true,
      });
      if (bankRes.error) {
        return { synced: false, error: bankRes.error };
      }
      organizer = {
        ...organizer,
        bankDetails: {
          bankName: options.bankDetails.bankName.trim(),
          accountHolder: options.bankDetails.accountHolder.trim(),
          accountNumber: options.bankDetails.accountNumber.trim(),
          branchCode: options.bankDetails.branchCode?.trim(),
          accountType: options.bankDetails.accountType || 'Business Cheque',
          confirmed: true,
          confirmedAt: new Date().toISOString(),
        },
      };
    }

    const rawSlug = (eventInput.slug || eventInput.title || `event-${Date.now()}`)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const uniqueSlug = `${rawSlug || 'nexora-event'}-${Date.now().toString(36).slice(-4)}`;

    const minPriceMinor =
      eventInput.tickets.length > 0
        ? Math.min(...eventInput.tickets.map((t) => Math.max(0, Number(t.priceMinor || 0))))
        : 0;

    const safeStart = eventInput.startDate ? new Date(eventInput.startDate).toISOString() : new Date().toISOString();
    const safeEnd =
      eventInput.endDate && new Date(eventInput.endDate) > new Date(safeStart)
        ? new Date(eventInput.endDate).toISOString()
        : new Date(new Date(safeStart).getTime() + 4 * 60 * 60 * 1000).toISOString();

    const safeCategory = normalizeEventCategory(eventInput.category);
    const safeFormat = normalizeEventFormat(eventInput.format);
    const safeVisibility = ['public', 'unlisted', 'private', 'invitation'].includes(eventInput.visibility || '')
      ? eventInput.visibility
      : 'public';

    const eventInsertPayload = {
      organizer_id: organizer.id,
      slug: uniqueSlug,
      title: (eventInput.title || 'Untitled Event').trim(),
      category: safeCategory,
      format: safeFormat,
      description: (eventInput.description || eventInput.shortSummary || eventInput.title || 'Nexora Live Event').trim(),
      short_summary: (eventInput.shortSummary || eventInput.title || 'Live event on Nexora').trim(),
      cover_image: sanitizeEventMediaUrl(eventInput.coverImage) || '/assets/event-cover.jpg',
      banner_image: sanitizeEventMediaUrl(eventInput.bannerImage) || null,
      gallery: Array.isArray(eventInput.gallery)
        ? eventInput.gallery.map((g) => sanitizeEventMediaUrl(g)).filter(Boolean)
        : [],
      start_date: safeStart,
      end_date: safeEnd,
      timezone: (eventInput.timezone || 'Africa/Johannesburg').trim(),
      venue_name: (eventInput.venue?.name || (safeFormat === 'online' ? 'Virtual Venue' : 'Venue TBA')).trim(),
      venue_address: (eventInput.venue?.address || (safeFormat === 'online' ? 'Online Stream' : 'Address Confirmed')).trim(),
      venue_city: (eventInput.venue?.city || 'Cape Town').trim(),
      venue_country: (eventInput.venue?.country || 'South Africa').trim(),
      venue_postal_code: eventInput.venue?.postalCode?.trim() || null,
      latitude: eventInput.venue?.coordinates?.lat ?? null,
      longitude: eventInput.venue?.coordinates?.lng ?? null,
      virtual_url: safeFormat !== 'in_person' ? sanitizeEventMediaUrl(eventInput.virtualUrl) || null : null,
      status: 'draft',
      featured: Boolean(eventInput.featured),
      age_restriction: eventInput.ageRestriction?.trim() || null,
      refund_policy: (eventInput.refundPolicy || 'Refunds permitted up to 7 days prior to event commencement.').trim(),
      tags: Array.isArray(eventInput.tags) ? eventInput.tags.filter(Boolean) : [],
      currency: (eventInput.currency || 'ZAR').trim(),
      min_price_minor: minPriceMinor,
      capacity_cap: eventInput.capacityCap != null ? Number(eventInput.capacityCap) : null,
      visibility: safeVisibility,
      agenda: Array.isArray(eventInput.agenda) ? eventInput.agenda : [],
      performers: Array.isArray(eventInput.performers) ? eventInput.performers : [],
      sponsors: Array.isArray(eventInput.sponsors) ? eventInput.sponsors : [],
      faqs: Array.isArray(eventInput.faqs) ? eventInput.faqs : [],
      custom_questions: Array.isArray(eventInput.customQuestions) ? eventInput.customQuestions : [],
      payout_settings: { organizerName: organizer.name },
      theme_preset: eventInput.themePreset || 'onyx',
    };

    const { data: insertedEvent, error: eventErr } = await supabase
      .from('events')
      .insert([eventInsertPayload])
      .select('id')
      .single();

    if (eventErr || !insertedEvent?.id) {
      return { synced: false, error: eventErr?.message || 'Failed to save event record in Supabase.' };
    }

    const tiersToInsert = (eventInput.tickets.length > 0
      ? eventInput.tickets
      : [
          {
            id: 'tier-default',
            eventId: insertedEvent.id,
            name: 'General Admission',
            description: 'Standard event entry pass',
            priceMinor: 0,
            currency: eventInput.currency || 'ZAR',
            capacity: eventInput.capacityCap || 100,
            remaining: eventInput.capacityCap || 100,
            minPerOrder: 1,
            maxPerOrder: 10,
            salesStart: new Date().toISOString(),
            salesEnd: safeEnd,
            status: 'active' as const,
          },
        ]
    ).map((t) => ({
      event_id: insertedEvent.id,
      name: (t.name || 'General Admission').trim(),
      description: (t.description || '').trim() || null,
      price_minor: Math.max(0, Math.round(Number(t.priceMinor || 0))),
      currency: (t.currency || eventInput.currency || 'ZAR').trim(),
      capacity: Math.max(1, Math.round(Number(t.capacity || 100))),
      sold_count: 0,
      reserved_count: 0,
      min_per_order: Math.max(1, Math.round(Number(t.minPerOrder || 1))),
      max_per_order: Math.max(1, Math.round(Number(t.maxPerOrder || 10))),
      sales_start: t.salesStart ? new Date(t.salesStart).toISOString() : new Date().toISOString(),
      sales_end: t.salesEnd && new Date(t.salesEnd) > new Date() ? new Date(t.salesEnd).toISOString() : safeEnd,
      status: t.status || 'active',
    }));

    const { error: tiersErr } = await supabase.from('ticket_tiers').insert(tiersToInsert);
    if (tiersErr) {
      await supabase.from('events').delete().eq('id', insertedEvent.id);
      return { synced: false, error: tiersErr.message };
    }

    const targetStatus = eventInput.status === 'published' ? 'published' : 'draft';
    if (targetStatus === 'published') {
      const { error: pubErr } = await supabase
        .from('events')
        .update({ status: 'published' })
        .eq('id', insertedEvent.id);

      if (pubErr) {
        await supabase.from('events').delete().eq('id', insertedEvent.id);
        return { synced: false, error: pubErr.message };
      }
    }

    const { data: fullRow, error: fetchErr } = await supabase
      .from('events')
      .select('*, ticket_tiers(*)')
      .eq('id', insertedEvent.id)
      .single();

    if (fetchErr || !fullRow) {
      return { synced: false, error: fetchErr?.message || 'Event saved, but failed to reload created record.' };
    }

    const orgLookup = new Map<string, OrganizerProfile>([[organizer.id, organizer]]);
    return {
      synced: true,
      event: mapSupabaseEventRow(fullRow, orgLookup),
      organizer,
    };
  } catch (err: any) {
    return { synced: false, error: err?.message || 'Unexpected error publishing event to Supabase.' };
  }
}

/**
 * Updates an existing Supabase event and synchronizes its ticket tiers.
 */
export async function updateEventInSupabase(
  eventId: string,
  updates: Partial<Event>
): Promise<{ synced: boolean; event?: Event; error?: string }> {
  if (!isSupabaseConfigured() || !isValidUuid(eventId)) {
    return { synced: false };
  }
  try {
    const session = await supabaseGetSession();
    if (!session) return { synced: false };

    const patch: Record<string, any> = {};
    if (updates.title !== undefined) patch.title = updates.title.trim();
    if (updates.shortSummary !== undefined) patch.short_summary = updates.shortSummary.trim();
    if (updates.description !== undefined) patch.description = updates.description.trim();
    if (updates.category !== undefined) patch.category = normalizeEventCategory(updates.category);
    if (updates.format !== undefined) patch.format = normalizeEventFormat(updates.format);
    if (updates.status !== undefined) patch.status = updates.status;
    if (updates.coverImage !== undefined) patch.cover_image = sanitizeEventMediaUrl(updates.coverImage);
    if (updates.bannerImage !== undefined) patch.banner_image = sanitizeEventMediaUrl(updates.bannerImage) || null;
    if (updates.venue !== undefined) {
      patch.venue_name = updates.venue.name;
      patch.venue_address = updates.venue.address;
      patch.venue_city = updates.venue.city;
      patch.venue_country = updates.venue.country;
      if (updates.venue.postalCode !== undefined) patch.venue_postal_code = updates.venue.postalCode || null;
      if (updates.venue.coordinates) {
        patch.latitude = updates.venue.coordinates.lat;
        patch.longitude = updates.venue.coordinates.lng;
      }
    }
    if (updates.virtualUrl !== undefined) patch.virtual_url = sanitizeEventMediaUrl(updates.virtualUrl) || null;
    if (updates.startDate !== undefined) patch.start_date = new Date(updates.startDate).toISOString();
    if (updates.endDate !== undefined) patch.end_date = new Date(updates.endDate).toISOString();
    if (updates.timezone !== undefined) patch.timezone = updates.timezone;
    if (updates.refundPolicy !== undefined) patch.refund_policy = updates.refundPolicy;
    if (updates.ageRestriction !== undefined) patch.age_restriction = updates.ageRestriction || null;
    if (updates.capacityCap !== undefined) patch.capacity_cap = updates.capacityCap ?? null;
    if (updates.featured !== undefined) patch.featured = updates.featured;
    if (updates.visibility !== undefined) patch.visibility = updates.visibility;
    if (updates.minPriceMinor !== undefined) patch.min_price_minor = updates.minPriceMinor;

    if (Array.isArray(updates.tickets)) {
      patch.min_price_minor =
        updates.tickets.length > 0
          ? Math.min(...updates.tickets.map((t) => Math.max(0, Number(t.priceMinor || 0))))
          : 0;

      const { data: existingTiers } = await supabase
        .from('ticket_tiers')
        .select('id, sold_count')
        .eq('event_id', eventId);

      const keepUuidSet = new Set(updates.tickets.filter((t) => isValidUuid(t.id)).map((t) => t.id));
      for (const existing of existingTiers || []) {
        if (!keepUuidSet.has(existing.id) && Number(existing.sold_count || 0) === 0) {
          await supabase.from('ticket_tiers').delete().eq('id', existing.id);
        }
      }

      for (const tier of updates.tickets) {
        const tierPayload = {
          name: (tier.name || 'General Admission').trim(),
          description: (tier.description || '').trim() || null,
          price_minor: Math.max(0, Math.round(Number(tier.priceMinor || 0))),
          currency: tier.currency || updates.currency || 'ZAR',
          capacity: Math.max(1, Math.round(Number(tier.capacity || 100))),
          min_per_order: Math.max(1, Math.round(Number(tier.minPerOrder || 1))),
          max_per_order: Math.max(1, Math.round(Number(tier.maxPerOrder || 10))),
          sales_start: tier.salesStart ? new Date(tier.salesStart).toISOString() : new Date().toISOString(),
          sales_end: tier.salesEnd ? new Date(tier.salesEnd).toISOString() : new Date().toISOString(),
          status: tier.status || 'active',
        };
        if (isValidUuid(tier.id)) {
          await supabase.from('ticket_tiers').update(tierPayload).eq('id', tier.id);
        } else {
          await supabase.from('ticket_tiers').insert([{ ...tierPayload, event_id: eventId }]);
        }
      }
    }

    if (Object.keys(patch).length > 0) {
      const { error: updateErr } = await supabase
        .from('events')
        .update(patch)
        .eq('id', eventId);
      if (updateErr) {
        return { synced: false, error: updateErr.message };
      }
    }

    const { data: fullRow, error: reloadErr } = await supabase
      .from('events')
      .select('*, ticket_tiers(*)')
      .eq('id', eventId)
      .single();

    if (reloadErr || !fullRow) {
      return { synced: false, error: reloadErr?.message };
    }
    return { synced: true, event: mapSupabaseEventRow(fullRow) };
  } catch (err: any) {
    return { synced: false, error: err?.message || 'Unable to update event in Supabase.' };
  }
}

/**
 * Deletes a draft or unsold event from Supabase `public.events`.
 */
export async function deleteEventInSupabase(eventId: string): Promise<{ synced: boolean; error?: string }> {
  if (!isSupabaseConfigured() || !isValidUuid(eventId)) {
    return { synced: false };
  }
  try {
    const session = await supabaseGetSession();
    if (!session) return { synced: false };

    const { error } = await supabase.from('events').delete().eq('id', eventId);
    if (error) {
      return { synced: false, error: error.message };
    }
    return { synced: true };
  } catch (err: any) {
    return { synced: false, error: err?.message || 'Unable to delete event in Supabase.' };
  }
}

/**
 * Dispatches transactional ticket pass confirmation email via Zernio SMTP/Email API
 * with MailerLite subscriber sync fallback.
 */
export async function sendTicketConfirmationEmail(params: {
  customerEmail: string;
  customerName: string;
  eventTitle: string;
  orderReference: string;
  tickets: Array<{ ticketCode: string; tierName: string; eventVenue?: string }>;
  provider?: 'auto' | 'zernio' | 'mailerlite';
}): Promise<{ delivered: boolean; deliveries?: Array<{ provider: string; ok: boolean; detail?: string }> }> {
  try {
    const res = await fetch('/api/email/send-ticket', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'NexoraWeb',
      },
      body: JSON.stringify(params),
    });
    if (!res.ok) return { delivered: false };
    return await res.json();
  } catch {
    return { delivered: false };
  }
}

/**
 * Dispatches transactional event-published confirmation email via Zernio Email API
 * with MailerLite subscriber sync fallback.
 */
export async function sendEventPublishedConfirmationEmail(params: {
  organizerEmail: string;
  organizerName: string;
  eventTitle: string;
  eventSlug?: string;
  eventDate?: string;
  eventVenue?: string;
  tierCount?: number;
  provider?: 'auto' | 'zernio' | 'mailerlite';
}): Promise<{ delivered: boolean; deliveries?: Array<{ provider: string; ok: boolean; detail?: string }> }> {
  try {
    const res = await fetch('/api/email/send-event-published', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'NexoraWeb',
      },
      body: JSON.stringify(params),
    });
    if (!res.ok) return { delivered: false };
    return await res.json();
  } catch {
    return { delivered: false };
  }
}


