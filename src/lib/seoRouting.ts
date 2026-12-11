import { Event } from '../types';

export type PlatformView =
  | 'marketplace'
  | 'organizer'
  | 'scanner'
  | 'admin'
  | 'terms'
  | 'privacy'
  | 'security'
  | 'event'
  | 'checkout'
  | 'wallet'
  | 'auth';

export interface ParsedRouteState {
  view: PlatformView;
  event: Event | null;
  normalizedPath: string;
}

const SIMPLE_VIEW_PATHS: Record<string, PlatformView> = {
  '/': 'marketplace',
  '/marketplace': 'marketplace',
  '/home': 'marketplace',
  '/organizer': 'organizer',
  '/scanner': 'scanner',
  '/admin': 'admin',
  '/wallet': 'wallet',
  '/tickets': 'wallet',
  '/auth': 'auth',
  '/login': 'auth',
  '/signup': 'auth',
  '/signin': 'auth',
  '/terms': 'terms',
  '/legal/terms': 'terms',
  '/privacy': 'privacy',
  '/legal/privacy': 'privacy',
  '/security': 'security',
  '/legal/security': 'security',
};

const CANONICAL_VIEW_PATHS: Record<Exclude<PlatformView, 'event' | 'checkout'>, string> = {
  marketplace: '/',
  organizer: '/organizer',
  scanner: '/scanner',
  admin: '/admin',
  wallet: '/wallet',
  auth: '/auth',
  terms: '/terms',
  privacy: '/privacy',
  security: '/security',
};

export function normalizePathname(rawPathname: string): string {
  const collapsed = (rawPathname || '/').replace(/\/{2,}/g, '/');
  if (collapsed.length > 1 && collapsed.endsWith('/')) {
    return collapsed.slice(0, -1);
  }
  return collapsed || '/';
}

export function resolveEventSlug(event: Event): string {
  const candidate = (event.slug || event.id || '').trim();
  return candidate.replace(/[^a-zA-Z0-9_-]/g, '-');
}

export function buildPathForView(
  view: PlatformView,
  inspectEvent: Event | null,
  checkoutEvent: Event | null
): string {
  if (view === 'event' && inspectEvent) {
    return `/events/${encodeURIComponent(resolveEventSlug(inspectEvent))}`;
  }
  if (view === 'checkout') {
    const targetEvt = checkoutEvent || inspectEvent;
    return targetEvt ? `/events/${encodeURIComponent(resolveEventSlug(targetEvt))}/checkout` : '/checkout';
  }
  if (view === 'event') {
    return '/';
  }
  return CANONICAL_VIEW_PATHS[view];
}

export function parsePlatformLocation(
  rawPathname: string,
  rawSearch: string,
  events: Event[],
  hasCheckoutItems = false
): ParsedRouteState {
  const pathname = normalizePathname(rawPathname);
  const params = new URLSearchParams(rawSearch || '');
  const queryEventRef = (params.get('event') || '').trim();

  if (queryEventRef && !params.get('claimToken')) {
    const matched = events.find(
      (e) => e.id === queryEventRef || e.slug === queryEventRef
    );
    if (matched) {
      return {
        view: 'event',
        event: matched,
        normalizedPath: `/events/${encodeURIComponent(resolveEventSlug(matched))}`,
      };
    }
  }

  const hasStripeReturn = Boolean(params.get('session_id') && params.get('ref'));
  const allowCheckout = hasCheckoutItems || hasStripeReturn;

  const checkoutMatch = pathname.match(/^\/events?\/([^/]+)\/checkout$/i);
  if (checkoutMatch) {
    const ref = decodeURIComponent(checkoutMatch[1]);
    const matched = events.find((e) => e.id === ref || e.slug === ref) || null;
    if (matched) {
      return {
        view: allowCheckout ? 'checkout' : 'event',
        event: matched,
        normalizedPath: allowCheckout
          ? `/events/${encodeURIComponent(resolveEventSlug(matched))}/checkout`
          : `/events/${encodeURIComponent(resolveEventSlug(matched))}`,
      };
    }
    return { view: 'marketplace', event: null, normalizedPath: '/' };
  }

  const eventMatch = pathname.match(/^\/events?\/([^/]+)$/i);
  if (eventMatch) {
    const ref = decodeURIComponent(eventMatch[1]);
    const matched = events.find((e) => e.id === ref || e.slug === ref) || null;
    if (matched) {
      return {
        view: 'event',
        event: matched,
        normalizedPath: `/events/${encodeURIComponent(resolveEventSlug(matched))}`,
      };
    }
    return { view: 'marketplace', event: null, normalizedPath: '/' };
  }

  if (pathname === '/checkout') {
    return allowCheckout
      ? { view: 'checkout', event: null, normalizedPath: '/checkout' }
      : { view: 'marketplace', event: null, normalizedPath: '/' };
  }

  const directView = SIMPLE_VIEW_PATHS[pathname.toLowerCase()];
  if (directView) {
    return {
      view: directView,
      event: null,
      normalizedPath: CANONICAL_VIEW_PATHS[directView as Exclude<PlatformView, 'event' | 'checkout'>] || '/',
    };
  }

  return { view: 'marketplace', event: null, normalizedPath: '/' };
}

function setMetaContent(selector: string, content: string): void {
  const el = document.querySelector(selector);
  if (el) {
    el.setAttribute('content', content);
  }
}

function setLinkHref(selector: string, href: string): void {
  const el = document.querySelector(selector);
  if (el) {
    el.setAttribute('href', href);
  }
}

function upsertJsonLdScript(id: string, data: Record<string, unknown>): void {
  let script = document.getElementById(id) as HTMLScriptElement | null;
  if (!script) {
    script = document.createElement('script');
    script.id = id;
    script.type = 'application/ld+json';
    document.head.appendChild(script);
  }
  script.textContent = JSON.stringify(data).replace(/</g, '\\u003c');
}

function buildEventSchemaNode(event: Event, origin: string) {
  const canonical = `${origin}/events/${encodeURIComponent(resolveEventSlug(event))}`;
  const offers = event.tickets.map((tier) => ({
    '@type': 'Offer',
    name: tier.name,
    url: canonical,
    price: (tier.priceMinor / 100).toFixed(2),
    priceCurrency: tier.currency || event.currency || 'ZAR',
    availability:
      tier.remaining <= 0 || tier.status === 'sold_out'
        ? 'https://schema.org/SoldOut'
        : 'https://schema.org/InStock',
    validFrom: event.startDate,
  }));

  const location =
    event.format === 'online'
      ? {
          '@type': 'VirtualLocation',
          url: canonical,
          name: event.venue?.name || 'Online Live Stream',
        }
      : {
          '@type': 'Place',
          name: event.venue?.name || event.title,
          address: {
            '@type': 'PostalAddress',
            streetAddress: event.venue?.address || '',
            addressLocality: event.venue?.city || '',
            postalCode: event.venue?.postalCode || '',
            addressCountry: event.venue?.country || '',
          },
          ...(event.venue?.coordinates
            ? {
                geo: {
                  '@type': 'GeoCoordinates',
                  latitude: event.venue.coordinates.lat,
                  longitude: event.venue.coordinates.lng,
                },
              }
            : {}),
        };

  return {
    '@type': 'Event',
    name: event.title,
    description: event.shortSummary || event.description.slice(0, 220),
    url: canonical,
    startDate: event.startDate,
    endDate: event.endDate,
    eventStatus:
      event.status === 'cancelled'
        ? 'https://schema.org/EventCancelled'
        : 'https://schema.org/EventScheduled',
    eventAttendanceMode:
      event.format === 'online'
        ? 'https://schema.org/OnlineEventAttendanceMode'
        : event.format === 'hybrid'
          ? 'https://schema.org/MixedEventAttendanceMode'
          : 'https://schema.org/OfflineEventAttendanceMode',
    location,
    organizer: {
      '@type': 'Organization',
      name: event.organizer?.name || 'NEXORA Organizer',
      url: origin,
    },
    ...(offers.length > 0 ? { offers } : {}),
  };
}

const MARKETPLACE_FAQS = [
  {
    q: 'How does instant payout and organizer settlement work across borders?',
    a: 'NEXORA connects directly to pan-African acquiring rails. Ticket funds clear transparently in real time in your Event Wallet with zero hidden currency markups, allowing instant withdrawals to your South African, Kenyan, Nigerian, Rwandan, or international corporate bank accounts.',
  },
  {
    q: 'How does gate check-in work if internet connectivity drops?',
    a: 'The Guest Ticket Scanner engine features robust edge-caching. Gate attendants download the encrypted attendee manifest before doors open. Scans continue optical verification offline using cryptographic tokens, preventing ticket duplication.',
  },
  {
    q: 'Which payment methods are natively supported?',
    a: 'Attendees can pay globally using Stripe (international Visa, Mastercard, AMEX, Apple Pay, and Google Pay) with 3D-Secure verification.',
  },
  {
    q: 'Can we configure tiered ticket releases and strict venue capacity caps?',
    a: 'Yes. Through the 9-stage Event Studio, you can define Early Bird, First Release, Second Release, VIP, and Backstage tiers with automated launch schedules and inventory caps.',
  },
  {
    q: 'How do refunds, ticket cancellations, and transfers work?',
    a: 'Organizers can set granular event-level refund policies (Strict 24h, Flexible 7-Day, or No Refunds). When an attendee requests a transfer, the platform burns the existing cryptographic token and reissues a fresh, signed pass to the recipient.',
  },
];

export function applyDynamicDocumentSeo(params: {
  view: PlatformView;
  inspectEvent: Event | null;
  checkoutEvent: Event | null;
  events: Event[];
  origin: string;
}): void {
  if (typeof document === 'undefined') return;
  const { view, inspectEvent, checkoutEvent, events, origin } = params;

  const isPublicIndexable =
    view === 'marketplace' ||
    view === 'event' ||
    view === 'terms' ||
    view === 'privacy' ||
    view === 'security';

  const canonicalPath = buildPathForView(view, inspectEvent, checkoutEvent);
  const canonicalUrl = `${origin}${canonicalPath}`;

  let title = 'NEXORA — Event Commerce Platform';
  let description =
    'Africa-first, globally scalable event discovery, booking, ticketing, and organizer management platform.';
  let ogType = 'website';

  if (view === 'event' && inspectEvent) {
    title = `${inspectEvent.title} | Tickets & Event Info — NEXORA`;
    description = `${inspectEvent.shortSummary || inspectEvent.title} at ${inspectEvent.venue?.name}, ${inspectEvent.venue?.city}. Book verified tickets cleanly on NEXORA.`.slice(
      0,
      158
    );
    ogType = 'event';
  } else if (view === 'terms') {
    title = 'Terms of Service — NEXORA Event Commerce Platform';
    description =
      'Review NEXORA platform terms of service, ticketing rules, organizer payout terms, and attendee protections.';
  } else if (view === 'privacy') {
    title = 'Privacy Policy (POPIA & GDPR) — NEXORA';
    description =
      'Learn how NEXORA protects attendee and organizer privacy under POPIA, GDPR, and pan-African data protection standards.';
  } else if (view === 'security') {
    title = 'Platform Security & Cryptographic Ticketing — NEXORA';
    description =
      'Explore NEXORA anti-passback QR verification, double-entry ledger clearing, HMAC token security, and Web3 ticket tokenization.';
  }

  document.title = title;
  setMetaContent('meta[name="description"]', description);
  setMetaContent('meta[property="og:title"]', title);
  setMetaContent('meta[property="og:description"]', description);
  setMetaContent('meta[property="og:type"]', ogType);
  setMetaContent('meta[property="og:url"]', canonicalUrl);
  setMetaContent('meta[name="twitter:title"]', title);
  setMetaContent('meta[name="twitter:description"]', description);

  const robotsDirective = isPublicIndexable
    ? 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1'
    : 'noindex, nofollow';
  setMetaContent('meta[name="robots"]', robotsDirective);
  setMetaContent('meta[name="googlebot"]', robotsDirective);

  setLinkHref('link[rel="canonical"]', canonicalUrl);
  setLinkHref('link[rel="alternate"][hreflang="en"]', canonicalUrl);
  setLinkHref('link[rel="alternate"][hreflang="x-default"]', canonicalUrl);

  if (view === 'event' && inspectEvent) {
    upsertJsonLdScript('nexora-dynamic-ldjson', {
      '@context': 'https://schema.org',
      '@graph': [
        buildEventSchemaNode(inspectEvent, origin),
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Marketplace', item: `${origin}/` },
            { '@type': 'ListItem', position: 2, name: inspectEvent.title, item: canonicalUrl },
          ],
        },
      ],
    });
  } else if (view === 'marketplace') {
    const publishedEvents = events.slice(0, 12);
    upsertJsonLdScript('nexora-dynamic-ldjson', {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'CollectionPage',
          name: title,
          url: canonicalUrl,
          description,
        },
        {
          '@type': 'ItemList',
          name: 'Featured African & Global Live Events',
          itemListElement: publishedEvents.map((evt, index) => ({
            '@type': 'ListItem',
            position: index + 1,
            item: buildEventSchemaNode(evt, origin),
          })),
        },
        {
          '@type': 'FAQPage',
          mainEntity: MARKETPLACE_FAQS.map((item) => ({
            '@type': 'Question',
            name: item.q,
            acceptedAnswer: {
              '@type': 'Answer',
              text: item.a,
            },
          })),
        },
      ],
    });
  } else {
    upsertJsonLdScript('nexora-dynamic-ldjson', {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: title,
      url: canonicalUrl,
      description,
    });
  }
}
