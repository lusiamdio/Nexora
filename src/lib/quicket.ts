import { getAdminSessionToken } from './security';
import { supabaseGetSession } from './supabase';

export interface QuicketGatewayStatus {
  configured: boolean;
  userTokenConfigured: boolean;
  ready: boolean;
  baseUrl: string;
}

export interface QuicketApiResponse<T = any> {
  ok: boolean;
  status: number;
  code?: string;
  data?: T;
  error?: string;
}

export interface QuicketEventSummary {
  id: string;
  title: string;
  description: string;
  startDate: string;
  endDate: string;
  venueName: string;
  city: string;
  country: string;
  currency: string;
  imageUrl?: string;
  status: string;
  tickets: Array<{
    name: string;
    priceMajor: number;
    capacity: number;
    remaining: number;
  }>;
  raw: Record<string, any>;
}

export interface QuicketGuestRecord {
  id: string;
  ticketId: string;
  barcode: string;
  name: string;
  email: string;
  ticketType: string;
  checkedIn: boolean;
  checkedInAt?: string;
  reference?: string;
  raw: Record<string, any>;
}

export interface QuicketOrderRecord {
  id: string;
  reference: string;
  buyerName: string;
  buyerEmail: string;
  amountMajor: number;
  currency: string;
  status: string;
  createdAt: string;
  ticketCount: number;
  raw: Record<string, any>;
}

async function buildQuicketAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const adminToken = getAdminSessionToken();
  const session = await supabaseGetSession().catch(() => null);
  if (adminToken) {
    headers['X-Admin-Token'] = adminToken;
  } else if (session?.access_token) {
    headers.Authorization = `Bearer ${session.access_token}`;
  }
  return headers;
}

async function callQuicketEndpoint<T = any>(
  url: string,
  options?: { method?: 'GET' | 'POST'; body?: Record<string, unknown>; authRequired?: boolean }
): Promise<QuicketApiResponse<T>> {
  try {
    const headers = options?.authRequired === false
      ? { 'Content-Type': 'application/json' }
      : await buildQuicketAuthHeaders();
    const res = await fetch(url, {
      method: options?.method || 'GET',
      cache: 'no-store',
      headers,
      body: options?.method === 'POST' && options.body ? JSON.stringify(options.body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: json?.code,
        error: json?.error || `Quicket service returned HTTP ${res.status}.`,
      };
    }
    return {
      ok: true,
      status: res.status,
      data: json as T,
    };
  } catch (err: any) {
    return {
      ok: false,
      status: 0,
      error: err?.message || 'Unable to reach NEXORA Quicket server gateway.',
    };
  }
}

export async function fetchQuicketStatus(): Promise<QuicketGatewayStatus | null> {
  const res = await callQuicketEndpoint<QuicketGatewayStatus>('/api/quicket/status', { authRequired: false });
  return res.ok && res.data ? res.data : null;
}

export async function fetchQuicketMe() {
  return callQuicketEndpoint<Record<string, any>>('/api/quicket/me', { authRequired: true });
}

export async function fetchQuicketMyEvents(page = 1, pageSize = 20) {
  const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  return callQuicketEndpoint<any>(`/api/quicket/my-events?${qs.toString()}`, { authRequired: true });
}

export async function fetchQuicketPublicEvents(params?: { page?: number; pageSize?: number; q?: string }) {
  const qs = new URLSearchParams({
    page: String(params?.page || 1),
    pageSize: String(params?.pageSize || 20),
  });
  if (params?.q?.trim()) {
    qs.set('q', params.q.trim());
  }
  return callQuicketEndpoint<any>(`/api/quicket/events?${qs.toString()}`, { authRequired: false });
}

export async function fetchQuicketEventDetails(eventId: string) {
  return callQuicketEndpoint<any>(`/api/quicket/events/${encodeURIComponent(eventId.trim())}`, {
    authRequired: false,
  });
}

export async function fetchQuicketEventGuests(eventId: string, page = 1, pageSize = 50) {
  const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  return callQuicketEndpoint<any>(
    `/api/quicket/events/${encodeURIComponent(eventId.trim())}/guests?${qs.toString()}`,
    { authRequired: true }
  );
}

export async function fetchQuicketEventOrders(eventId: string, page = 1, pageSize = 50) {
  const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  return callQuicketEndpoint<any>(
    `/api/quicket/events/${encodeURIComponent(eventId.trim())}/orders?${qs.toString()}`,
    { authRequired: true }
  );
}

export async function checkInQuicketGuest(eventId: string, ticketIdOrBarcode: string) {
  return callQuicketEndpoint<any>(
    `/api/quicket/events/${encodeURIComponent(eventId.trim())}/checkin`,
    {
      method: 'POST',
      authRequired: true,
      body: { ticketId: ticketIdOrBarcode.trim(), barcode: ticketIdOrBarcode.trim() },
    }
  );
}

export async function createQuicketDiscountCode(
  eventId: string,
  payload: { code: string; discountPercentage?: number; discountAmount?: number; maxUses?: number }
) {
  return callQuicketEndpoint<any>(
    `/api/quicket/events/${encodeURIComponent(eventId.trim())}/discountcodes`,
    {
      method: 'POST',
      authRequired: true,
      body: payload,
    }
  );
}

function extractArrayEnvelope(raw: any): Record<string, any>[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  const candidates = [raw.results, raw.result, raw.events, raw.guests, raw.orders, raw.items, raw.data];
  for (const cand of candidates) {
    if (Array.isArray(cand)) return cand;
    if (cand && typeof cand === 'object') {
      if (Array.isArray(cand.results)) return cand.results;
      if (Array.isArray(cand.items)) return cand.items;
    }
  }
  if (raw.result && typeof raw.result === 'object' && !Array.isArray(raw.result)) {
    return [raw.result];
  }
  if (raw.id || raw.name) return [raw];
  return [];
}

export function normalizeQuicketEventsList(raw: any): QuicketEventSummary[] {
  return extractArrayEnvelope(raw)
    .map((item): QuicketEventSummary | null => {
      const id = String(item.id || item.eventId || item.EventId || '').trim();
      const title = String(item.name || item.title || item.EventName || '').trim();
      if (!id && !title) return null;

      const rawTickets = Array.isArray(item.tickets)
        ? item.tickets
        : Array.isArray(item.ticketTypes)
          ? item.ticketTypes
          : [];
      const tickets = rawTickets.map((t: any) => ({
        name: String(t.name || t.title || 'General Admission'),
        priceMajor: Number(t.price ?? t.amount ?? 0) || 0,
        capacity: Number(t.quantity ?? t.capacity ?? 100) || 100,
        remaining: Number(t.remaining ?? t.available ?? t.quantity ?? 100) || 100,
      }));

      const venueObj = item.venue && typeof item.venue === 'object' ? item.venue : {};
      return {
        id: id || String(Date.now()),
        title: title || `Quicket Event #${id}`,
        description: String(item.description || item.summary || '').replace(/<[^>]*>/g, '').trim(),
        startDate: String(item.startDate || item.start_date || new Date(Date.now() + 7 * 86_400_000).toISOString()),
        endDate: String(item.endDate || item.end_date || item.startDate || new Date(Date.now() + 8 * 86_400_000).toISOString()),
        venueName: String(venueObj.name || item.venueName || item.location || 'Quicket Venue'),
        city: String(venueObj.city || item.city || 'Cape Town'),
        country: String(venueObj.country || item.country || 'South Africa'),
        currency: String(item.currency || 'ZAR').toUpperCase(),
        imageUrl: typeof (item.imageUrl || item.bannerUrl || item.coverImage) === 'string'
          ? (item.imageUrl || item.bannerUrl || item.coverImage)
          : undefined,
        status: String(item.status || 'published'),
        tickets: tickets.length > 0 ? tickets : [{ name: 'Standard Ticket', priceMajor: 150, capacity: 100, remaining: 100 }],
        raw: item,
      };
    })
    .filter((e): e is QuicketEventSummary => Boolean(e));
}

export function normalizeQuicketGuestsList(raw: any): QuicketGuestRecord[] {
  return extractArrayEnvelope(raw).map((g, idx) => {
    const firstName = String(g.FirstName || g.firstName || '').trim();
    const lastName = String(g.Surname || g.lastName || '').trim();
    const fullName = String(g.name || g.Name || `${firstName} ${lastName}`.trim() || 'Quicket Guest');
    const ticketId = String(g.TicketId || g.ticketId || g.id || idx + 1);
    const barcode = String(g.Barcode || g.barcode || g.TicketCode || ticketId);

    return {
      id: ticketId,
      ticketId,
      barcode,
      name: fullName,
      email: String(g.Email || g.email || ''),
      ticketType: String(g.TicketType || g.ticketTypeName || g.tierName || 'Standard'),
      checkedIn: Boolean(g.CheckedIn ?? g.checkedIn ?? g.Valid === false),
      checkedInAt: g.CheckedInDate || g.checkedInAt || undefined,
      reference: g.OrderId || g.orderId ? String(g.OrderId || g.orderId) : undefined,
      raw: g,
    };
  });
}

export function normalizeQuicketOrdersList(raw: any): QuicketOrderRecord[] {
  return extractArrayEnvelope(raw).map((o, idx) => ({
    id: String(o.OrderId || o.orderId || o.id || idx + 1),
    reference: String(o.Reference || o.reference || o.OrderId || o.id || `QK-${idx + 1}`),
    buyerName: String(o.BuyerName || o.buyerName || o.CustomerName || 'Quicket Buyer'),
    buyerEmail: String(o.BuyerEmail || o.buyerEmail || o.Email || ''),
    amountMajor: Number(o.TotalAmount ?? o.total ?? o.amount ?? 0) || 0,
    currency: String(o.Currency || o.currency || 'ZAR').toUpperCase(),
    status: String(o.Status || o.status || 'paid'),
    createdAt: String(o.CreatedDate || o.createdAt || new Date().toISOString()),
    ticketCount: Number(o.TicketCount || o.tickets?.length || 1) || 1,
    raw: o,
  }));
}
