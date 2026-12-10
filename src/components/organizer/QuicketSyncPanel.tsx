import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  KeyRound,
  RefreshCw,
  Search,
  Tag,
  Ticket,
  UserCheck,
  Users,
  ShoppingBag,
} from 'lucide-react';
import { Event, OrganizerProfile, TicketTier } from '../../types';
import { store } from '../../lib/store';
import {
  checkInQuicketGuest,
  createQuicketDiscountCode,
  fetchQuicketEventDetails,
  fetchQuicketEventGuests,
  fetchQuicketEventOrders,
  fetchQuicketMe,
  fetchQuicketMyEvents,
  fetchQuicketPublicEvents,
  fetchQuicketStatus,
  normalizeQuicketEventsList,
  normalizeQuicketGuestsList,
  normalizeQuicketOrdersList,
  QuicketEventSummary,
  QuicketGatewayStatus,
  QuicketGuestRecord,
  QuicketOrderRecord,
} from '../../lib/quicket';

interface QuicketSyncPanelProps {
  organizer: OrganizerProfile;
  isDarkTheme: boolean;
  onEventImported?: (evt: Event) => void;
  onNotification?: (message: string) => void;
}

export const QuicketSyncPanel: React.FC<QuicketSyncPanelProps> = ({
  organizer,
  isDarkTheme,
  onEventImported,
  onNotification,
}) => {
  const [status, setStatus] = useState<QuicketGatewayStatus | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [quicketProfile, setQuicketProfile] = useState<Record<string, any> | null>(null);
  const [quicketEvents, setQuicketEvents] = useState<QuicketEventSummary[]>([]);
  const [selectedEventId, setSelectedEventId] = useState('');
  const [manualEventId, setManualEventId] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [activeServiceTab, setActiveServiceTab] = useState<'guests' | 'orders' | 'discounts'>('guests');
  const [guests, setGuests] = useState<QuicketGuestRecord[]>([]);
  const [orders, setOrders] = useState<QuicketOrderRecord[]>([]);
  const [loadingService, setLoadingService] = useState(false);
  const [importingEventId, setImportingEventId] = useState<string | null>(null);
  const [checkingInTicket, setCheckingInTicket] = useState<string | null>(null);

  // Discount creation state
  const [discountCode, setDiscountCode] = useState('');
  const [discountPercent, setDiscountPercent] = useState('15');
  const [discountMaxUses, setDiscountMaxUses] = useState('50');
  const [creatingDiscount, setCreatingDiscount] = useState(false);

  const surfaceClass = isDarkTheme
    ? 'bg-[#111827] ring-1 ring-white/10 text-white'
    : 'bg-white ring-1 ring-black/10 text-black';
  const subSurfaceClass = isDarkTheme
    ? 'bg-[#1F2937] text-white'
    : 'bg-[#F8F7F4] text-black';
  const inputClass = isDarkTheme
    ? 'bg-black text-white ring-1 ring-white/15 focus:ring-2 focus:ring-[#F6A623]'
    : 'bg-white text-black ring-1 ring-black/15 focus:ring-2 focus:ring-[#F6A623]';
  const mutedClass = isDarkTheme ? 'text-[#9CA3AF]' : 'text-[#6B7280]';

  useEffect(() => {
    let active = true;
    void fetchQuicketStatus().then(res => {
      if (active && res) setStatus(res);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleLoadMyQuicketAccount = async () => {
    setLoadingProfile(true);
    setLoadingEvents(true);
    setErrorBanner(null);
    try {
      const [meRes, eventsRes] = await Promise.all([
        fetchQuicketMe(),
        fetchQuicketMyEvents(1, 20),
      ]);

      if (meRes.ok && meRes.data) {
        setQuicketProfile(meRes.data.result || meRes.data);
      } else if (meRes.error) {
        setErrorBanner(meRes.error);
      }

      if (eventsRes.ok && eventsRes.data) {
        const list = normalizeQuicketEventsList(eventsRes.data);
        setQuicketEvents(list);
        if (list[0]?.id && !selectedEventId) {
          setSelectedEventId(list[0].id);
          setManualEventId(list[0].id);
        }
        onNotification?.(`Loaded ${list.length} Quicket event(s) using your server User Token.`);
      } else if (eventsRes.error && !meRes.error) {
        setErrorBanner(eventsRes.error);
      }
    } finally {
      setLoadingProfile(false);
      setLoadingEvents(false);
    }
  };

  const handleSearchPublicEvents = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoadingEvents(true);
    setErrorBanner(null);
    try {
      const res = await fetchQuicketPublicEvents({ q: searchQuery, page: 1, pageSize: 15 });
      if (!res.ok) {
        setErrorBanner(res.error || 'Unable to query Quicket events.');
        return;
      }
      const list = normalizeQuicketEventsList(res.data);
      setQuicketEvents(list);
      if (list[0]?.id) {
        setSelectedEventId(list[0].id);
        setManualEventId(list[0].id);
      }
    } finally {
      setLoadingEvents(false);
    }
  };

  const handleInspectEventById = async () => {
    const cleanId = manualEventId.trim();
    if (!/^\d{1,20}$/.test(cleanId)) {
      setErrorBanner('Enter a numeric Quicket Event ID (e.g. 256142).');
      return;
    }
    setErrorBanner(null);
    setSelectedEventId(cleanId);
    setLoadingService(true);
    try {
      const [detailRes, guestRes, orderRes] = await Promise.all([
        fetchQuicketEventDetails(cleanId),
        fetchQuicketEventGuests(cleanId, 1, 50),
        fetchQuicketEventOrders(cleanId, 1, 50),
      ]);

      if (detailRes.ok && detailRes.data) {
        const parsed = normalizeQuicketEventsList(detailRes.data);
        if (parsed.length > 0) {
          setQuicketEvents(prev => {
            const others = prev.filter(ev => ev.id !== parsed[0].id);
            return [parsed[0], ...others];
          });
        }
      }

      if (guestRes.ok && guestRes.data) {
        setGuests(normalizeQuicketGuestsList(guestRes.data));
      } else if (guestRes.error) {
        setErrorBanner(guestRes.error);
      }

      if (orderRes.ok && orderRes.data) {
        setOrders(normalizeQuicketOrdersList(orderRes.data));
      }
    } finally {
      setLoadingService(false);
    }
  };

  const handleImportEventToNexora = async (qkEvt: QuicketEventSummary) => {
    setImportingEventId(qkEvt.id);
    try {
      const zeroDecimal = qkEvt.currency === 'RWF';
      const nowIso = new Date().toISOString();
      const mappedTiers: TicketTier[] = qkEvt.tickets.map((t, i) => ({
        id: `tier-qk-${qkEvt.id}-${i + 1}`,
        eventId: '',
        name: t.name,
        description: `Imported from Quicket Event #${qkEvt.id}`,
        priceMinor: zeroDecimal ? Math.round(t.priceMajor) : Math.round(t.priceMajor * 100),
        currency: qkEvt.currency,
        capacity: Math.max(10, t.capacity),
        remaining: Math.max(10, t.remaining),
        minPerOrder: 1,
        maxPerOrder: 10,
        salesStart: nowIso,
        salesEnd: qkEvt.endDate,
        status: 'active',
      }));

      const res = await store.createEventAsync({
        slug: `qk-${qkEvt.id}-${qkEvt.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`,
        title: qkEvt.title,
        shortSummary: `Synced from Quicket #${qkEvt.id}`,
        category: 'Concerts & Music',
        format: 'in_person',
        status: 'draft',
        featured: false,
        startDate: qkEvt.startDate,
        endDate: qkEvt.endDate,
        timezone: 'Africa/Johannesburg',
        venue: {
          name: qkEvt.venueName,
          address: qkEvt.venueName,
          city: qkEvt.city,
          country: qkEvt.country,
          coordinates: { lat: -33.9249, lng: 18.4241 },
        },
        coverImage: qkEvt.imageUrl || 'https://images.unsplash.com/photo-1540575467063-178a50c2df87?auto=format&fit=crop&w=1200&q=80',
        organizer: {
          id: organizer.id,
          name: organizer.name,
          verified: Boolean(organizer.verified),
          rating: 4.9,
          bio: organizer.bio,
        },
        tickets: mappedTiers,
        description: qkEvt.description || `Imported from Quicket Event #${qkEvt.id}.`,
        tags: ['Quicket Sync'],
        refundPolicy: 'Managed under organizer Quicket & NEXORA refund terms.',
        currency: qkEvt.currency,
      });

      if (!res.success || !res.event) {
        setErrorBanner(res.error || 'Unable to import Quicket event.');
        return;
      }

      onEventImported?.(res.event);
      onNotification?.(`Imported "${res.event.title}" into your NEXORA drafts.`);
    } finally {
      setImportingEventId(null);
    }
  };

  const handleQuicketCheckIn = async (guest: QuicketGuestRecord) => {
    const targetId = selectedEventId || manualEventId.trim();
    if (!targetId) return;
    setCheckingInTicket(guest.id);
    setErrorBanner(null);
    try {
      const res = await checkInQuicketGuest(targetId, guest.barcode || guest.ticketId);
      if (!res.ok) {
        setErrorBanner(res.error || 'Unable to mark guest checked in on Quicket.');
        return;
      }
      setGuests(prev =>
        prev.map(g => (g.id === guest.id ? { ...g, checkedIn: true, checkedInAt: new Date().toISOString() } : g))
      );
      onNotification?.(`Checked in ${guest.name} on Quicket (${guest.barcode}).`);
    } finally {
      setCheckingInTicket(null);
    }
  };

  const handleCreateDiscount = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = selectedEventId || manualEventId.trim();
    if (!targetId) {
      setErrorBanner('Select or enter a Quicket Event ID before publishing a discount code.');
      return;
    }
    setCreatingDiscount(true);
    setErrorBanner(null);
    try {
      const res = await createQuicketDiscountCode(targetId, {
        code: discountCode.trim().toUpperCase(),
        discountPercentage: Number(discountPercent),
        maxUses: Number(discountMaxUses) || 50,
      });
      if (!res.ok) {
        setErrorBanner(res.error || 'Unable to publish Quicket discount code.');
        return;
      }
      onNotification?.(`Created Quicket discount code ${discountCode.trim().toUpperCase()} (${discountPercent}% off).`);
      setDiscountCode('');
    } finally {
      setCreatingDiscount(false);
    }
  };

  return (
    <div className={`p-6 rounded-2xl space-y-5 ${surfaceClass}`}>
      {/* Header & Server Secret Status */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Ticket className="w-5 h-5 text-[#F6A623]" />
            <h3 className="text-base font-bold">Quicket Data &amp; Services Hub</h3>
            {status?.ready ? (
              <span className="px-2.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-500 text-[11px] font-mono font-bold inline-flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>API Key &amp; User Token Active</span>
              </span>
            ) : (
              <span className="px-2.5 py-0.5 rounded-md bg-amber-500/15 text-amber-500 text-[11px] font-mono font-bold inline-flex items-center gap-1">
                <KeyRound className="w-3.5 h-3.5" />
                <span>
                  {status?.userTokenConfigured
                    ? 'User Token Active · Add QUICKET_API_KEY'
                    : 'Configure Secrets on Server'}
                </span>
              </span>
            )}
          </div>
          <p className={`text-xs ${mutedClass}`}>
            Uses your server-stored <code className="font-mono">QUICKET_USER_TOKEN</code> header securely without exposing credentials in the browser to load events, guests, orders, check-ins, and promo codes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loadingProfile || !status?.ready}
            onClick={() => void handleLoadMyQuicketAccount()}
            className="px-4 py-2 rounded-xl bg-[#F6A623] hover:bg-[#e09519] text-black text-xs font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-45 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingProfile ? 'animate-spin' : ''}`} />
            <span>{loadingProfile ? 'Syncing Quicket...' : 'Load My Quicket Account & Events'}</span>
          </button>
        </div>
      </div>

      {quicketProfile && (
        <div className={`p-3.5 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs ${subSurfaceClass}`}>
          <div className="flex items-center gap-2 font-mono">
            <UserCheck className="w-4 h-4 text-emerald-500" />
            <span>
              Signed-in Quicket Account:{' '}
              <strong>
                {String(
                  quicketProfile.Name ||
                    quicketProfile.name ||
                    quicketProfile.FirstName ||
                    quicketProfile.Email ||
                    quicketProfile.email ||
                    'Verified Quicket Organizer'
                )}
              </strong>
            </span>
          </div>
          <span className={`text-[11px] font-mono ${mutedClass}`}>
            Gateway: {status?.baseUrl || 'https://api.quicket.co.za'}
          </span>
        </div>
      )}

      {errorBanner && (
        <div className={`p-3.5 rounded-xl text-xs flex items-start gap-2.5 ${
          isDarkTheme ? 'bg-red-500/15 ring-1 ring-red-500/30 text-red-300' : 'bg-red-50 ring-1 ring-red-300 text-red-900'
        }`}>
          <AlertCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <span className="font-semibold block">{errorBanner}</span>
            {errorBanner.toLowerCase().includes('cloudflare') && (
              <span className="block opacity-80 text-[11px]">
                All server routes correctly inject your <code className="font-mono">QUICKET_USER_TOKEN</code> header, but Quicket&apos;s Cloudflare edge returned a challenge for this server&apos;s IP. You can route through an authorized proxy by setting <code className="font-mono">QUICKET_BASE_URL</code> in Settings &gt; Secrets.
              </span>
            )}
          </div>
        </div>
      )}

      {/* Search Public Quicket Events OR Inspect Specific Event ID */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <form onSubmit={handleSearchPublicEvents} className="lg:col-span-6 flex gap-2">
          <div className="relative flex-1">
            <Search className={`w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 ${mutedClass}`} />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search Quicket public catalog..."
              className={`w-full pl-9 pr-3 py-2.5 rounded-xl text-xs focus:outline-none ${inputClass}`}
            />
          </div>
          <button
            type="submit"
            disabled={loadingEvents || !status?.configured}
            className={`px-4 py-2.5 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-45 whitespace-nowrap ${
              isDarkTheme ? 'bg-white/10 hover:bg-white/20 text-white' : 'bg-neutral-100 hover:bg-neutral-200 text-black'
            }`}
          >
            Search
          </button>
        </form>

        <div className="lg:col-span-6 flex gap-2">
          <input
            type="text"
            value={manualEventId}
            onChange={e => setManualEventId(e.target.value)}
            placeholder="Enter Quicket numeric Event ID (e.g. 256142)..."
            className={`flex-1 px-3.5 py-2.5 rounded-xl text-xs font-mono focus:outline-none ${inputClass}`}
          />
          <button
            type="button"
            disabled={loadingService || !status?.ready}
            onClick={() => void handleInspectEventById()}
            className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-bold cursor-pointer disabled:opacity-45 whitespace-nowrap"
          >
            {loadingService ? 'Fetching...' : 'Sync Event Data'}
          </button>
        </div>
      </div>

      {/* Quicket Events List */}
      {quicketEvents.length > 0 && (
        <div className="space-y-2.5">
          <h4 className={`text-[11px] font-mono uppercase tracking-wider ${mutedClass}`}>
            Quicket Events ({quicketEvents.length})
          </h4>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {quicketEvents.map(ev => (
              <div
                key={ev.id}
                className={`p-4 rounded-xl flex flex-col justify-between gap-3 ${subSurfaceClass}`}
              >
                <div className="space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <h5 className="text-sm font-bold leading-snug">{ev.title}</h5>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-black/20 shrink-0">
                      #{ev.id}
                    </span>
                  </div>
                  <p className={`text-xs ${mutedClass}`}>
                    {ev.venueName} · {ev.city} · {new Date(ev.startDate).toLocaleDateString()}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedEventId(ev.id);
                      setManualEventId(ev.id);
                      void handleInspectEventById();
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                      isDarkTheme ? 'bg-white/10 hover:bg-white/20 text-white' : 'bg-white ring-1 ring-black/10 text-black'
                    }`}
                  >
                    Guests &amp; Orders
                  </button>
                  <button
                    type="button"
                    disabled={importingEventId === ev.id}
                    onClick={() => void handleImportEventToNexora(ev)}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{importingEventId === ev.id ? 'Importing...' : 'Import to NEXORA'}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Event Service Tabs: Guests & Check-In | Orders | Discount Codes */}
      {(selectedEventId || manualEventId.trim()) && (
        <div className="pt-2 space-y-4">
          <div className="flex flex-wrap items-center gap-2 border-b border-inherit pb-3">
            {[
              { id: 'guests', label: `Guests & Gate Check-In (${guests.length})`, icon: Users },
              { id: 'orders', label: `Orders (${orders.length})`, icon: ShoppingBag },
              { id: 'discounts', label: 'Create Discount Code', icon: Tag },
            ].map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveServiceTab(tab.id as any)}
                className={`px-3.5 py-2 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  activeServiceTab === tab.id
                    ? 'bg-[#F6A623] text-black'
                    : isDarkTheme
                      ? 'bg-[#1F2937] text-[#9CA3AF] hover:text-white'
                      : 'bg-neutral-100 text-neutral-700 hover:text-black'
                }`}
              >
                <tab.icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          {activeServiceTab === 'guests' && (
            <div className="space-y-2">
              {guests.length === 0 ? (
                <div className={`p-6 rounded-xl text-center text-xs font-mono ${subSurfaceClass} ${mutedClass}`}>
                  Click &quot;Sync Event Data&quot; with a numeric Quicket Event ID to pull guest tickets via your server User Token.
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {guests.map(g => (
                    <div
                      key={g.id}
                      className={`p-3 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs ${subSurfaceClass}`}
                    >
                      <div className="min-w-0">
                        <p className="font-bold truncate">{g.name}</p>
                        <p className={`text-[11px] font-mono truncate ${mutedClass}`}>
                          {g.email || 'No email'} · {g.ticketType} · Code: {g.barcode}
                        </p>
                      </div>
                      {g.checkedIn ? (
                        <span className="text-[11px] font-mono font-bold text-emerald-500 inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Checked In</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={checkingInTicket === g.id}
                          onClick={() => void handleQuicketCheckIn(g)}
                          className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs cursor-pointer disabled:opacity-50"
                        >
                          {checkingInTicket === g.id ? 'Checking In...' : 'Check In on Quicket'}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeServiceTab === 'orders' && (
            <div className="space-y-2">
              {orders.length === 0 ? (
                <div className={`p-6 rounded-xl text-center text-xs font-mono ${subSurfaceClass} ${mutedClass}`}>
                  No Quicket orders loaded for Event #{selectedEventId || manualEventId} yet.
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {orders.map(o => (
                    <div
                      key={o.id}
                      className={`p-3 rounded-xl flex items-center justify-between gap-3 text-xs ${subSurfaceClass}`}
                    >
                      <div className="min-w-0">
                        <p className="font-bold truncate">
                          {o.buyerName} · <span className="font-mono">{o.reference}</span>
                        </p>
                        <p className={`text-[11px] font-mono ${mutedClass}`}>
                          {o.buyerEmail} · {o.ticketCount} ticket(s) · {o.status.toUpperCase()}
                        </p>
                      </div>
                      <span className="font-mono font-bold tabular-nums text-emerald-500 shrink-0">
                        {o.currency} {o.amountMajor.toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeServiceTab === 'discounts' && (
            <form onSubmit={handleCreateDiscount} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
              <div>
                <label className={`text-[10px] font-mono uppercase block mb-1 ${mutedClass}`}>
                  Promo Code *
                </label>
                <input
                  type="text"
                  required
                  value={discountCode}
                  onChange={e => setDiscountCode(e.target.value.toUpperCase())}
                  placeholder="NEXORA20"
                  className={`w-full px-3 py-2 rounded-xl text-xs font-mono uppercase focus:outline-none ${inputClass}`}
                />
              </div>
              <div>
                <label className={`text-[10px] font-mono uppercase block mb-1 ${mutedClass}`}>
                  Discount % *
                </label>
                <input
                  type="number"
                  min="1"
                  max="100"
                  required
                  value={discountPercent}
                  onChange={e => setDiscountPercent(e.target.value)}
                  className={`w-full px-3 py-2 rounded-xl text-xs font-mono focus:outline-none ${inputClass}`}
                />
              </div>
              <div>
                <label className={`text-[10px] font-mono uppercase block mb-1 ${mutedClass}`}>
                  Max Uses
                </label>
                <input
                  type="number"
                  min="1"
                  value={discountMaxUses}
                  onChange={e => setDiscountMaxUses(e.target.value)}
                  className={`w-full px-3 py-2 rounded-xl text-xs font-mono focus:outline-none ${inputClass}`}
                />
              </div>
              <button
                type="submit"
                disabled={creatingDiscount || !status?.ready}
                className="px-4 py-2 rounded-xl bg-[#F6A623] hover:bg-[#e09519] text-black text-xs font-bold cursor-pointer disabled:opacity-45 whitespace-nowrap"
              >
                {creatingDiscount ? 'Publishing...' : 'Publish to Quicket'}
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
};
