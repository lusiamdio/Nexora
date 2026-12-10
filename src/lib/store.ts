import { 
  Event, 
  Order, 
  Ticket, 
  CheckInLog, 
  LedgerEntry, 
  PromoCode, 
  OrganizerProfile, 
  PayoutRequest,
  RefundRequest,
  TeamMember,
  CountryLaunchGate,
  WebhookLog,
  VenueRFP,
  MarketingCampaign,
  PriorityTask,
  ActivityFeedItem,
  AuthUser,
  ThirdPartyIntegration,
  CustomWebhookEndpoint,
  WebhookDeliveryLog,
  PlatformCircuitBreakers,
  PlatformSettings,
  SuperAdminAuditEntry,
  WaitlistEntry,
  CommunityHighlight,
  CashlessWristband,
  CreditTokenTier,
  CreditTokenTxType,
  CreditTokenWallet,
  CreditTokenTransaction,
  CreditTokenVoucher
} from '../types';
import { getEventEftSettlementInfo } from './eftSettlement';

import heroFestivalImg from '../assets/images/hero_afro_festival_1791591623547.jpg';
import techSummitImg from '../assets/images/event_tech_summit_1791591635169.jpg';
import culinaryWineImg from '../assets/images/event_culinary_wine_1791591643928.jpg';
import artExhibitImg from '../assets/images/event_art_exhibit_1791591654774.jpg';
import festivalGuideImg from '../assets/images/festival-guide-1920x1080-1.jpg';
import rockingDaisiesImg from '../assets/images/Rocking-the-Daisies-558x400.jpg';
import capeTownEtcImg from '../assets/images/CapeTownETC_1280x720-1024x576.png';
import tourCrowdImg from '../assets/images/S003_Tour_SC_6604.jpg';
import unsplashAudienceImg from '../assets/images/unsplash-image-uf2nnANWa8Q.webp';

import {
  safeJsonParse,
  generateUniqueId,
  generateOrderReference,
  generateTransactionReference,
  generateTicketCode,
  generateTicketToken,
  generateClaimToken,
  generateHmacFingerprint,
  generateRandomDigits,
  isValidEmail,
  sanitizeText,
  isSafeHttpsUrl,
} from './security';
import { tokenizationService } from './TokenizationService';
import {
  createOrderInSupabase,
  finalizeOrderPaymentInSupabase,
  fetchOrdersAndTicketsFromSupabase,
  transferTicketInSupabase,
  checkInTicketInSupabase,
  fetchEventsFromSupabase,
  fetchOrganizerProfilesFromSupabase,
  ensureOrganizerProfileInSupabase,
  updateOrganizerProfileInSupabase,
  publishEventInSupabase,
  updateEventInSupabase,
  deleteEventInSupabase,
  isSupabaseConfigured,
  isValidUuid,
} from './supabase';

const STORAGE_KEY_PREFIX = 'nexora_db_v6_';

const SHOWCASE_EVENT_IDS = new Set([
  'evt-cape-town-vibes-2026',
  'evt-africa-tech-summit-2026',
  'evt-lagos-gastronomy-2026',
  'evt-joburg-art-biennale-2026',
  'evt-kirstenbosch-amapiano-gala-2026',
]);

function loadFromStorage<T>(key: string, defaultValue: T): T {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PREFIX + key);
    if (!raw) return defaultValue;
    return safeJsonParse<T>(raw, defaultValue);
  } catch {
    return defaultValue;
  }
}

function saveToStorage<T>(key: string, data: T): void {
  try {
    localStorage.setItem(STORAGE_KEY_PREFIX + key, JSON.stringify(data));
  } catch (err) {
    console.error('Storage error for', key, err);
  }
}

const INITIAL_ORGANIZERS: OrganizerProfile[] = [];

const INITIAL_EVENTS: Event[] = [
  {
    id: 'evt-cape-town-vibes-2026',
    slug: 'cape-town-vibes-festival-2026',
    title: 'Cape Town Vibes Festival 2026',
    category: 'Concerts & Music',
    format: 'in_person',
    description: `Cape Town Vibes returns for its flagship spring edition at the iconic Green Point Track, framed by the majestic silhouette of Table Mountain.\n\nExperience two stages of cutting-edge Amapiano, Afro House, Neo-Soul, and live brass bands with international headline acts and premier South African talent. Featuring artisanal food markets, craft cocktail gardens, and interactive creative installations.`,
    shortSummary: 'The premier open-air festival celebrating African electronic and live music under Table Mountain.',
    coverImage: heroFestivalImg,
    gallery: [heroFestivalImg, artExhibitImg],
    startDate: '2026-11-14T14:00:00Z',
    endDate: '2026-11-15T02:00:00Z',
    timezone: 'Africa/Johannesburg',
    venue: {
      name: 'Green Point Amphitheatre & Track',
      address: '11 Fritz Sonnenberg Road, Green Point',
      city: 'Cape Town',
      country: 'South Africa',
      postalCode: '8051',
      coordinates: { lat: -33.9056, lng: 18.4116 },
    },
    organizer: {
      id: 'org-cape-vibes',
      name: 'Cape Town Vibes Live Ltd',
      verified: true,
      rating: 4.9,
      bio: 'Leading premier live music and festival curator in Southern Africa.',
    },
    tickets: [
      {
        id: 'tier-ct-early',
        eventId: 'evt-cape-town-vibes-2026',
        name: 'General Admission — Phase 1',
        description: 'Full festival access to Main Stage and Beats Garden. Cashless wristband included.',
        priceMinor: 35000, // R350.00
        currency: 'ZAR',
        capacity: 1500,
        remaining: 342,
        minPerOrder: 1,
        maxPerOrder: 6,
        salesStart: '2026-08-01T00:00:00Z',
        salesEnd: '2026-11-14T12:00:00Z',
        status: 'active',
      },
      {
        id: 'tier-ct-vip',
        eventId: 'evt-cape-town-vibes-2026',
        name: 'VIP Terrace Deck',
        description: 'Elevated viewing deck, private lounge bar, dedicated express gate entry, and luxury restrooms.',
        priceMinor: 85000, // R850.00
        currency: 'ZAR',
        capacity: 350,
        remaining: 68,
        minPerOrder: 1,
        maxPerOrder: 4,
        salesStart: '2026-08-01T00:00:00Z',
        salesEnd: '2026-11-14T12:00:00Z',
        status: 'active',
      },
      {
        id: 'tier-ct-backstage',
        eventId: 'evt-cape-town-vibes-2026',
        name: 'Backstage Artist Lounge',
        description: 'Exclusive backstage pass, complimentary gourmet food station, and artist hospitality lounge access.',
        priceMinor: 175000, // R1,750.00
        currency: 'ZAR',
        capacity: 50,
        remaining: 7,
        minPerOrder: 1,
        maxPerOrder: 2,
        salesStart: '2026-08-01T00:00:00Z',
        salesEnd: '2026-11-14T12:00:00Z',
        status: 'active',
      },
    ],
    status: 'published',
    featured: true,
    ageRestriction: '18+ ID required at gate',
    refundPolicy: 'Full refund available up to 7 days before the event. Booking fee is non-refundable.',
    tags: ['Amapiano', 'Live Music', 'Outdoor', 'Cape Town', 'Afro House'],
    currency: 'ZAR',
    minPriceMinor: 35000,
    agenda: [
      { time: '14:00', title: 'Gates Open & Sunken Garden Acoustic Sessions', stage: 'Stage B (Garden)' },
      { time: '16:30', title: 'Sunset Deep House Showcase', stage: 'Main Stage' },
      { time: '19:00', title: 'Mainstage Amapiano Symphony Live', stage: 'Main Stage' },
      { time: '22:00', title: 'International Headline B2B Performance', stage: 'Main Stage' },
      { time: '01:30', title: 'Closing Fireworks & Outro Set', stage: 'Main Stage' },
    ],
    performers: [
      { name: 'Kabza De Small & Friends', role: 'Mainstage Headliner' },
      { name: 'Sio & Sun-El Musician', role: 'Live Vocal Showcase' },
      { name: 'Karyendasoul', role: 'Afro-Tech Masterclass' },
    ],
  },
  {
    id: 'evt-africa-tech-summit-2026',
    slug: 'africa-tech-innovation-summit-nairobi-2026',
    title: 'Africa Tech Innovation Summit 2026',
    category: 'Tech & Innovation',
    format: 'hybrid',
    description: `The Silicon Savannah welcomes 3,000 global founders, corporate venture leaders, and engineers to Nairobi for the 8th annual Africa Tech Innovation Summit.\n\nKey themes include FinTech infrastructure, Artificial Intelligence for agriculture & health, cross-border African commerce, and venture capital syndicates across Kenya, Nigeria, and South Africa.`,
    shortSummary: 'East Africa’s foremost enterprise technology and investment summit at Radisson Arboretum.',
    coverImage: techSummitImg,
    gallery: [techSummitImg],
    startDate: '2026-10-22T08:00:00Z',
    endDate: '2026-10-24T18:00:00Z',
    timezone: 'Africa/Nairobi',
    venue: {
      name: 'Radisson Blu & Arboretum Convention Center',
      address: 'Elgon Road, Upper Hill',
      city: 'Nairobi',
      country: 'Kenya',
      coordinates: { lat: -1.2991, lng: 36.8182 },
    },
    virtualUrl: 'https://stream.nexora.events/nairobi-tech-summit-2026',
    organizer: {
      id: 'org-tech-africa',
      name: 'Africa Tech Vanguard',
      verified: true,
      rating: 4.8,
      bio: 'Premier technology convening platform bridging African tech to global capital.',
    },
    tickets: [
      {
        id: 'tier-ke-standard',
        eventId: 'evt-africa-tech-summit-2026',
        name: 'Delegate Pass (In-Person)',
        description: 'Access to 3-day keynotes, expo hall, startup demo day, and networking lunches.',
        priceMinor: 1500000,
        currency: 'KES',
        capacity: 1200,
        remaining: 410,
        minPerOrder: 1,
        maxPerOrder: 10,
        salesStart: '2026-07-01T00:00:00Z',
        salesEnd: '2026-10-22T08:00:00Z',
        status: 'active',
      },
      {
        id: 'tier-ke-investor',
        eventId: 'evt-africa-tech-summit-2026',
        name: 'Investor & VIP Pass',
        description: 'Exclusive 1-on-1 founder deal lounge, closed-door LP/GP breakfast, and gala dinner.',
        priceMinor: 4500000,
        currency: 'KES',
        capacity: 250,
        remaining: 43,
        minPerOrder: 1,
        maxPerOrder: 5,
        salesStart: '2026-07-01T00:00:00Z',
        salesEnd: '2026-10-22T08:00:00Z',
        status: 'active',
      },
      {
        id: 'tier-ke-virtual',
        eventId: 'evt-africa-tech-summit-2026',
        name: 'Virtual Global Pass',
        description: 'Live interactive streaming of all stages, digital slide deck downloads, and online chat.',
        priceMinor: 350000,
        currency: 'KES',
        capacity: 5000,
        remaining: 3820,
        minPerOrder: 1,
        maxPerOrder: 10,
        salesStart: '2026-07-01T00:00:00Z',
        salesEnd: '2026-10-24T12:00:00Z',
        status: 'active',
      },
    ],
    status: 'published',
    featured: true,
    ageRestriction: 'Professional conference. All attendees welcome.',
    refundPolicy: 'Refunds permitted up to 14 days prior to conference opening.',
    tags: ['Tech', 'Venture Capital', 'Cloud', 'Fintech', 'Nairobi'],
    currency: 'KES',
    minPriceMinor: 350000,
    agenda: [
      { time: '08:30', title: 'Registration & Barista Networking', speaker: 'Welcome Desk', stage: 'Plenary A' },
      { time: '09:30', title: 'Keynote: Africa’s Digital Sovereign Infrastructure', speaker: 'Amina Mohamed', stage: 'Plenary A' },
      { time: '11:15', title: 'Cross-Border Real-Time Settlement Panel', speaker: 'Fintech Leaders', stage: 'Hall 2' },
      { time: '14:00', title: 'Pitch Arena: Top 15 Seed Startups', speaker: 'Founders', stage: 'Pitch Stage' },
    ],
  },
  {
    id: 'evt-lagos-gastronomy-2026',
    slug: 'lagos-epicurean-wine-pairing-soiree-2026',
    title: 'Lagos Waterfront Gastronomy & Wine Soirée',
    category: 'Food & Wine',
    format: 'in_person',
    description: `An unforgettable evening celebrating contemporary West African Haute Cuisine paired with award-winning wines on the Victoria Island waterfront.`,
    shortSummary: '7-course Pan-African fine dining tasting experience over Victoria Island lagoon.',
    coverImage: culinaryWineImg,
    gallery: [culinaryWineImg],
    startDate: '2026-12-05T18:30:00Z',
    endDate: '2026-12-05T23:30:00Z',
    timezone: 'Africa/Lagos',
    venue: {
      name: 'The Lighthouse Lagoon Terrace',
      address: 'Plot 14B Ozumba Mbadiwe Ave, Victoria Island',
      city: 'Lagos',
      country: 'Nigeria',
      coordinates: { lat: 6.4281, lng: 3.4219 },
    },
    organizer: {
      id: 'org-lagos-epicure',
      name: 'Eko Epicurean Guild',
      verified: true,
      rating: 5.0,
      bio: 'Pioneers of upscale modern African culinary arts and private wine salons.',
    },
    tickets: [
      {
        id: 'tier-ng-single',
        eventId: 'evt-lagos-gastronomy-2026',
        name: 'Single Guest Experience',
        description: 'Full 7-course chef tasting menu, sommelier wine pairing, and welcome champagne.',
        priceMinor: 6500000,
        currency: 'NGN',
        capacity: 120,
        remaining: 28,
        minPerOrder: 1,
        maxPerOrder: 4,
        salesStart: '2026-09-01T00:00:00Z',
        salesEnd: '2026-12-05T14:00:00Z',
        status: 'active',
      },
    ],
    status: 'published',
    featured: true,
    ageRestriction: '21+ Only. Smart Elegant Dress Code.',
    refundPolicy: 'Non-refundable due to fresh chef preparation. Ticket transfers permitted.',
    tags: ['Fine Dining', 'Wine Tasting', 'Lagos', 'Culinary'],
    currency: 'NGN',
    minPriceMinor: 6500000,
  },
  {
    id: 'evt-joburg-art-biennale-2026',
    slug: 'rosebank-contemporary-african-art-vernissage-2026',
    title: 'Johannesburg Contemporary Art Vernissage',
    category: 'Arts & Culture',
    format: 'in_person',
    description: `Opening vernissage for the 2026 Pan-African Contemporary Art survey in Rosebank.`,
    shortSummary: 'Private gallery opening showcasing monumental contemporary African visual artists.',
    coverImage: artExhibitImg,
    gallery: [artExhibitImg],
    startDate: '2026-11-28T17:00:00Z',
    endDate: '2026-11-28T22:00:00Z',
    timezone: 'Africa/Johannesburg',
    venue: {
      name: 'The Keyes Art Mile Pavilion',
      address: '19 Keyes Avenue, Rosebank',
      city: 'Johannesburg',
      country: 'South Africa',
      postalCode: '2196',
      coordinates: { lat: -26.1482, lng: 28.0384 },
    },
    organizer: {
      id: 'org-joburg-arts',
      name: 'Rosebank Art Pavilion',
      verified: true,
      rating: 4.9,
    },
    tickets: [
      {
        id: 'tier-jb-standard',
        eventId: 'evt-joburg-art-biennale-2026',
        name: 'Opening Night Vernissage Pass',
        description: 'Exhibition entry, curator talk, MCC sparkling wine reception, and catalog.',
        priceMinor: 25000,
        currency: 'ZAR',
        capacity: 400,
        remaining: 112,
        minPerOrder: 1,
        maxPerOrder: 4,
        salesStart: '2026-09-01T00:00:00Z',
        salesEnd: '2026-11-28T16:00:00Z',
        status: 'active',
      },
    ],
    status: 'published',
    featured: true,
    refundPolicy: 'Full refund up to 48 hours prior to exhibition opening.',
    tags: ['Art Gallery', 'Johannesburg', 'Culture'],
    currency: 'ZAR',
    minPriceMinor: 25000,
  },
  {
    id: 'evt-kirstenbosch-amapiano-gala-2026',
    slug: 'kirstenbosch-sunset-amapiano-orchestra-2026',
    title: 'Kirstenbosch Sunset Amapiano Orchestral Gala',
    category: 'Concerts & Music',
    format: 'in_person',
    description: `A sold-out monumental collaboration between the Cape Town Philharmonic Orchestra and premier African electronic producers at the world-famous Kirstenbosch Botanical Gardens.\n\nPerforming reimagined symphonic arrangements of iconic Amapiano compositions at golden hour against the eastern slopes of Table Mountain. Every tier has reached strict venue fire capacity. Join the waitlist to be automatically alerted if production holds or refunded tickets are released.`,
    shortSummary: 'SOLD OUT: 60-piece symphony orchestra meets modern African electronic beats.',
    coverImage: festivalGuideImg,
    gallery: [festivalGuideImg, heroFestivalImg],
    startDate: '2026-11-21T16:00:00Z',
    endDate: '2026-11-21T21:30:00Z',
    timezone: 'Africa/Johannesburg',
    venue: {
      name: 'Kirstenbosch National Botanical Gardens Amphitheatre',
      address: 'Rhodes Drive, Newlands',
      city: 'Cape Town',
      country: 'South Africa',
      postalCode: '7735',
      coordinates: { lat: -33.9875, lng: 18.4326 },
    },
    organizer: {
      id: 'org-cape-vibes',
      name: 'Cape Town Vibes Live Ltd',
      verified: true,
      rating: 5.0,
      bio: 'Leading premier live music and festival curator in Southern Africa.',
    },
    tickets: [
      {
        id: 'tier-kb-lawn',
        eventId: 'evt-kirstenbosch-amapiano-gala-2026',
        name: 'Botanical Lawn General Admission',
        description: 'Open lawn picnic seating with full acoustic amphitheatre sightlines.',
        priceMinor: 48000, // R480.00
        currency: 'ZAR',
        capacity: 2200,
        remaining: 0,
        minPerOrder: 1,
        maxPerOrder: 4,
        salesStart: '2026-07-01T00:00:00Z',
        salesEnd: '2026-11-21T14:00:00Z',
        status: 'sold_out',
      },
      {
        id: 'tier-kb-golden',
        eventId: 'evt-kirstenbosch-amapiano-gala-2026',
        name: 'Golden Circle Terrace & Wine Reserve',
        description: 'Prime front terrace tier, estate wine tasting box, and dedicated gate hospitality lane.',
        priceMinor: 95000, // R950.00
        currency: 'ZAR',
        capacity: 400,
        remaining: 0,
        minPerOrder: 1,
        maxPerOrder: 2,
        salesStart: '2026-07-01T00:00:00Z',
        salesEnd: '2026-11-21T14:00:00Z',
        status: 'sold_out',
      },
    ],
    status: 'published',
    featured: true,
    ageRestriction: 'All ages welcome. Children under 6 free on lap.',
    refundPolicy: 'Non-refundable within 14 days of performance.',
    tags: ['Amapiano', 'Symphony', 'Sold Out', 'Cape Town', 'Outdoor'],
    currency: 'ZAR',
    minPriceMinor: 48000,
    capacityCap: 2600,
  },
];

const INITIAL_WAITLIST_ENTRIES: WaitlistEntry[] = [];

const INITIAL_WRISTBANDS: CashlessWristband[] = [];

const INITIAL_COMMUNITY_HIGHLIGHTS: CommunityHighlight[] = [
  {
    id: 'pulse-1',
    eventId: 'evt-cape-town-vibes-2026',
    eventTitle: 'Cape Town Vibes Festival 2026',
    authorName: 'Nomvula Dlamini',
    authorHandle: '@nomvula_vibes',
    authorAvatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80',
    roleBadge: 'VIP Deck Passholder',
    platform: 'instagram',
    imageUrl: heroFestivalImg,
    aspectRatio: 'portrait',
    quote: 'Unbelievable energy under Table Mountain! Entering with the offline Ed25519 QR pass took literally 2 seconds at Gate 2. Amapiano live symphony is something else. ✨🇿🇦',
    rating: 5,
    likesCount: 184,
    userLiked: true,
    timestamp: '2 hours ago',
    city: 'Cape Town'
  },
  {
    id: 'pulse-2',
    eventId: 'evt-africa-tech-summit-2026',
    eventTitle: 'Africa Tech Innovation Summit 2026',
    authorName: 'Kofi Mensah',
    authorHandle: '@kofi_fintech',
    authorAvatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80',
    roleBadge: 'Keynote Delegate',
    platform: 'x',
    imageUrl: techSummitImg,
    aspectRatio: 'square',
    quote: 'The energy in Nairobi this week is unmatched. Closed two venture syndicate talks before lunch. Seamless badge check-in with NFC tap on my phone.',
    rating: 5,
    likesCount: 98,
    userLiked: false,
    timestamp: '5 hours ago',
    city: 'Nairobi'
  },
  {
    id: 'pulse-3',
    eventId: 'evt-lagos-gastronomy-2026',
    eventTitle: 'Lagos Waterfront Gastronomy & Wine Soirée',
    authorName: 'Amina Bello',
    authorHandle: '@amina_eats',
    authorAvatar: 'https://images.unsplash.com/photo-1517841905240-472988babdf9?w=150&auto=format&fit=crop&q=80',
    roleBadge: "Chef's Table Guest",
    platform: 'instagram',
    imageUrl: culinaryWineImg,
    aspectRatio: 'tall',
    quote: '7-course tasting on the Victoria Island lagoon. The suya-crusted wagyu paired with Stellenbosch Pinotage was pure poetry. Flawless ticketing experience!',
    rating: 5,
    likesCount: 245,
    userLiked: false,
    timestamp: 'Yesterday',
    city: 'Lagos'
  },
  {
    id: 'pulse-4',
    eventId: 'evt-joburg-art-biennale-2026',
    eventTitle: 'Johannesburg Contemporary Art Vernissage',
    authorName: 'Lerato Khumalo',
    authorHandle: '@lerato_contemporary',
    authorAvatar: 'https://images.unsplash.com/photo-1524504388940-b1c1722653e1?w=150&auto=format&fit=crop&q=80',
    roleBadge: 'Art Collector Pass',
    platform: 'instagram',
    imageUrl: artExhibitImg,
    aspectRatio: 'square',
    quote: 'Keyes Art Mile alive with Pan-African visionaries. Curators gave an intimate walkthrough before doors opened. Super proud of Southern African talent!',
    rating: 5,
    likesCount: 76,
    userLiked: false,
    timestamp: '1 day ago',
    city: 'Johannesburg'
  },
  {
    id: 'pulse-5',
    eventId: 'evt-kirstenbosch-amapiano-gala-2026',
    eventTitle: 'Kirstenbosch Sunset Amapiano Gala',
    authorName: 'Tariq Ben-Youssef',
    authorHandle: '@tariq_tunes',
    authorAvatar: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=150&auto=format&fit=crop&q=80',
    roleBadge: 'Waitlist Wave 1 Claimed',
    platform: 'tiktok',
    imageUrl: festivalGuideImg,
    aspectRatio: 'tall',
    quote: 'I was #12 on the Nexora waitlist when extra tickets dropped at 10am. Got instant alert and secured two front-row passes. Best night of 2026!',
    rating: 5,
    likesCount: 312,
    userLiked: true,
    timestamp: '2 days ago',
    city: 'Cape Town'
  },
  {
    id: 'pulse-6',
    eventId: 'evt-cape-town-vibes-2026',
    eventTitle: 'Cape Town Vibes Festival 2026',
    authorName: 'Zanele Sithole',
    authorHandle: '@zanele_sound',
    authorAvatar: 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=150&auto=format&fit=crop&q=80',
    roleBadge: 'Verified Passholder',
    platform: 'instagram',
    imageUrl: rockingDaisiesImg,
    aspectRatio: 'portrait',
    quote: 'The sound engineering on the Garden Stage was immaculate. Cashless wristband integration worked without a hitch all night long.',
    rating: 5,
    likesCount: 184,
    userLiked: false,
    timestamp: '3 days ago',
    city: 'Cape Town'
  },
  {
    id: 'pulse-7',
    eventId: 'evt-africa-tech-summit-2026',
    eventTitle: 'Africa Tech Innovation Summit 2026',
    authorName: 'David Mwangi',
    authorHandle: '@david_founder',
    authorAvatar: 'https://images.unsplash.com/photo-1492562080023-ab3db95bfbce?w=150&auto=format&fit=crop&q=80',
    roleBadge: 'Founder Pass',
    platform: 'x',
    imageUrl: unsplashAudienceImg,
    aspectRatio: 'square',
    quote: 'Met 40+ founders across East & West Africa. The hybrid livestream also let our London engineering team participate in real-time.',
    rating: 5,
    likesCount: 129,
    userLiked: false,
    timestamp: '3 days ago',
    city: 'Nairobi'
  },
  {
    id: 'pulse-8',
    eventId: 'evt-lagos-gastronomy-2026',
    eventTitle: 'Lagos Waterfront Gastronomy & Wine Soirée',
    authorName: 'Chinedu Okafor',
    authorHandle: '@chinedu_lifestyle',
    authorAvatar: 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?w=150&auto=format&fit=crop&q=80',
    roleBadge: 'VIP Patron',
    platform: 'instagram',
    imageUrl: capeTownEtcImg,
    aspectRatio: 'portrait',
    quote: 'Lagos nightlife perfected. The waterfront terrace views + live saxophone accompaniment created an atmosphere like no other.',
    rating: 5,
    likesCount: 167,
    userLiked: false,
    timestamp: '4 days ago',
    city: 'Lagos'
  }
];

const INITIAL_PROMO_CODES: PromoCode[] = [];

const INITIAL_VENUE_RFPS: VenueRFP[] = [];

const INITIAL_MARKETING_CAMPAIGNS: MarketingCampaign[] = [];

const INITIAL_PRIORITY_TASKS: PriorityTask[] = [];

const INITIAL_ACTIVITY_FEED: ActivityFeedItem[] = [];

const INITIAL_LAUNCH_GATES: CountryLaunchGate[] = [
  {
    countryCode: 'ZA',
    countryName: 'South Africa (Wave 1 — Operational Anchor)',
    flag: 'ZA',
    wave: 1,
    legalEntityApproved: true,
    paymentProviderLive: true,
    settlementCurrencyConfirmed: true,
    compliantFundsFlowModel: true,
    refundProceduresDocumented: true,
    taxInvoicingReviewed: true,
    privacyPOPIAReady: true,
    supportEscalationTested: true,
    e2eTestPassed: true,
    paidSalesAuthorized: true,
  },
  {
    countryCode: 'KE',
    countryName: 'Kenya (Wave 2 — East Africa Hub)',
    flag: 'KE',
    wave: 2,
    legalEntityApproved: true,
    paymentProviderLive: true,
    settlementCurrencyConfirmed: true,
    compliantFundsFlowModel: true,
    refundProceduresDocumented: true,
    taxInvoicingReviewed: true,
    privacyPOPIAReady: true,
    supportEscalationTested: true,
    e2eTestPassed: true,
    paidSalesAuthorized: true,
  },
  {
    countryCode: 'NG',
    countryName: 'Nigeria (Wave 3 — West Africa Expansion)',
    flag: 'NG',
    wave: 3,
    legalEntityApproved: true,
    paymentProviderLive: true,
    settlementCurrencyConfirmed: true,
    compliantFundsFlowModel: true,
    refundProceduresDocumented: true,
    taxInvoicingReviewed: true,
    privacyPOPIAReady: true,
    supportEscalationTested: true,
    e2eTestPassed: true,
    paidSalesAuthorized: true,
  },
  {
    countryCode: 'GH',
    countryName: 'Ghana (Wave 4 — Gold Coast Expansion)',
    flag: 'GH',
    wave: 4,
    legalEntityApproved: true,
    paymentProviderLive: true,
    settlementCurrencyConfirmed: true,
    compliantFundsFlowModel: false,
    refundProceduresDocumented: true,
    taxInvoicingReviewed: false,
    privacyPOPIAReady: true,
    supportEscalationTested: false,
    e2eTestPassed: false,
    paidSalesAuthorized: false,
  },
  {
    countryCode: 'RW',
    countryName: 'Rwanda (Wave 4 — Kigali Innovation Hub)',
    flag: 'RW',
    wave: 4,
    legalEntityApproved: true,
    paymentProviderLive: false,
    settlementCurrencyConfirmed: true,
    compliantFundsFlowModel: false,
    refundProceduresDocumented: false,
    taxInvoicingReviewed: false,
    privacyPOPIAReady: true,
    supportEscalationTested: false,
    e2eTestPassed: false,
    paidSalesAuthorized: false,
  },
];

const INITIAL_THIRD_PARTY_INTEGRATIONS: ThirdPartyIntegration[] = [
  {
    id: 'stripe',
    name: 'Stripe Global Card Payments',
    category: 'payment',
    categoryLabel: 'Payment Gateway',
    iconName: 'credit-card',
    description: 'International card checkout supporting Visa, Mastercard, AMEX, Apple Pay & Google Pay with 3D-Secure verification and Connect payouts.',
    status: 'disconnected',
    badge: 'Global Primary',
    docsUrl: 'https://stripe.com/docs',
    config: { mode: 'sandbox', autoSync: false },
  },
  {
    id: 'mailchimp',
    name: 'Mailchimp Audience Sync',
    category: 'marketing',
    categoryLabel: 'Email & CRM',
    iconName: 'mail',
    description: 'Automatically segment ticket buyers into Mailchimp lists, tag attendees by VIP tier, and trigger post-event drip sequences.',
    status: 'disconnected',
    badge: 'Auto-Sync',
    docsUrl: 'https://mailchimp.com/developer',
    config: { mode: 'sandbox', autoSync: false },
  },
  {
    id: 'klaviyo',
    name: 'Klaviyo Event Marketing',
    category: 'marketing',
    categoryLabel: 'Retention CRM',
    iconName: 'send',
    description: 'Predictive customer analytics, SMS flash drops, dynamic buyer segmentation, and automated personalized ticket promo flows.',
    status: 'disconnected',
    docsUrl: 'https://developers.klaviyo.com',
    config: { mode: 'sandbox', autoSync: false },
  },
  {
    id: 'hubspot',
    name: 'HubSpot Enterprise CRM',
    category: 'marketing',
    categoryLabel: 'B2B CRM',
    iconName: 'users',
    description: 'Enterprise pipeline management for high-net-worth VIPs, corporate brand sponsors, festival vendors, and media delegates.',
    status: 'disconnected',
    docsUrl: 'https://developers.hubspot.com',
    config: { mode: 'sandbox', autoSync: false },
  },
  {
    id: 'meta-pixel',
    name: 'Meta Conversions API & Pixel',
    category: 'marketing',
    categoryLabel: 'Ad Attribution',
    iconName: 'share-2',
    description: 'Server-side tracking for Instagram and Facebook ticket campaigns to bypass ad-blockers and maximize ticket ROAS.',
    status: 'disconnected',
    badge: 'Server-Side CAPI',
    docsUrl: 'https://developers.facebook.com/docs/marketing-api/conversions-api',
    config: { mode: 'sandbox', autoSync: false },
  },
  {
    id: 'ga4',
    name: 'Google Analytics 4 & Tag Manager',
    category: 'marketing',
    categoryLabel: 'Web Analytics',
    iconName: 'activity',
    description: 'Real-time e-commerce revenue attribution, checkout funnel drop-off analysis, and marketing UTM campaign tracking.',
    status: 'disconnected',
    badge: 'Enhanced E-commerce',
    docsUrl: 'https://analytics.google.com',
    config: { mode: 'sandbox', autoSync: false },
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp Business Cloud API',
    category: 'messaging',
    categoryLabel: 'Messaging & Passes',
    iconName: 'message-circle',
    description: 'Instant WhatsApp delivery of PDF tickets with scannable QR passes, automated gate reminder messages, and attendee support.',
    status: 'disconnected',
    badge: 'Instant QR Drops',
    docsUrl: 'https://developers.facebook.com/docs/whatsapp',
    config: { mode: 'sandbox', autoSync: false },
  },
  {
    id: 'twilio',
    name: 'Twilio Programmable SMS',
    category: 'messaging',
    categoryLabel: 'SMS Gateway',
    iconName: 'smartphone',
    description: 'Global SMS fallback dispatch for urgent gate notices, lost ticket recovery, flash parking alerts, and staff security broadcasts.',
    status: 'disconnected',
    badge: 'SMS Fallback',
    docsUrl: 'https://twilio.com/docs',
    config: { mode: 'sandbox', autoSync: false },
  },
  {
    id: 'slack',
    name: 'Slack Gate & VIP Alerts',
    category: 'messaging',
    categoryLabel: 'Team Operations',
    iconName: 'hash',
    description: 'Real-time team notification into #event-operations when high-profile VIPs check in at the gate or hourly ticket milestones are hit.',
    status: 'disconnected',
    badge: 'Ops Channel Sync',
    docsUrl: 'https://api.slack.com',
    config: { mode: 'sandbox', autoSync: false },
  },
  {
    id: 'discord',
    name: 'Discord Community Bot',
    category: 'messaging',
    categoryLabel: 'Community Pass',
    iconName: 'bot',
    description: 'Token-gated role provisioning for music festival and conference communities on Discord upon verified ticket order.',
    status: 'disconnected',
    docsUrl: 'https://discord.com/developers',
    config: { mode: 'sandbox', autoSync: false },
  },
  {
    id: 'zoom',
    name: 'Zoom Webinars & Live Stage',
    category: 'streaming',
    categoryLabel: 'Virtual Stage',
    iconName: 'video',
    description: 'Automatically creates webinar attendee credentials, unique personalized join links, and syncs hybrid conference tracks.',
    status: 'disconnected',
    badge: 'Virtual Stage',
    docsUrl: 'https://marketplace.zoom.us/docs',
    config: { mode: 'sandbox', autoSync: false },
  },
  {
    id: 'youtube-live',
    name: 'YouTube Live & Vimeo OTT',
    category: 'streaming',
    categoryLabel: 'Broadcast Video',
    iconName: 'tv',
    description: 'Secure, unlisted high-definition live stream embedding directly into attendee portal with digital ticket gatekeeper verification.',
    status: 'disconnected',
    docsUrl: 'https://developers.google.com/youtube',
    config: { mode: 'sandbox', autoSync: false },
  },
  {
    id: 'zapier',
    name: 'Zapier Automation Hub',
    category: 'accounting',
    categoryLabel: 'No-Code Automation',
    iconName: 'zap',
    description: 'Connect Nexora to 5,000+ business applications; trigger Google Sheets, Notion databases, Airtable, and Asana on ticket purchase.',
    status: 'disconnected',
    badge: '5,000+ App Bridge',
    docsUrl: 'https://zapier.com/apps/nexora',
    config: { mode: 'sandbox', autoSync: false },
  },
  {
    id: 'quickbooks',
    name: 'QuickBooks Online',
    category: 'accounting',
    categoryLabel: 'Enterprise ERP',
    iconName: 'file-spreadsheet',
    description: 'Automatic synchronization of ticket sales receipts, platform commission expenses, payout reconciliations, and VAT reports.',
    status: 'disconnected',
    docsUrl: 'https://developer.intuit.com',
    config: { mode: 'sandbox', autoSync: false },
  },
  {
    id: 'xero',
    name: 'Xero Cloud Accounting',
    category: 'accounting',
    categoryLabel: 'Cloud Accounting',
    iconName: 'file-text',
    description: 'Automated bank feed reconciliation for multi-currency organizer payouts and tax invoice generation for ticket purchasers.',
    status: 'disconnected',
    badge: 'Bank Feed Sync',
    docsUrl: 'https://developer.xero.com',
    config: { mode: 'sandbox', autoSync: false },
  },
];

const INITIAL_CUSTOM_WEBHOOKS: CustomWebhookEndpoint[] = [];

const INITIAL_WEBHOOK_DELIVERY_LOGS: WebhookDeliveryLog[] = [];

const INITIAL_TEAM_MEMBERS: TeamMember[] = [];

export const INITIAL_PLATFORM_USERS: AuthUser[] = [];

export const INITIAL_SAMPLE_ORDERS: Order[] = [];
export const INITIAL_SAMPLE_TICKETS: Ticket[] = [];
export const INITIAL_SAMPLE_LEDGER: LedgerEntry[] = [];

class NexoraStore {
  private events: Event[] = [];
  private orders: Order[] = [];
  private tickets: Ticket[] = [];
  private checkIns: CheckInLog[] = [];
  private ledger: LedgerEntry[] = [];
  private organizers: OrganizerProfile[] = [];
  private promoCodes: PromoCode[] = [];
  private payouts: PayoutRequest[] = [];
  private refundRequests: RefundRequest[] = [];
  private teamMembers: TeamMember[] = [];
  private launchGates: CountryLaunchGate[] = [];
  private webhookLogs: WebhookLog[] = [];
  private venueRFPs: VenueRFP[] = [];
  private marketingCampaigns: MarketingCampaign[] = [];
  private priorityTasks: PriorityTask[] = [];
  private activityFeed: ActivityFeedItem[] = [];
  private platformUsers: AuthUser[] = [];
  private integrations: Record<string, ThirdPartyIntegration[]> = {};
  private customWebhooks: Record<string, CustomWebhookEndpoint[]> = {};
  private webhookDeliveryLogs: Record<string, WebhookDeliveryLog[]> = {};
  private waitlist: WaitlistEntry[] = [];
  private communityHighlights: CommunityHighlight[] = [];
  private wristbands: CashlessWristband[] = [];
  private creditWallets: CreditTokenWallet[] = [];
  private creditTransactions: CreditTokenTransaction[] = [];
  private creditVouchers: CreditTokenVoucher[] = [];
  private userRole: 'attendee' | 'organizer' | 'scanner' | 'admin' = 'organizer';
  private selectedCurrency = 'ZAR';
  private currentUser: AuthUser | null = null;
  private pendingOrderSyncs = new Map<
    string,
    Promise<{ synced: boolean; supabaseOrderId?: string; error?: string }>
  >();

  constructor() {
    this.init();
  }

  private init() {
    this.events = loadFromStorage('events', INITIAL_EVENTS);
    // Ensure sold out event is included for testing
    if (!this.events.some(e => e.id === 'evt-kirstenbosch-amapiano-gala-2026')) {
      const soldOutEvent = INITIAL_EVENTS.find(e => e.id === 'evt-kirstenbosch-amapiano-gala-2026');
      if (soldOutEvent) {
        this.events = [soldOutEvent, ...this.events];
        saveToStorage('events', this.events);
      }
    }

    this.organizers = loadFromStorage('organizers', []);
    this.promoCodes = loadFromStorage('promos', INITIAL_PROMO_CODES);
    // Purge mock telemetry, demo keys, and transaction data across all previous versions
    if (typeof window !== 'undefined') {
      try {
        if (localStorage.getItem('nexora_zero_baseline_purged_v6') !== 'true') {
          const keysToPurge = [
            'orders', 'tickets', 'ledger', 'webhooks', 'checkins', 'payouts', 'refunds',
            'wristbands', 'waitlist', 'tasks', 'campaigns', 'venue_rfps', 'team',
            'platform_users', 'auth_user', 'organizers', 'integrations_map',
            'custom_webhooks_map', 'webhook_delivery_logs_map',
            'nexora_db_v2_tickets', 'nexora_db_v3_tickets', 'nexora_db_v3_orders',
            'nexora_db_v3_ledger', 'nexora_db_v3_platform_users', 'nexora_db_v3_auth_user',
            'nexora_db_v3_wristbands', 'nexora_db_v3_waitlist', 'nexora_db_v3_tasks',
            'nexora_db_v3_campaigns', 'nexora_db_v3_venue_rfps', 'nexora_db_v3_team',
            'nexora_db_v3_organizers', 'nexora_db_v4_tickets', 'nexora_db_v4_orders',
            'nexora_db_v4_ledger', 'nexora_db_v4_auth_user', 'nexora_db_v5_tickets',
            'nexora_db_v5_orders', 'nexora_db_v5_ledger', 'nexora_db_v5_organizers',
            'nexora_db_v5_integrations_map', 'nexora_db_v5_custom_webhooks_map',
            'nexora_db_v5_webhook_delivery_logs_map', 'nexora_db_v5_auth_user',
            'nexora_zero_baseline_purged_v3', 'nexora_zero_baseline_purged_v5'
          ];
          keysToPurge.forEach(k => {
            try { localStorage.removeItem(k); } catch {}
          });
          localStorage.setItem('nexora_zero_baseline_purged_v6', 'true');
        }
      } catch {
        // Ignore
      }
    }

    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem(STORAGE_KEY_PREFIX + 'orders');
        localStorage.removeItem(STORAGE_KEY_PREFIX + 'tickets');
      } catch {
        // Ignore
      }
    }

    this.orders = [];
    this.tickets = [];
    this.checkIns = loadFromStorage('checkins', []);
    this.ledger = loadFromStorage('ledger', []);
    this.platformUsers = loadFromStorage('platform_users', []);
    this.payouts = loadFromStorage('payouts', []);
    this.refundRequests = loadFromStorage('refunds', []);
    this.teamMembers = loadFromStorage('team', []);
    this.launchGates = loadFromStorage('launch_gates', INITIAL_LAUNCH_GATES);
    this.webhookLogs = loadFromStorage('webhooks', []);
    this.venueRFPs = loadFromStorage('venue_rfps', []);
    this.marketingCampaigns = loadFromStorage('campaigns', []);
    this.priorityTasks = loadFromStorage('tasks', []);
    this.activityFeed = loadFromStorage('activity', []);
    this.selectedCurrency = loadFromStorage('currency', 'ZAR');
    this.waitlist = loadFromStorage('waitlist', []);
    this.communityHighlights = loadFromStorage('community_highlights', INITIAL_COMMUNITY_HIGHLIGHTS);
    this.wristbands = loadFromStorage('wristbands', []);
    this.creditWallets = loadFromStorage('credit_wallets', []);
    this.creditTransactions = loadFromStorage('credit_transactions', []);
    this.creditVouchers = loadFromStorage('credit_vouchers', []);
    this.currentUser = loadFromStorage<AuthUser | null>('auth_user', null);

    this.integrations = loadFromStorage('integrations_map', {});
    this.customWebhooks = loadFromStorage('custom_webhooks_map', {});
    this.webhookDeliveryLogs = loadFromStorage('webhook_delivery_logs_map', {});
  }

  // Currency
  public getSelectedCurrency(): string {
    return this.selectedCurrency;
  }

  public setSelectedCurrency(curr: string): void {
    this.selectedCurrency = curr;
    saveToStorage('currency', curr);
  }

  // Role
  public getUserRole(): 'attendee' | 'organizer' | 'scanner' | 'admin' {
    return this.userRole;
  }

  public setUserRole(role: 'attendee' | 'organizer' | 'scanner' | 'admin'): void {
    this.userRole = role;
  }

  // Events (Landing page includes showcase events; platform operational consoles use getPlatformEvents)
  public getEvents(): Event[] {
    return [...this.events];
  }

  public getPlatformEvents(): Event[] {
    const activeEventIdsWithSales = new Set([
      ...this.orders.map(o => o.eventId),
      ...this.tickets.map(t => t.eventId),
    ]);
    return this.events.filter(
      e => !SHOWCASE_EVENT_IDS.has(e.id) || activeEventIdsWithSales.has(e.id)
    );
  }

  public getEventById(id: string): Event | undefined {
    return this.events.find(e => e.id === id || e.slug === id);
  }

  public createEvent(newEvent: Omit<Event, 'id' | 'minPriceMinor'>): Event {
    const id = 'evt-' + Date.now();
    const minPriceMinor = newEvent.tickets.length > 0 
      ? Math.min(...newEvent.tickets.map(t => t.priceMinor))
      : 0;

    const created: Event = {
      ...newEvent,
      id,
      minPriceMinor,
    };

    this.events.unshift(created);
    saveToStorage('events', this.events);

    this.logActivity({
      type: 'session',
      title: 'New Event Published',
      description: `Event "${created.title}" published with ${created.tickets.length} ticket tiers`,
      actor: created.organizer.name,
    });

    return created;
  }

  public async createEventAsync(
    newEvent: Omit<Event, 'id' | 'minPriceMinor'>,
    options?: {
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
  ): Promise<{ success: boolean; event?: Event; supabaseSynced?: boolean; error?: string }> {
    if (isSupabaseConfigured()) {
      const matchedOrg = this.getOrganizer(newEvent.organizer.id);
      const dbRes = await publishEventInSupabase(newEvent, {
        organizerProfile: matchedOrg,
        bankDetails: options?.bankDetails,
      });

      if (!dbRes.synced || !dbRes.event) {
        return {
          success: false,
          supabaseSynced: false,
          error: dbRes.error || 'Unable to publish event to Supabase.',
        };
      }

      if (dbRes.organizer) {
        this.mergeSyncedOrganizerProfile(dbRes.organizer, newEvent.organizer.id);
      }

      this.events = [
        dbRes.event,
        ...this.events.filter((e) => e.id !== dbRes.event!.id && e.slug !== dbRes.event!.slug),
      ];
      saveToStorage('events', this.events);

      this.logActivity({
        type: 'session',
        title: dbRes.event.status === 'published' ? 'New Event Published Live' : 'Event Draft Saved',
        description: `Event "${dbRes.event.title}" synced to Supabase with ${dbRes.event.tickets.length} ticket tiers`,
        actor: dbRes.event.organizer.name,
      });

      return { success: true, event: dbRes.event, supabaseSynced: true };
    }

    const created = this.createEvent(newEvent);
    return { success: true, event: created, supabaseSynced: false };
  }

  public async hydrateCatalogFromSupabase(): Promise<boolean> {
    if (!isSupabaseConfigured()) return false;

    const remoteOrgs = await fetchOrganizerProfilesFromSupabase();
    if (Array.isArray(remoteOrgs) && remoteOrgs.length > 0) {
      for (const remoteOrg of remoteOrgs) {
        this.mergeSyncedOrganizerProfile(remoteOrg);
      }
    }

    const orgLookup = new Map<string, OrganizerProfile>(
      this.organizers.map((o) => [o.id, o])
    );

    const remoteEvents = await fetchEventsFromSupabase(orgLookup);
    if (!remoteEvents) return false;

    const remoteIds = new Set(remoteEvents.map((e) => e.id));
    const remoteSlugs = new Set(remoteEvents.map((e) => e.slug));

    const retainedLocal = this.events.filter((e) => {
      if (remoteIds.has(e.id) || remoteSlugs.has(e.slug)) return false;
      // Preserve built-in showcase catalog items and purely local unsynced items
      return SHOWCASE_EVENT_IDS.has(e.id) || !isValidUuid(e.id);
    });

    this.events = [...remoteEvents, ...retainedLocal];
    saveToStorage('events', this.events);
    return true;
  }

  public updateEvent(eventId: string, updates: Partial<Event>): Event | null {
    const idx = this.events.findIndex(e => e.id === eventId);
    if (idx === -1) return null;

    const existing = this.events[idx];
    const updatedTickets = updates.tickets || existing.tickets;
    const minPriceMinor = updatedTickets.length > 0 
      ? Math.min(...updatedTickets.map(t => t.priceMinor))
      : 0;

    const updated: Event = {
      ...existing,
      ...updates,
      minPriceMinor,
    };

    this.events[idx] = updated;
    saveToStorage('events', this.events);

    if (isValidUuid(eventId)) {
      void updateEventInSupabase(eventId, updates).then((res) => {
        if (res.synced && res.event) {
          const i = this.events.findIndex((e) => e.id === eventId);
          if (i !== -1) {
            this.events[i] = res.event;
            saveToStorage('events', this.events);
          }
        }
      });
    }

    this.logActivity({
      type: 'session',
      title: 'Event Updated',
      description: `Event "${updated.title}" settings and parameters updated`,
      actor: updated.organizer.name,
    });

    return updated;
  }

  public async updateEventAsync(
    eventId: string,
    updates: Partial<Event>
  ): Promise<{ success: boolean; event?: Event; error?: string }> {
    const localUpdated = this.updateEvent(eventId, updates);
    if (!localUpdated) {
      return { success: false, error: 'Event not found.' };
    }
    if (isSupabaseConfigured() && isValidUuid(eventId)) {
      const res = await updateEventInSupabase(eventId, updates);
      if (!res.synced) {
        return { success: false, event: localUpdated, error: res.error || 'Failed to update event in Supabase.' };
      }
      if (res.event) {
        const idx = this.events.findIndex((e) => e.id === eventId);
        if (idx !== -1) {
          this.events[idx] = res.event;
          saveToStorage('events', this.events);
        }
        return { success: true, event: res.event };
      }
    }
    return { success: true, event: localUpdated };
  }

  public deleteEvent(eventId: string): boolean {
    const idx = this.events.findIndex(e => e.id === eventId);
    if (idx === -1) return false;
    const deleted = this.events[idx];
    this.events = this.events.filter(e => e.id !== eventId);
    saveToStorage('events', this.events);

    if (isValidUuid(eventId)) {
      void deleteEventInSupabase(eventId);
    }

    this.logActivity({
      type: 'session',
      title: 'Event Deleted',
      description: `Event "${deleted.title}" was permanently removed from portfolio`,
      actor: deleted.organizer.name,
    });

    return true;
  }

  public async deleteEventAsync(eventId: string): Promise<{ success: boolean; error?: string }> {
    if (isSupabaseConfigured() && isValidUuid(eventId)) {
      const res = await deleteEventInSupabase(eventId);
      if (!res.synced) {
        return { success: false, error: res.error || 'Unable to delete event from Supabase.' };
      }
    }
    const idx = this.events.findIndex((e) => e.id === eventId);
    if (idx !== -1) {
      const deleted = this.events[idx];
      this.events = this.events.filter((e) => e.id !== eventId);
      saveToStorage('events', this.events);
      this.logActivity({
        type: 'session',
        title: 'Event Deleted',
        description: `Event "${deleted.title}" was permanently removed from portfolio`,
        actor: deleted.organizer.name,
      });
    }
    return { success: true };
  }

  public cancelEvent(eventId: string, reason?: string): Event | null {
    return this.updateEvent(eventId, { 
      status: 'cancelled'
    });
  }

  // Promo Codes
  public validatePromoCode(code: string, eventId?: string): PromoCode | null {
    const promo = this.promoCodes.find(
      p => p.code.toUpperCase() === code.trim().toUpperCase() && p.active
    );
    if (!promo) return null;
    if (promo.timesUsed >= promo.maxUses) return null;
    if (promo.eventId && eventId && promo.eventId !== eventId) return null;
    if (promo.discountMinor && promo.currency && eventId) {
      const evt = this.getEventById(eventId);
      if (evt && evt.currency !== promo.currency) return null;
    }
    return promo;
  }

  public applyPromoCode(code: string): void {
    const promo = this.promoCodes.find(p => p.code.toUpperCase() === code.trim().toUpperCase());
    if (promo) {
      promo.timesUsed += 1;
      if (promo.timesUsed >= promo.maxUses) {
        promo.active = false;
      }
      saveToStorage('promos', this.promoCodes);
    }
    tokenizationService.markDiscountVoucherUsed(code);
  }

  public getPromoCodes(): PromoCode[] {
    return [...this.promoCodes];
  }

  public createPromoCode(input: {
    code: string;
    discountPercentage: number;
    discountMinor?: number;
    currency?: string;
    pointsSpent?: number;
    ownerEmail?: string;
    maxUses?: number;
    eventId?: string;
  }): PromoCode {
    const cleanCode = input.code.trim().toUpperCase();
    const existing = this.promoCodes.find(p => p.code.toUpperCase() === cleanCode);
    if (existing) {
      existing.discountPercentage = input.discountPercentage;
      existing.discountMinor = input.discountMinor;
      existing.currency = input.currency;
      existing.pointsSpent = input.pointsSpent;
      existing.ownerEmail = input.ownerEmail;
      existing.maxUses = input.maxUses || existing.maxUses;
      existing.active = true;
      saveToStorage('promos', this.promoCodes);
      return existing;
    }
    const created: PromoCode = {
      id: 'promo-' + Date.now(),
      code: cleanCode,
      discountPercentage: input.discountPercentage,
      discountMinor: input.discountMinor,
      currency: input.currency,
      pointsSpent: input.pointsSpent,
      ownerEmail: input.ownerEmail,
      maxUses: input.maxUses || 100,
      timesUsed: 0,
      eventId: input.eventId,
      active: true,
      createdAt: new Date().toISOString(),
    };
    this.promoCodes.unshift(created);
    saveToStorage('promos', this.promoCodes);
    return created;
  }

  public getServiceFeeRate(): number {
    return 0.035;
  }

  public calculateOrderSummary(
    items: Array<{ tierId: string; quantity: number }>,
    eventId: string,
    promoCode?: string,
    creditsToRedeemTokens = 0
  ): {
    subtotalMinor: number;
    discountMinor: number;
    feeMinor: number;
    creditsRedeemedMinor: number;
    creditsRedeemedTokens: number;
    totalMinor: number;
    discountPct: number;
  } {
    const event = this.getEventById(eventId);
    if (!event) {
      return {
        subtotalMinor: 0,
        discountMinor: 0,
        feeMinor: 0,
        creditsRedeemedMinor: 0,
        creditsRedeemedTokens: 0,
        totalMinor: 0,
        discountPct: 0,
      };
    }

    let subtotalMinor = 0;
    for (const item of items) {
      const tier = event.tickets.find(t => t.id === item.tierId);
      if (tier && item.quantity > 0) {
        subtotalMinor += tier.priceMinor * item.quantity;
      }
    }

    let discountMinor = 0;
    let discountPct = 0;
    if (promoCode) {
      const promo = this.validatePromoCode(promoCode, event.id);
      if (promo) {
        if (promo.discountMinor && promo.discountMinor > 0) {
          discountMinor = Math.min(subtotalMinor, promo.discountMinor);
          discountPct = subtotalMinor > 0 ? Math.round((discountMinor / subtotalMinor) * 100) : 0;
        } else {
          discountPct = promo.discountPercentage;
          discountMinor = Math.round((subtotalMinor * promo.discountPercentage) / 100);
        }
      }
    }

    const netSubtotal = Math.max(0, subtotalMinor - discountMinor);
    const feeMinor = netSubtotal > 0 ? Math.round(netSubtotal * this.getServiceFeeRate()) : 0;
    const grossTotalMinor = Math.max(0, netSubtotal + feeMinor);
    const requestedCredits = Math.max(0, Math.floor(Number(creditsToRedeemTokens) || 0));
    const creditsRedeemedMinor = Math.min(grossTotalMinor, requestedCredits);
    const totalMinor = Math.max(0, grossTotalMinor - creditsRedeemedMinor);

    return {
      subtotalMinor,
      discountMinor,
      feeMinor,
      creditsRedeemedMinor,
      creditsRedeemedTokens: creditsRedeemedMinor,
      totalMinor,
      discountPct,
    };
  }

  // Inventory & Orders
  public createOrder(orderInput: {
    eventId: string;
    customerName: string;
    customerEmail: string;
    customerPhone: string;
    items: Array<{ tierId: string; quantity: number }>;
    promoCode?: string;
    creditsToRedeemTokens?: number;
    customAnswers?: Record<string, string>;
  }): { order: Order; success: boolean; error?: string } {
    const event = this.getEventById(orderInput.eventId);
    if (!event) return { order: null as any, success: false, error: 'Event not found' };

    const cleanName = sanitizeText(orderInput.customerName, 120);
    const cleanEmail = orderInput.customerEmail.trim().toLowerCase();
    const cleanPhone = sanitizeText(orderInput.customerPhone, 32);

    if (!cleanName) {
      return { order: null as any, success: false, error: 'Customer full name is required.' };
    }
    if (!isValidEmail(cleanEmail)) {
      return { order: null as any, success: false, error: 'Please provide a valid email address.' };
    }
    if (!Array.isArray(orderInput.items) || orderInput.items.length === 0) {
      return { order: null as any, success: false, error: 'Select at least one ticket tier.' };
    }

    for (const item of orderInput.items) {
      const tier = event.tickets.find(t => t.id === item.tierId);
      if (!tier) return { order: null as any, success: false, error: 'Invalid ticket tier' };
      if (!Number.isInteger(item.quantity) || item.quantity < Math.max(1, tier.minPerOrder)) {
        return { order: null as any, success: false, error: `Invalid quantity for ${tier.name}` };
      }
      if (item.quantity > tier.maxPerOrder) {
        return { order: null as any, success: false, error: `Maximum ${tier.maxPerOrder} tickets allowed per order for ${tier.name}` };
      }
      if (tier.remaining < item.quantity) {
        return { order: null as any, success: false, error: `Only ${tier.remaining} tickets left for ${tier.name}` };
      }
    }

    let subtotalMinor = 0;
    const orderItems = orderInput.items.map(item => {
      const tier = event.tickets.find(t => t.id === item.tierId)!;
      const unitPrice = tier.priceMinor;
      const totalPrice = unitPrice * item.quantity;
      subtotalMinor += totalPrice;
      return {
        tierId: tier.id,
        tierName: tier.name,
        quantity: item.quantity,
        unitPriceMinor: unitPrice,
        totalPriceMinor: totalPrice,
      };
    });

    let discountMinor = 0;
    if (orderInput.promoCode) {
      const promo = this.validatePromoCode(orderInput.promoCode, event.id);
      if (promo) {
        if (promo.discountMinor && promo.discountMinor > 0) {
          discountMinor = Math.min(subtotalMinor, promo.discountMinor);
        } else {
          discountMinor = Math.round((subtotalMinor * promo.discountPercentage) / 100);
        }
      }
    }

    const netSubtotal = Math.max(0, subtotalMinor - discountMinor);
    const feeMinor = netSubtotal > 0 ? Math.round(netSubtotal * this.getServiceFeeRate()) : 0;
    const grossTotalMinor = Math.max(0, netSubtotal + feeMinor);

    let creditsRedeemedTokens = Math.max(0, Math.floor(Number(orderInput.creditsToRedeemTokens) || 0));
    if (creditsRedeemedTokens > 0) {
      const wallet = this.getCreditWalletForEmail(cleanEmail, cleanName, event.currency);
      if (wallet.balanceTokens < creditsRedeemedTokens) {
        return {
          order: null as any,
          success: false,
          error: `Insufficient NXR credit balance. Available: ${wallet.balanceTokens.toLocaleString()} NXR.`,
        };
      }
      creditsRedeemedTokens = Math.min(grossTotalMinor, creditsRedeemedTokens);
    }

    const creditsRedeemedMinor = creditsRedeemedTokens;
    const totalMinor = Math.max(0, grossTotalMinor - creditsRedeemedMinor);

    const paymentGate = this.canOrganizerReceivePayment(event, grossTotalMinor);
    if (!paymentGate.allowed) {
      return {
        order: null as any,
        success: false,
        error:
          paymentGate.reason ||
          'This organizer must add and confirm their bank account details before receiving ticket payments.',
      };
    }

    const sanitizedAnswers = orderInput.customAnswers
      ? Object.fromEntries(
          Object.entries(orderInput.customAnswers).map(([k, v]) => [sanitizeText(k, 80), sanitizeText(v, 300)])
        )
      : undefined;

    const orderId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : generateUniqueId('ord');
    const orderReference = generateOrderReference();

    const order: Order = {
      id: orderId,
      orderReference,
      customerName: cleanName,
      customerEmail: cleanEmail,
      customerPhone: cleanPhone,
      eventId: event.id,
      eventTitle: event.title,
      items: orderItems,
      subtotalMinor,
      feeMinor,
      discountMinor,
      taxMinor: 0,
      totalMinor,
      currency: event.currency,
      paymentStatus: 'created',
      paymentMethod: 'sandbox',
      paymentProvider: 'sandbox',
      transactionReference: generateTransactionReference(),
      promoCodeApplied: orderInput.promoCode,
      creditsRedeemedTokens,
      creditsRedeemedMinor,
      creditsMintedTokens: 0,
      customAnswers: sanitizedAnswers,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    };

    this.orders.unshift(order);

    const syncPromise = createOrderInSupabase(order, event.slug);
    this.pendingOrderSyncs.set(order.id, syncPromise);

    return { order, success: true };
  }

  public async createOrderAsync(orderInput: {
    eventId: string;
    customerName: string;
    customerEmail: string;
    customerPhone: string;
    items: Array<{ tierId: string; quantity: number }>;
    promoCode?: string;
    creditsToRedeemTokens?: number;
    customAnswers?: Record<string, string>;
  }): Promise<{ order: Order; success: boolean; supabaseSynced?: boolean; error?: string }> {
    const res = this.createOrder(orderInput);
    if (!res.success || !res.order) return res;

    const pending = this.pendingOrderSyncs.get(res.order.id);
    if (!pending) return { ...res, supabaseSynced: false };

    const syncResult = await pending;
    if (!syncResult.synced && syncResult.error) {
      return {
        order: res.order,
        success: false,
        supabaseSynced: false,
        error: syncResult.error,
      };
    }

    return {
      ...res,
      supabaseSynced: syncResult.synced,
    };
  }

  public async hydrateOrdersAndTicketsFromSupabase(userEmail?: string): Promise<boolean> {
    const data = await fetchOrdersAndTicketsFromSupabase(userEmail);
    if (!data) return false;

    const existingOrderIds = new Set(data.orders.map((o) => o.id));
    this.orders = [
      ...data.orders,
      ...this.orders.filter((o) => !existingOrderIds.has(o.id)),
    ];

    const existingTicketIds = new Set(data.tickets.map((t) => t.id));
    this.tickets = [
      ...data.tickets,
      ...this.tickets.filter((t) => !existingTicketIds.has(t.id)),
    ];
    return true;
  }

  public finalizeOrderPayment(
    orderId: string,
    paymentProvider: Order['paymentProvider'],
    paymentMethod: string
  ): { success: boolean; tickets: Ticket[]; order?: Order; error?: string } {
    const orderIndex = this.orders.findIndex(o => o.id === orderId);
    if (orderIndex === -1) return { success: false, tickets: [], error: 'Order not found' };

    const order = this.orders[orderIndex];
    if (order.paymentStatus === 'succeeded') {
      const existingTickets = this.tickets.filter(t => t.orderId === orderId);
      return { success: true, tickets: existingTickets, order };
    }

    const event = this.getEventById(order.eventId);
    if (!event) return { success: false, tickets: [], error: 'Associated event not found' };

    const paymentGate = this.canOrganizerReceivePayment(event, order.totalMinor + (order.creditsRedeemedMinor || 0));
    if (!paymentGate.allowed) {
      return {
        success: false,
        tickets: [],
        error:
          paymentGate.reason ||
          'This organizer must add and confirm their bank account details before receiving ticket payments.',
      };
    }

    const creditsToRedeem = Math.max(0, Math.floor(order.creditsRedeemedTokens || 0));
    if (creditsToRedeem > 0) {
      const redeemCheck = this.redeemCreditTokens({
        email: order.customerEmail,
        tokensAmount: creditsToRedeem,
        txType: 'redeem_checkout',
        currency: order.currency,
        orderId: order.id,
        eventId: event.id,
        organizerId: event.organizer.id,
        description: `Applied ${creditsToRedeem.toLocaleString()} NXR Credits to Order #${order.orderReference}`,
      });
      if (!redeemCheck.success) {
        return {
          success: false,
          tickets: [],
          error: redeemCheck.error || 'Unable to redeem NXR Credits for this order.',
        };
      }
    }

    // Atomic capacity re-validation before deducting inventory
    for (const item of order.items) {
      const tier = event.tickets.find(t => t.id === item.tierId);
      if (!tier || tier.remaining < item.quantity) {
        return {
          success: false,
          tickets: [],
          error: `Insufficient remaining inventory for ${item.tierName}.`,
        };
      }
    }

    for (const item of order.items) {
      const tier = event.tickets.find(t => t.id === item.tierId);
      if (tier) {
        tier.remaining = Math.max(0, tier.remaining - item.quantity);
        if (tier.remaining === 0) tier.status = 'sold_out';
      }
    }
    saveToStorage('events', this.events);

    order.paymentStatus = 'succeeded';
    order.paymentProvider = paymentProvider;
    order.paymentMethod = paymentMethod;

    if (order.promoCodeApplied) {
      this.applyPromoCode(order.promoCodeApplied);
    }

    const generatedTickets: Ticket[] = [];
    let ticketCounter = 1;

    for (const item of order.items) {
      for (let i = 0; i < item.quantity; i++) {
        const ticketCode = generateTicketCode(ticketCounter++);
        const token = generateTicketToken();

        const ticketId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : generateUniqueId('tkt');

        const newTicket: Ticket = {
          id: ticketId,
          ticketCode,
          token,
          orderId: order.id,
          eventId: event.id,
          eventTitle: event.title,
          eventDate: event.startDate,
          eventVenue: `${event.venue.name}, ${event.venue.city}`,
          tierId: item.tierId,
          tierName: item.tierName,
          attendeeName: order.customerName,
          attendeeEmail: order.customerEmail,
          attendeePhone: order.customerPhone,
          priceMinor: item.unitPriceMinor,
          currency: order.currency,
          status: 'valid',
          customAnswers: order.customAnswers,
          qrPayload: JSON.stringify({
            code: ticketCode,
            eventId: event.id,
            token,
            tier: item.tierName,
            attendee: order.customerName,
            issuedAt: new Date().toISOString(),
          }),
        };

        generatedTickets.push(newTicket);
        this.tickets.unshift(newTicket);
      }
    }

    const organizerProceeds = Math.max(0, order.subtotalMinor - order.discountMinor);
    const platformCommission = order.feeMinor;
    const gatewayFee = order.totalMinor > 0 ? Math.round(order.totalMinor * 0.015) : 0;

    // Mint loyalty cashback credits on cash-settled amount
    let cashbackMintedTokens = 0;
    if (order.totalMinor > 0) {
      const wallet = this.getCreditWalletForEmail(order.customerEmail, order.customerName, order.currency);
      const rate = this.getLoyaltyCashbackRate(wallet.loyaltyTier);
      cashbackMintedTokens = Math.max(50, Math.round(order.totalMinor * rate));
      this.mintCreditTokens({
        email: order.customerEmail,
        displayName: order.customerName,
        tokensAmount: cashbackMintedTokens,
        txType: 'mint_cashback',
        currency: order.currency,
        orderId: order.id,
        eventId: event.id,
        organizerId: event.organizer.id,
        description: `Earned ${(rate * 100).toFixed(1)}% NXR Loyalty Cashback on Order #${order.orderReference}`,
      });
    }
    order.creditsMintedTokens = cashbackMintedTokens;
    this.orders[orderIndex] = order;

    const timestamp = new Date().toISOString();
    const ledgerBatch: LedgerEntry[] = [];

    if (order.totalMinor > 0) {
      ledgerBatch.push({
        id: 'ledg-' + Date.now() + '-1',
        orderId: order.id,
        eventId: event.id,
        organizerId: event.organizer.id,
        type: 'customer_clearing',
        debitMinor: order.totalMinor,
        creditMinor: 0,
        currency: order.currency,
        description: `Customer payment received for Order #${order.orderReference}`,
        timestamp,
      });
    }

    if (creditsToRedeem > 0) {
      ledgerBatch.push({
        id: 'ledg-' + Date.now() + '-1b',
        orderId: order.id,
        eventId: event.id,
        organizerId: event.organizer.id,
        type: 'credit_token_redeem',
        debitMinor: creditsToRedeem,
        creditMinor: 0,
        currency: order.currency,
        description: `Attendee NXR Credit Tokens redeemed (${creditsToRedeem.toLocaleString()} NXR) for Order #${order.orderReference}`,
        timestamp,
      });
    }

    ledgerBatch.push(
      {
        id: 'ledg-' + Date.now() + '-2',
        orderId: order.id,
        eventId: event.id,
        organizerId: event.organizer.id,
        type: 'organizer_payable',
        debitMinor: 0,
        creditMinor: organizerProceeds,
        currency: order.currency,
        description: `Ticket proceeds credited to Organizer Nexora Wallet for Order #${order.orderReference} (withdrawable after event ends)`,
        timestamp,
      },
      {
        id: 'ledg-' + Date.now() + '-3',
        orderId: order.id,
        eventId: event.id,
        organizerId: event.organizer.id,
        type: 'platform_commission',
        debitMinor: 0,
        creditMinor: platformCommission,
        currency: order.currency,
        description: `NEXORA platform commission for Order #${order.orderReference}`,
        timestamp,
      }
    );

    if (gatewayFee > 0) {
      ledgerBatch.push({
        id: 'ledg-' + Date.now() + '-4',
        orderId: order.id,
        eventId: event.id,
        organizerId: event.organizer.id,
        type: 'processing_fee',
        debitMinor: gatewayFee,
        creditMinor: 0,
        currency: order.currency,
        description: `Interchange settlement fee for Order #${order.orderReference}`,
        timestamp,
      });
    }

    this.ledger.unshift(...ledgerBatch);
    saveToStorage('ledger', this.ledger);

    this.logActivity({
      type: 'purchase',
      title: 'Ticket Order Completed',
      description: `${order.customerName} purchased ${generatedTickets.length}x tickets for Order #${order.orderReference}`,
      actor: order.customerName,
    });

    // Synchronize payment & issued passes directly to Supabase when not invoked via finalizeOrderPaymentAsync
    if (!this.pendingOrderSyncs.has(`__async_${order.id}`)) {
      const pendingCreate = this.pendingOrderSyncs.get(order.id);
      void (async () => {
        if (pendingCreate) await pendingCreate;
        await finalizeOrderPaymentInSupabase({
          order,
          paymentProvider,
          paymentMethod,
          eventDate: event.startDate,
          eventVenue: `${event.venue.name}, ${event.venue.city}`,
        });
      })();
    }

    return { success: true, tickets: generatedTickets, order };
  }

  public async finalizeOrderPaymentAsync(
    orderId: string,
    paymentProvider: Order['paymentProvider'],
    paymentMethod: string
  ): Promise<{ success: boolean; tickets: Ticket[]; order?: Order; supabaseSynced?: boolean; error?: string }> {
    const pendingCreate = this.pendingOrderSyncs.get(orderId);
    if (pendingCreate) {
      const createSync = await pendingCreate;
      if (!createSync.synced && createSync.error) {
        return { success: false, tickets: [], supabaseSynced: false, error: createSync.error };
      }
    }

    const lockKey = `__async_${orderId}`;
    this.pendingOrderSyncs.set(lockKey, Promise.resolve({ synced: true }));
    const localRes = this.finalizeOrderPayment(orderId, paymentProvider, paymentMethod);
    this.pendingOrderSyncs.delete(lockKey);

    if (!localRes.success || !localRes.order) {
      return localRes;
    }

    const event = this.getEventById(localRes.order.eventId);
    const dbRes = await finalizeOrderPaymentInSupabase({
      order: localRes.order,
      paymentProvider,
      paymentMethod,
      eventDate: event?.startDate,
      eventVenue: event ? `${event.venue.name}, ${event.venue.city}` : undefined,
    });

    if (!dbRes.synced && dbRes.error) {
      return {
        success: false,
        tickets: [],
        supabaseSynced: false,
        error: dbRes.error,
      };
    }

    if (dbRes.synced && dbRes.order) {
      const idx = this.orders.findIndex((o) => o.id === localRes.order!.id);
      if (idx !== -1) this.orders[idx] = dbRes.order;

      if (dbRes.tickets && dbRes.tickets.length > 0) {
        const localIds = new Set(localRes.tickets.map((t) => t.id));
        this.tickets = [
          ...dbRes.tickets,
          ...this.tickets.filter((t) => !localIds.has(t.id)),
        ];
        return {
          success: true,
          order: dbRes.order,
          tickets: dbRes.tickets,
          supabaseSynced: true,
        };
      }
      return {
        success: true,
        order: dbRes.order,
        tickets: localRes.tickets,
        supabaseSynced: true,
      };
    }

    return { ...localRes, supabaseSynced: dbRes.synced };
  }

  // Tickets
  public getTickets(): Ticket[] {
    return [...this.tickets];
  }

  public getTicketByCode(code: string): Ticket | undefined {
    const cleanCode = code.trim().toUpperCase();
    return this.tickets.find(t => t.ticketCode.toUpperCase() === cleanCode);
  }

  public updateTicketAttendee(ticketId: string, name: string, email: string, phone: string): void {
    const ticket = this.tickets.find(t => t.id === ticketId);
    if (ticket) {
      ticket.attendeeName = name;
      ticket.attendeeEmail = email;
      ticket.attendeePhone = phone;
      void transferTicketInSupabase(ticket);
    }
  }

  // Check-In
  public validateAndCheckIn(params: {
    scannedPayload: string;
    eventId?: string;
    staffName: string;
    gate?: string;
    isOffline?: boolean;
  }): CheckInLog {
    const { scannedPayload, eventId, staffName, gate = 'Gate A - Main', isOffline = false } = params;

    let parsedCode = scannedPayload.trim();
    try {
      if (scannedPayload.startsWith('{')) {
        const obj = JSON.parse(scannedPayload);
        if (obj.code) parsedCode = obj.code;
      }
    } catch {}

    const ticket = this.getTicketByCode(parsedCode);
    const timestamp = new Date().toISOString();

    if (!ticket) {
      const log: CheckInLog = {
        id: 'chk-' + Date.now(),
        ticketId: 'unknown',
        ticketCode: parsedCode,
        eventId: eventId || 'all',
        timestamp,
        staffName,
        gate,
        result: 'invalid',
        message: 'No record found for this ticket code. Please refer to supervisor support.',
        offlineSync: isOffline,
      };
      this.checkIns.unshift(log);
      saveToStorage('checkins', this.checkIns);
      return log;
    }

    if (eventId && ticket.eventId !== eventId) {
      const log: CheckInLog = {
        id: 'chk-' + Date.now(),
        ticketId: ticket.id,
        ticketCode: ticket.ticketCode,
        eventId: ticket.eventId,
        timestamp,
        staffName,
        gate,
        result: 'wrong_event',
        message: `Ticket is for a different event: "${ticket.eventTitle}". Entry denied.`,
        offlineSync: isOffline,
      };
      this.checkIns.unshift(log);
      saveToStorage('checkins', this.checkIns);
      return log;
    }

    if (ticket.status === 'refunded' || ticket.status === 'cancelled') {
      const log: CheckInLog = {
        id: 'chk-' + Date.now(),
        ticketId: ticket.id,
        ticketCode: ticket.ticketCode,
        eventId: ticket.eventId,
        timestamp,
        staffName,
        gate,
        result: 'refunded',
        message: 'REVOKED: This pass was refunded or cancelled and is invalid for entry.',
        offlineSync: isOffline,
      };
      this.checkIns.unshift(log);
      saveToStorage('checkins', this.checkIns);
      return log;
    }

    if (ticket.status === 'checked_in') {
      const prevCheckIn = this.checkIns.find(c => c.ticketId === ticket.id && c.result === 'valid');
      const prevTime = prevCheckIn ? new Date(prevCheckIn.timestamp).toLocaleTimeString() : 'earlier';
      const prevGate = prevCheckIn ? prevCheckIn.gate : 'main gate';

      const log: CheckInLog = {
        id: 'chk-' + Date.now(),
        ticketId: ticket.id,
        ticketCode: ticket.ticketCode,
        eventId: ticket.eventId,
        timestamp,
        staffName,
        gate,
        result: 'already_checked_in',
        message: `PASSBACK / DUPLICATE: Already admitted at ${prevTime} at ${prevGate}.`,
        offlineSync: isOffline,
      };
      this.checkIns.unshift(log);
      saveToStorage('checkins', this.checkIns);
      return log;
    }

    ticket.status = 'checked_in';
    ticket.checkedInAt = timestamp;
    ticket.checkedInBy = staffName;
    ticket.gate = gate;

    const ticketIndex = this.tickets.findIndex(t => t.id === ticket.id);
    if (ticketIndex !== -1) {
      this.tickets[ticketIndex] = ticket;
    }
    void checkInTicketInSupabase(ticket.ticketCode, gate, staffName);
    tokenizationService.markAttendanceVerified(ticket.id);

    const log: CheckInLog = {
      id: 'chk-' + Date.now(),
      ticketId: ticket.id,
      ticketCode: ticket.ticketCode,
      eventId: ticket.eventId,
      timestamp,
      staffName,
      gate,
      result: 'valid',
      message: `VERIFIED: Welcome ${ticket.attendeeName}! (${ticket.tierName})`,
      offlineSync: isOffline,
    };

    this.checkIns.unshift(log);
    saveToStorage('checkins', this.checkIns);

    this.logActivity({
      type: 'checkin',
      title: 'Attendee Admitted at Gate',
      description: `${ticket.attendeeName} checked in for ${ticket.tierName} at ${gate}`,
      actor: staffName,
    });

    return log;
  }

  public cacheEventTicketsForOffline(eventId: string) {
    return this.tickets
      .filter(t => t.eventId === eventId)
      .map(t => ({
        code: t.ticketCode,
        token: t.token,
        tier: t.tierName,
        name: t.attendeeName,
        status: t.status,
      }));
  }

  public syncOfflineScans(scans: Array<{ scannedPayload: string; eventId: string; staffName: string; gate: string }>) {
    let conflicts = 0;
    const results: CheckInLog[] = [];

    for (const scan of scans) {
      const res = this.validateAndCheckIn({
        scannedPayload: scan.scannedPayload,
        eventId: scan.eventId,
        staffName: scan.staffName + ' (Offline Sync)',
        gate: scan.gate,
        isOffline: true,
      });
      if (res.result === 'already_checked_in' || res.result === 'refunded') {
        conflicts++;
      }
      results.push(res);
    }

    return { processed: scans.length, conflicts, results };
  }

  public getCheckInLogs(eventId?: string): CheckInLog[] {
    if (!eventId) return [...this.checkIns];
    return this.checkIns.filter(c => c.eventId === eventId);
  }

  public transferTicket(ticketId: string, newName: string, newEmail: string): { success: boolean; ticket?: Ticket; error?: string } {
    const cleanName = sanitizeText(newName, 100);
    const cleanEmail = sanitizeText(newEmail, 254).toLowerCase();
    if (!cleanName || !isValidEmail(cleanEmail)) {
      return { success: false, error: 'Please provide a valid recipient name and email address.' };
    }

    const idx = this.tickets.findIndex(t => t.id === ticketId);
    if (idx === -1) return { success: false, error: 'Ticket not found.' };

    const existing = this.tickets[idx];
    if (existing.status !== 'valid') {
      return { success: false, error: `Cannot transfer a ticket with status "${existing.status}".` };
    }

    const newToken = generateTicketToken();
    const newHash = generateHmacFingerprint();
    const updated: Ticket = {
      ...existing,
      attendeeName: cleanName,
      attendeeEmail: cleanEmail,
      token: newToken,
      securityHash: newHash,
      qrPayload: JSON.stringify({
        code: existing.ticketCode,
        eventId: existing.eventId,
        token: newToken,
        securityHash: newHash,
        tier: existing.tierName,
        attendee: cleanName,
        transferredAt: new Date().toISOString(),
      }),
    };

    this.tickets[idx] = updated;
    void transferTicketInSupabase(updated);

    if (tokenizationService.isTicketTokenized(ticketId)) {
      void tokenizationService.recordAssetTransfer(ticketId, cleanEmail, cleanName);
    }

    this.logActivity({
      type: 'transfer',
      title: 'Ticket Pass Transferred',
      description: `Pass #${existing.ticketCode} transferred to ${cleanName} (${cleanEmail})`,
      actor: existing.attendeeName,
    });

    return { success: true, ticket: updated };
  }

  // Refunds
  public requestRefund(ticketId: string, reason: string): { success: boolean; request?: RefundRequest; error?: string } {
    const ticket = this.tickets.find(t => t.id === ticketId);
    if (!ticket) return { success: false, error: 'Ticket not found' };

    if (ticket.status === 'refunded') return { success: false, error: 'Already refunded' };
    if (ticket.status === 'checked_in') return { success: false, error: 'Cannot refund checked-in pass' };

    const newReq: RefundRequest = {
      id: 'ref-' + Date.now(),
      ticketId: ticket.id,
      ticketCode: ticket.ticketCode,
      orderId: ticket.orderId,
      eventId: ticket.eventId,
      eventTitle: ticket.eventTitle,
      attendeeEmail: ticket.attendeeEmail,
      attendeeName: ticket.attendeeName,
      reason,
      amountMinor: ticket.priceMinor,
      currency: ticket.currency,
      status: 'pending',
      requestedAt: new Date().toISOString(),
    };

    this.refundRequests.unshift(newReq);
    saveToStorage('refunds', this.refundRequests);

    this.logActivity({
      type: 'refund',
      title: 'Refund Requested',
      description: `${ticket.attendeeName} requested refund for pass #${ticket.ticketCode} (${reason})`,
      actor: ticket.attendeeName,
    });

    return { success: true, request: newReq };
  }

  public getRefundRequests(organizerId?: string): RefundRequest[] {
    if (!organizerId) return [...this.refundRequests];
    const orgEvents = this.events.filter(e => e.organizer.id === organizerId).map(e => e.id);
    return this.refundRequests.filter(r => orgEvents.includes(r.eventId));
  }

  public reviewRefundRequest(requestId: string, approve: boolean, reviewerName: string, rejectionReason?: string) {
    const reqIndex = this.refundRequests.findIndex(r => r.id === requestId);
    if (reqIndex === -1) return { success: false, error: 'Request not found' };

    const req = this.refundRequests[reqIndex];
    const ticket = this.tickets.find(t => t.id === req.ticketId);

    if (approve) {
      req.status = 'approved';
      req.reviewedAt = new Date().toISOString();
      req.reviewedBy = reviewerName;

      if (ticket) {
        ticket.status = 'refunded';
        ticket.refundReason = req.reason;
        const revokedAsset = tokenizationService.revokeTicketAsset(ticket.id, req.reason);
        if (revokedAsset) {
          ticket.tokenizationStatus = 'revoked';
        }

        const event = this.getEventById(ticket.eventId);
        if (event) {
          const tier = event.tickets.find(t => t.id === ticket.tierId);
          if (tier) {
            tier.remaining = Math.min(tier.capacity, tier.remaining + 1);
            if (tier.status === 'sold_out' && tier.remaining > 0) tier.status = 'active';
          }
          saveToStorage('events', this.events);
        }

        const timestamp = new Date().toISOString();
        const organizer = this.organizers.find(o => o.id === event?.organizer.id) || this.organizers[0];
        const safeOrgId = organizer?.id || event?.organizer.id || '';

        const reversalEntries: LedgerEntry[] = [
          {
            id: generateUniqueId('ledg-rev'),
            orderId: ticket.orderId,
            eventId: ticket.eventId,
            organizerId: safeOrgId,
            type: 'refund_reversal',
            debitMinor: ticket.priceMinor,
            creditMinor: 0,
            currency: ticket.currency,
            description: `Refund reversal for Ticket #${ticket.ticketCode}`,
            timestamp,
          },
          {
            id: generateUniqueId('ledg-rev'),
            orderId: ticket.orderId,
            eventId: ticket.eventId,
            organizerId: safeOrgId,
            type: 'refund_reserve',
            debitMinor: 0,
            creditMinor: ticket.priceMinor,
            currency: ticket.currency,
            description: `Customer refund settlement for Ticket #${ticket.ticketCode}`,
            timestamp,
          },
        ];

        this.ledger.unshift(...reversalEntries);
        saveToStorage('ledger', this.ledger);
      }
    } else {
      req.status = 'rejected';
      req.reviewedAt = new Date().toISOString();
      req.reviewedBy = reviewerName;
      req.rejectionReason = rejectionReason || 'Outside policy window';
    }

    this.refundRequests[reqIndex] = req;
    saveToStorage('refunds', this.refundRequests);
    return { success: true };
  }

  // Financial Ledger & Payouts
  public getLedgerEntries(organizerId?: string): LedgerEntry[] {
    if (!organizerId) return [...this.ledger];
    return this.ledger.filter(l => l.organizerId === organizerId);
  }

  public isEventCompleted(event?: Event | null): boolean {
    return getEventEftSettlementInfo(event).isEnded;
  }

  public isEventClearedForEft(event?: Event | null): boolean {
    return getEventEftSettlementInfo(event).isClearedForEft;
  }

  public getOrganizerWithdrawalEligibility(organizerId: string): {
    hasConfirmedBank: boolean;
    hasPassedEvent: boolean;
    hasClearedEvent: boolean;
    hasUnlockedFunds: boolean;
    canWithdraw: boolean;
    lockedReason: string | null;
    availablePayoutMinor: number;
    escrowLockedMinor: number;
    clearingT4Minor: number;
    upcomingEscrowMinor: number;
    walletBalanceMinor: number;
    completedFundedEventsCount: number;
    clearingEventsCount: number;
    upcomingFundedEventsCount: number;
    nextUnlockEvent: {
      eventId: string;
      eventTitle: string;
      endDate: string;
      unlockAtIso: string | null;
      unlockDateFormatted: string;
      countdownLabel: string;
      businessDaysRemaining: number;
      isEnded: boolean;
      netWalletMinor: number;
      currency: string;
    } | null;
  } {
    const balance = this.getOrganizerBalance(organizerId);
    const hasConfirmedBank = this.hasConfirmedBankDetails(organizerId);
    const orgEvents = this.events.filter(
      e => e.organizer.id === organizerId && e.status !== 'cancelled' && e.status !== 'draft'
    );
    const clearedHoldings = balance.eventHoldings.filter(h => h.isClearedForEft);
    const clearingHoldings = balance.eventHoldings.filter(h => h.isCompleted && !h.isClearedForEft && h.status !== 'cancelled');
    const lockedHoldings = balance.eventHoldings
      .filter(h => !h.isClearedForEft && h.status !== 'cancelled')
      .sort((a, b) => Date.parse(a.unlockAtIso || a.endDate || '') - Date.parse(b.unlockAtIso || b.endDate || ''));

    const hasPassedEvent =
      clearedHoldings.length > 0 ||
      clearingHoldings.length > 0 ||
      orgEvents.some(e => this.isEventCompleted(e));
    const hasClearedEvent =
      clearedHoldings.length > 0 || orgEvents.some(e => this.isEventClearedForEft(e));
    const hasUnlockedFunds = balance.availablePayoutMinor > 0;
    const nextLocked = lockedHoldings[0] || null;
    const canWithdraw = hasConfirmedBank && hasClearedEvent && hasUnlockedFunds;

    let lockedReason: string | null = null;
    if (!hasConfirmedBank) {
      lockedReason = 'Add and confirm your EFT settlement bank account details before receiving funds.';
    } else if (!hasClearedEvent) {
      if (nextLocked && nextLocked.isCompleted) {
        lockedReason = `"${nextLocked.eventTitle}" has ended. Funds clear via EFT on ${nextLocked.unlockDateFormatted} (${nextLocked.countdownLabel} — 4 business days post-event).`;
      } else if (nextLocked) {
        lockedReason = `Proceeds release via EFT 4 business days after "${nextLocked.eventTitle}" ends (${nextLocked.unlockDateFormatted}).`;
      } else {
        lockedReason = 'Funds unlock for EFT settlement 4 business days after each event ends.';
      }
    } else if (!hasUnlockedFunds) {
      lockedReason =
        balance.escrowLockedMinor > 0 && nextLocked
          ? `"${nextLocked.eventTitle}" proceeds clear on ${nextLocked.unlockDateFormatted} (4 business days after event completion).`
          : 'No T+4 cleared post-event funds available for EFT payout yet.';
    }

    return {
      hasConfirmedBank,
      hasPassedEvent,
      hasClearedEvent,
      hasUnlockedFunds,
      canWithdraw,
      lockedReason,
      availablePayoutMinor: balance.availablePayoutMinor,
      escrowLockedMinor: balance.escrowLockedMinor,
      clearingT4Minor: balance.clearingT4Minor,
      upcomingEscrowMinor: balance.upcomingEscrowMinor,
      walletBalanceMinor: balance.walletBalanceMinor,
      completedFundedEventsCount: clearedHoldings.length,
      clearingEventsCount: clearingHoldings.length,
      upcomingFundedEventsCount: lockedHoldings.length,
      nextUnlockEvent: nextLocked
        ? {
            eventId: nextLocked.eventId,
            eventTitle: nextLocked.eventTitle,
            endDate: nextLocked.endDate,
            unlockAtIso: nextLocked.unlockAtIso,
            unlockDateFormatted: nextLocked.unlockDateFormatted,
            countdownLabel: nextLocked.countdownLabel,
            businessDaysRemaining: nextLocked.businessDaysRemaining,
            isEnded: nextLocked.isCompleted,
            netWalletMinor: nextLocked.netWalletMinor,
            currency: nextLocked.currency,
          }
        : null,
    };
  }

  public getOrganizerBalance(organizerId: string) {
    const entries = this.getLedgerEntries(organizerId);
    let grossMinor = 0;
    let platformFeeMinor = 0;
    let payoutsCompletedMinor = 0;
    let refundsReversedMinor = 0;

    const perEventMap = new Map<
      string,
      { creditedMinor: number; reversedMinor: number; currency: string }
    >();

    for (const entry of entries) {
      if (entry.type === 'organizer_payable') {
        grossMinor += entry.creditMinor;
        const key = entry.eventId || '__unassigned__';
        const prev = perEventMap.get(key) || {
          creditedMinor: 0,
          reversedMinor: 0,
          currency: entry.currency || 'ZAR',
        };
        prev.creditedMinor += entry.creditMinor;
        perEventMap.set(key, prev);
      } else if (entry.type === 'platform_commission') {
        platformFeeMinor += entry.creditMinor;
      } else if (entry.type === 'payout_transfer') {
        payoutsCompletedMinor += entry.debitMinor;
      } else if (entry.type === 'refund_reversal') {
        refundsReversedMinor += entry.debitMinor;
        const key = entry.eventId || '__unassigned__';
        const prev = perEventMap.get(key) || {
          creditedMinor: 0,
          reversedMinor: 0,
          currency: entry.currency || 'ZAR',
        };
        prev.reversedMinor += entry.debitMinor;
        perEventMap.set(key, prev);
      }
    }

    let unlockedGrossMinor = 0;
    let clearingT4Minor = 0;
    let upcomingEscrowMinor = 0;
    const eventHoldings: Array<{
      eventId: string;
      eventTitle: string;
      endDate: string;
      unlockAtIso: string | null;
      unlockDateFormatted: string;
      countdownLabel: string;
      businessDaysRemaining: number;
      currency: string;
      status: Event['status'];
      netWalletMinor: number;
      isCompleted: boolean;
      isClearedForEft: boolean;
      unlockLabel: string;
    }> = [];

    for (const [eventId, totals] of perEventMap.entries()) {
      const netWalletMinor = Math.max(0, totals.creditedMinor - totals.reversedMinor);
      if (netWalletMinor <= 0) continue;

      const evt = eventId !== '__unassigned__' ? this.getEventById(eventId) : undefined;
      const eftInfo = getEventEftSettlementInfo(evt);

      if (eftInfo.isClearedForEft) {
        unlockedGrossMinor += netWalletMinor;
      } else if (eftInfo.isEnded) {
        clearingT4Minor += netWalletMinor;
      } else {
        upcomingEscrowMinor += netWalletMinor;
      }

      eventHoldings.push({
        eventId,
        eventTitle: evt?.title || 'Event Settlement',
        endDate: evt?.endDate || '',
        unlockAtIso: eftInfo.unlockAtIso,
        unlockDateFormatted: eftInfo.unlockDateFormatted,
        countdownLabel: eftInfo.countdownLabel,
        businessDaysRemaining: eftInfo.businessDaysRemaining,
        currency: evt?.currency || totals.currency,
        status: evt?.status || 'published',
        netWalletMinor,
        isCompleted: eftInfo.isEnded,
        isClearedForEft: eftInfo.isClearedForEft,
        unlockLabel: eftInfo.statusLabel,
      });
    }

    const escrowLockedMinor = clearingT4Minor + upcomingEscrowMinor;
    const walletBalanceMinor = Math.max(0, grossMinor - refundsReversedMinor - payoutsCompletedMinor);
    const availablePayoutMinor = Math.min(
      walletBalanceMinor,
      Math.max(0, unlockedGrossMinor - payoutsCompletedMinor)
    );

    return {
      grossMinor,
      platformFeeMinor,
      payoutsCompletedMinor,
      refundsReversedMinor,
      walletBalanceMinor,
      escrowLockedMinor,
      clearingT4Minor,
      upcomingEscrowMinor,
      availablePayoutMinor,
      eventHoldings,
    };
  }

  public getPayouts(organizerId?: string): PayoutRequest[] {
    if (!organizerId) return [...this.payouts];
    return this.payouts.filter(p => p.organizerId === organizerId);
  }

  public syncRemoteWalletData(
    organizerId: string,
    remotePayouts: PayoutRequest[],
    remoteLedger: LedgerEntry[]
  ): void {
    if (Array.isArray(remotePayouts) && remotePayouts.length > 0) {
      const otherPayouts = this.payouts.filter(p => p.organizerId !== organizerId);
      const merged = [...remotePayouts, ...otherPayouts];
      this.payouts = merged;
      saveToStorage('payouts', this.payouts);
    }
    if (Array.isArray(remoteLedger) && remoteLedger.length > 0) {
      const otherLedger = this.ledger.filter(l => l.organizerId !== organizerId);
      const mergedLedger = [...remoteLedger, ...otherLedger];
      this.ledger = mergedLedger;
      saveToStorage('ledger', this.ledger);
    }
  }

  public requestPayout(organizerId: string, amountMinor: number, currency = 'ZAR'): PayoutRequest {
    const balance = this.getOrganizerBalance(organizerId);
    if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
      throw new Error('EFT withdrawal amount must be greater than zero.');
    }
    if (balance.availablePayoutMinor <= 0) {
      throw new Error(
        'EFT payouts unlock 4 business days after your event ends. All ticket proceeds remain safely held in your Nexora Wallet.'
      );
    }
    if (amountMinor > balance.availablePayoutMinor) {
      throw new Error(
        'Requested withdrawal exceeds your T+4 business-day cleared Nexora Wallet balance.'
      );
    }

    const organizer = this.organizers.find(o => o.id === organizerId);
    const bankName = organizer?.bankDetails?.bankName?.trim();
    const accountNumber = organizer?.bankDetails?.accountNumber?.trim();
    if (!bankName || !accountNumber || !this.hasConfirmedBankDetails(organizerId)) {
      throw new Error(
        'Add and confirm your settlement bank account details in Bank Details before initiating an EFT payout.'
      );
    }

    const destination = `${bankName} ••••${accountNumber.slice(-4)}`;

    const req: PayoutRequest = {
      id: 'pay-' + Date.now(),
      organizerId,
      amountMinor,
      currency,
      status: 'pending',
      requestedAt: new Date().toISOString(),
      destinationAccount: destination,
      payoutRail: 'eft',
      settlementUnlockAt: new Date().toISOString(),
    };

    this.payouts.unshift(req);
    saveToStorage('payouts', this.payouts);

    const payoutLedgerEntry: LedgerEntry = {
      id: 'ledg-' + Date.now() + '-payout',
      organizerId,
      type: 'payout_transfer',
      debitMinor: amountMinor,
      creditMinor: 0,
      currency,
      description: `T+4 EFT settlement withdrawal to ${destination}`,
      timestamp: new Date().toISOString(),
    };
    this.ledger.unshift(payoutLedgerEntry);
    saveToStorage('ledger', this.ledger);

    this.logActivity({
      type: 'purchase',
      title: 'Organizer EFT Payout Initiated',
      description: `Requested ${currency} ${(amountMinor / 100).toFixed(2)} EFT settlement from Nexora Wallet to ${destination}`,
      actor: organizer?.name || 'Organizer',
    });

    return req;
  }

  public markPayoutStatus(
    payoutId: string,
    status: PayoutRequest['status'],
    transferReference?: string,
    eftProvider?: string
  ): PayoutRequest | null {
    const idx = this.payouts.findIndex(p => p.id === payoutId);
    if (idx === -1) return null;
    const isSettled = status === 'processed' || status === 'approved' || status === 'completed' || status === 'processing';
    const updated: PayoutRequest = {
      ...this.payouts[idx],
      status,
      processedAt: isSettled ? new Date().toISOString() : this.payouts[idx].processedAt,
      transactionReference: transferReference || this.payouts[idx].transactionReference,
      eftProvider: eftProvider || this.payouts[idx].eftProvider,
      destinationAccount:
        transferReference && !this.payouts[idx].destinationAccount.includes(transferReference)
          ? `${this.payouts[idx].destinationAccount} · Ref ${transferReference}`
          : this.payouts[idx].destinationAccount,
    };
    this.payouts[idx] = updated;
    saveToStorage('payouts', this.payouts);
    return updated;
  }

  // Team Management
  public getTeamMembers(organizationId: string): TeamMember[] {
    return this.teamMembers.filter(m => m.organizationId === organizationId);
  }

  public addTeamMember(organizationId: string, name: string, email: string, role: TeamMember['role']): TeamMember {
    const member: TeamMember = {
      id: 'tm-' + Date.now(),
      organizationId,
      name,
      email,
      role,
      invitedAt: new Date().toISOString(),
      status: 'active',
    };
    this.teamMembers.push(member);
    saveToStorage('team', this.teamMembers);
    return member;
  }

  public removeTeamMember(memberId: string): void {
    this.teamMembers = this.teamMembers.filter(m => m.id !== memberId);
    saveToStorage('team', this.teamMembers);
  }

  // Subscriptions
  public updateOrganizerSubscription(organizerId: string, plan: 'starter' | 'growth' | 'business'): void {
    const org = this.organizers.find(o => o.id === organizerId);
    if (org) {
      org.subscriptionPlan = plan;
      if (plan === 'starter') org.commissionRate = 0.05;
      else if (plan === 'growth') org.commissionRate = 0.045;
      else if (plan === 'business') org.commissionRate = 0.035;
      saveToStorage('organizers', this.organizers);
    }
  }

  // Launch Gates
  public getLaunchGates(): CountryLaunchGate[] {
    return [...this.launchGates];
  }

  public toggleLaunchGateCheck(countryCode: string, field: keyof CountryLaunchGate): void {
    const gate = this.launchGates.find(g => g.countryCode === countryCode);
    if (gate && typeof gate[field] === 'boolean') {
      (gate[field] as any) = !(gate[field] as boolean);
      saveToStorage('launch_gates', this.launchGates);
    }
  }

  public authorizeCountryPaidSales(countryCode: string, authorized: boolean): void {
    const gate = this.launchGates.find(g => g.countryCode === countryCode);
    if (gate) {
      gate.paidSalesAuthorized = authorized;
      saveToStorage('launch_gates', this.launchGates);
    }
  }

  // Webhook Logs
  public simulateIncomingWebhook(
    provider: WebhookLog['provider'],
    eventId: string,
    signatureValid: boolean,
    amountMinor: number,
    currency: string
  ): { success: boolean; message: string; log: WebhookLog } {
    const isDuplicate = this.webhookLogs.some(w => w.eventId === eventId && w.status === 'processed');

    let status: WebhookLog['status'] = 'processed';
    let message = 'Webhook verified and processed idempotently.';

    if (!signatureValid) {
      status = 'signature_mismatch';
      message = 'REJECTED: HMAC signature mismatch. Security alarm triggered.';
    } else if (isDuplicate) {
      status = 'replayed_duplicate';
      message = 'IDEMPOTENT SKIP: Event ID previously processed. Duplicate ticket issuance prevented.';
    }

    const log: WebhookLog = {
      id: generateUniqueId('wh'),
      provider,
      eventId,
      eventSignature: generateHmacFingerprint(),
      status,
      receivedAt: new Date().toISOString(),
      payloadSummary: `Charge authorization notification for ${currency} ${(amountMinor / 100).toFixed(2)}`,
      amountMinor,
      currency,
    };

    this.webhookLogs.unshift(log);
    saveToStorage('webhooks', this.webhookLogs);

    return { success: status === 'processed', message, log };
  }

  public getWebhookLogs(): WebhookLog[] {
    return [...this.webhookLogs];
  }

  // Organizers
  public getOrganizers(): OrganizerProfile[] {
    return [...this.organizers];
  }

  public updateOrganizerVerification(organizerId: string, status: 'verified' | 'rejected' | 'pending_kyc'): void {
    const org = this.organizers.find(o => o.id === organizerId);
    if (org) {
      org.verificationStatus = status;
      org.verified = status === 'verified';
      saveToStorage('organizers', this.organizers);
    }
  }

  public getOrganizer(organizerId: string): OrganizerProfile | undefined {
    return this.organizers.find(o => o.id === organizerId);
  }

  public hasConfirmedBankDetails(organizerId: string): boolean {
    const org = this.organizers.find(o => o.id === organizerId);
    if (!org) return false;
    const bankName = org.bankDetails?.bankName?.trim() || '';
    const accountHolder = org.bankDetails?.accountHolder?.trim() || '';
    const accountNumber = org.bankDetails?.accountNumber?.trim() || '';
    const isConfirmed = org.bankDetails?.confirmed === true;
    return Boolean(bankName.length >= 2 && accountHolder.length >= 2 && accountNumber.length >= 5 && isConfirmed);
  }

  public canOrganizerReceivePayment(
    event?: Event | null,
    totalMinor?: number
  ): { allowed: boolean; reason?: string } {
    if (!event) {
      return { allowed: false, reason: 'Event record not found.' };
    }
    if (typeof totalMinor === 'number' && totalMinor <= 0) {
      return { allowed: true };
    }
    if (typeof totalMinor !== 'number') {
      const hasPaidTier = event.tickets.some(t => t.priceMinor > 0);
      if (!hasPaidTier) return { allowed: true };
    }

    const org = this.organizers.find(o => o.id === event.organizer.id);
    if (org) {
      if (!this.hasConfirmedBankDetails(org.id)) {
        return {
          allowed: false,
          reason:
            'Ticket payments are paused until the organizer adds and confirms their settlement bank account details.',
        };
      }
      return { allowed: true };
    }

    if (SHOWCASE_EVENT_IDS.has(event.id)) {
      return { allowed: true };
    }

    const hasEventPayout = Boolean(
      event.payoutSettings?.bankName?.trim() &&
        event.payoutSettings?.accountNumber?.trim().length >= 5 &&
        (event.payoutSettings?.accountHolder?.trim() || event.organizer.name)
    );
    if (!hasEventPayout) {
      return {
        allowed: false,
        reason:
          'Ticket payments are paused until the organizer adds and confirms their settlement bank account details.',
      };
    }

    return { allowed: true };
  }

  public updateOrganizerProfile(organizerId: string, updates: Partial<OrganizerProfile>): OrganizerProfile | null {
    const idx = this.organizers.findIndex(o => o.id === organizerId);
    if (idx === -1) return null;
    
    const existing = this.organizers[idx];
    const nextBankDetails = updates.bankDetails
      ? {
          ...existing.bankDetails,
          ...updates.bankDetails,
          confirmed:
            updates.bankDetails.confirmed ??
            Boolean(
              updates.bankDetails.bankName?.trim() &&
                updates.bankDetails.accountHolder?.trim() &&
                updates.bankDetails.accountNumber?.trim().length >= 5
            ),
          confirmedAt:
            updates.bankDetails.confirmed || updates.bankDetails.confirmed === undefined
              ? updates.bankDetails.confirmedAt || new Date().toISOString()
              : undefined,
        }
      : existing.bankDetails;

    const updated: OrganizerProfile = {
      ...existing,
      ...updates,
      bankDetails: nextBankDetails,
      socialLinks: {
        ...(existing.socialLinks || {}),
        ...(updates.socialLinks || {})
      }
    };
    
    this.organizers[idx] = updated;
    saveToStorage('organizers', this.organizers);

    if (updates.bankDetails?.accountNumber) {
      const bankChanged =
        updates.bankDetails.bankName !== existing.bankDetails?.bankName ||
        updates.bankDetails.accountNumber !== existing.bankDetails?.accountNumber ||
        updates.bankDetails.accountHolder !== existing.bankDetails?.accountHolder ||
        updates.bankDetails.confirmed !== existing.bankDetails?.confirmed;
      if (bankChanged && nextBankDetails.confirmed) {
        this.events = this.events.map(ev =>
          ev.organizer.id === organizerId
            ? {
                ...ev,
                payoutSettings: {
                  bankName: nextBankDetails.bankName,
                  accountNumber: nextBankDetails.accountNumber,
                  accountHolder: nextBankDetails.accountHolder,
                  currency: ev.currency,
                },
              }
            : ev
        );
        saveToStorage('events', this.events);

        const masked = `••••${nextBankDetails.accountNumber.slice(-4)}`;
        this.logActivity({
          type: 'profile',
          title: 'Settlement Bank Details Confirmed',
          description: `${updated.name} confirmed payout account ${nextBankDetails.bankName} (${masked})`,
          actor: updated.name,
        });
      }
    }

    // If name changed, update the events where this organizer is assigned so events display the new name
    if (updates.name && updates.name !== existing.name) {
      this.events = this.events.map(ev => {
        if (ev.organizer.id === organizerId) {
          return {
            ...ev,
            organizer: {
              ...ev.organizer,
              name: updates.name!
            }
          };
        }
        return ev;
      });
      saveToStorage('events', this.events);
    }

    this.logActivity({
      type: 'profile',
      title: 'Organizer Profile Updated',
      description: `Updated business branding, contacts, and bank settlement details for ${updated.name}`,
      actor: updated.name,
    });

    return updated;
  }

  private mergeSyncedOrganizerProfile(remoteOrg: OrganizerProfile, replacedLocalOrgId?: string): OrganizerProfile {
    const emailLower = remoteOrg.email.trim().toLowerCase();
    const matchIdx = this.organizers.findIndex(
      (o) =>
        o.id === remoteOrg.id ||
        (replacedLocalOrgId && o.id === replacedLocalOrgId) ||
        (emailLower && o.email.trim().toLowerCase() === emailLower && !isValidUuid(o.id))
    );

    const oldId = matchIdx !== -1 ? this.organizers[matchIdx].id : replacedLocalOrgId;
    if (matchIdx !== -1) {
      this.organizers[matchIdx] = {
        ...this.organizers[matchIdx],
        ...remoteOrg,
        bankDetails: {
          ...this.organizers[matchIdx].bankDetails,
          ...remoteOrg.bankDetails,
        },
      };
    } else {
      this.organizers.unshift(remoteOrg);
    }

    this.organizers = this.organizers.filter((o, idx) => {
      if (o.id === remoteOrg.id) return idx === this.organizers.findIndex((x) => x.id === remoteOrg.id);
      if (emailLower && o.email.trim().toLowerCase() === emailLower && !isValidUuid(o.id)) return false;
      return true;
    });
    saveToStorage('organizers', this.organizers);

    if (
      this.currentUser &&
      (this.currentUser.organizationId === oldId ||
        (emailLower && this.currentUser.email.trim().toLowerCase() === emailLower && this.currentUser.role !== 'attendee'))
    ) {
      this.currentUser = {
        ...this.currentUser,
        organizationId: remoteOrg.id,
      };
      saveToStorage('auth_user', this.currentUser);
    }

    if (oldId && oldId !== remoteOrg.id) {
      this.events = this.events.map((ev) =>
        ev.organizer.id === oldId
          ? {
              ...ev,
              organizer: {
                ...ev.organizer,
                id: remoteOrg.id,
                name: remoteOrg.name,
                verified: remoteOrg.verified,
              },
            }
          : ev
      );
      saveToStorage('events', this.events);
    }

    return this.getOrganizer(remoteOrg.id) || remoteOrg;
  }

  public async ensureOrganizerProfileAsync(user?: AuthUser | null): Promise<OrganizerProfile | null> {
    const activeUser = user || this.currentUser;
    if (isSupabaseConfigured()) {
      const localExisting = activeUser ? this.ensureOrganizerForUser(activeUser) : this.organizers[0];
      const res = await ensureOrganizerProfileInSupabase({
        organizerId: localExisting?.id,
        name: localExisting?.name || (activeUser?.name ? `${activeUser.name} Events` : undefined),
        legalEntityName: localExisting?.legalEntityName,
        email: localExisting?.email || activeUser?.email,
        phone: localExisting?.phone || activeUser?.phone,
        country: localExisting?.country || activeUser?.country,
        city: localExisting?.city || activeUser?.city,
      });
      if (res.synced && res.organizer) {
        return this.mergeSyncedOrganizerProfile(res.organizer, localExisting?.id);
      }
    }
    return activeUser ? this.ensureOrganizerForUser(activeUser) : this.organizers[0] || null;
  }

  public async updateOrganizerProfileAsync(
    organizerId: string,
    updates: Partial<OrganizerProfile>
  ): Promise<{ synced: boolean; organizer: OrganizerProfile | null; error?: string }> {
    const localResult = this.updateOrganizerProfile(organizerId, updates);

    if (isSupabaseConfigured()) {
      const res = await updateOrganizerProfileInSupabase(
        organizerId,
        updates,
        this.currentUser || undefined
      );
      if (!res.synced) {
        return {
          synced: false,
          organizer: localResult,
          error: res.error || 'Failed to sync organizer profile with Supabase.',
        };
      }
      if (res.organizer) {
        const merged = this.mergeSyncedOrganizerProfile(res.organizer, organizerId);
        return { synced: true, organizer: merged };
      }
    }

    return { synced: false, organizer: localResult };
  }

  // Third-Party Integrations
  public getOrganizerIntegrations(organizerId: string): ThirdPartyIntegration[] {
    if (!this.integrations[organizerId]) {
      this.integrations[organizerId] = JSON.parse(JSON.stringify(INITIAL_THIRD_PARTY_INTEGRATIONS));
      saveToStorage('integrations_map', this.integrations);
    }
    return [...this.integrations[organizerId]];
  }

  public updateOrganizerIntegration(organizerId: string, integrationId: string, updates: Partial<ThirdPartyIntegration>): ThirdPartyIntegration | null {
    const list = this.getOrganizerIntegrations(organizerId);
    const idx = list.findIndex(i => i.id === integrationId);
    if (idx === -1) return null;

    const existing = list[idx];
    const updated: ThirdPartyIntegration = {
      ...existing,
      ...updates,
      config: {
        ...existing.config,
        ...(updates.config || {})
      },
      lastSyncedAt: new Date().toISOString()
    };

    list[idx] = updated;
    this.integrations[organizerId] = list;
    saveToStorage('integrations_map', this.integrations);

    this.logActivity({
      type: 'integration',
      title: `Integration Configured: ${updated.name}`,
      description: `Updated credentials and automated sync settings (${updated.status})`,
      actor: this.getOrganizer(organizerId)?.name || 'Organizer',
    });

    return updated;
  }

  public toggleIntegrationStatus(organizerId: string, integrationId: string): ThirdPartyIntegration | null {
    const list = this.getOrganizerIntegrations(organizerId);
    const item = list.find(i => i.id === integrationId);
    if (!item) return null;

    const newStatus = item.status === 'connected' ? 'disconnected' : 'connected';
    return this.updateOrganizerIntegration(organizerId, integrationId, {
      status: newStatus,
      lastSyncedAt: newStatus === 'connected' ? new Date().toISOString() : item.lastSyncedAt
    });
  }

  public syncServerIntegrationStatus(
    organizerId: string,
    stripeStatus: { configured: boolean; active: boolean; status: string }
  ): ThirdPartyIntegration[] {
    const list = this.getOrganizerIntegrations(organizerId);
    const stripeIdx = list.findIndex(i => i.id === 'stripe');
    if (stripeIdx !== -1) {
      const existing = list[stripeIdx];
      list[stripeIdx] = {
        ...existing,
        status: stripeStatus.active ? 'connected' : 'disconnected',
        badge: stripeStatus.active
          ? stripeStatus.status === 'test'
            ? 'Stripe Test Active'
            : 'Live Gateway Active'
          : stripeStatus.status === 'expired'
            ? 'Secret Key Expired'
            : 'Key Pending',
        config: {
          ...existing.config,
          mode: stripeStatus.active && stripeStatus.status === 'test' ? 'sandbox' : stripeStatus.configured ? 'live' : 'sandbox',
          autoSync: stripeStatus.active,
        },
        lastSyncedAt: stripeStatus.active ? new Date().toISOString() : existing.lastSyncedAt,
      };
      this.integrations[organizerId] = list;
      saveToStorage('integrations_map', this.integrations);
    }
    return [...list];
  }

  // Custom Webhook Management
  public getCustomWebhooks(organizerId: string): CustomWebhookEndpoint[] {
    if (!this.customWebhooks[organizerId]) {
      this.customWebhooks[organizerId] = JSON.parse(JSON.stringify(INITIAL_CUSTOM_WEBHOOKS));
      saveToStorage('custom_webhooks_map', this.customWebhooks);
    }
    return [...this.customWebhooks[organizerId]];
  }

  public createCustomWebhook(organizerId: string, webhook: Omit<CustomWebhookEndpoint, 'id' | 'createdAt'>): CustomWebhookEndpoint {
    if (!isSafeHttpsUrl(webhook.url)) {
      throw new Error('Webhook endpoint URL must use HTTPS and point to a public host.');
    }
    const list = this.getCustomWebhooks(organizerId);
    const created: CustomWebhookEndpoint = {
      ...webhook,
      id: generateUniqueId('wh'),
      createdAt: new Date().toISOString(),
      lastResponseCode: 200,
      lastLatencyMs: 32,
      lastTriggeredAt: new Date().toISOString()
    };

    list.unshift(created);
    this.customWebhooks[organizerId] = list;
    saveToStorage('custom_webhooks_map', this.customWebhooks);

    this.logActivity({
      type: 'webhook',
      title: `Webhook Endpoint Created: ${created.name}`,
      description: `Subscribed to ${created.events.length} event types at ${created.url}`,
      actor: this.getOrganizer(organizerId)?.name || 'Organizer',
    });

    return created;
  }

  public deleteCustomWebhook(organizerId: string, webhookId: string): boolean {
    const list = this.getCustomWebhooks(organizerId);
    const filtered = list.filter(w => w.id !== webhookId);
    this.customWebhooks[organizerId] = filtered;
    saveToStorage('custom_webhooks_map', this.customWebhooks);
    return true;
  }

  public toggleCustomWebhook(organizerId: string, webhookId: string): boolean {
    const list = this.getCustomWebhooks(organizerId);
    const item = list.find(w => w.id === webhookId);
    if (!item) return false;
    item.active = !item.active;
    this.customWebhooks[organizerId] = list;
    saveToStorage('custom_webhooks_map', this.customWebhooks);
    return true;
  }

  public getWebhookDeliveryLogs(organizerId: string): WebhookDeliveryLog[] {
    if (!this.webhookDeliveryLogs[organizerId]) {
      this.webhookDeliveryLogs[organizerId] = JSON.parse(JSON.stringify(INITIAL_WEBHOOK_DELIVERY_LOGS));
      saveToStorage('webhook_delivery_logs_map', this.webhookDeliveryLogs);
    }
    return [...this.webhookDeliveryLogs[organizerId]];
  }

  public triggerWebhookTestPing(organizerId: string, webhookId: string): { success: boolean; statusCode: number; latencyMs: number; message: string; responseBody: string } {
    const webhooks = this.getCustomWebhooks(organizerId);
    const target = webhooks.find(w => w.id === webhookId) || webhooks[0];
    const latencyMs = 28;
    const testEvent = target?.events[0] || 'ticket.purchased';

    const orgName = this.getOrganizer(organizerId)?.name || 'Organizer Workspace';
    const samplePayload = {
      event: testEvent,
      timestamp: new Date().toISOString(),
      environment: 'production',
      organizer: {
        id: organizerId,
        name: orgName
      },
      data: {
        ticketReference: 'NX-PING-' + generateRandomDigits(5),
        tier: 'Ping Verification',
        status: 'ok'
      }
    };

    const newLog: WebhookDeliveryLog = {
      id: generateUniqueId('log'),
      endpointId: target ? target.id : 'unknown',
      endpointName: target ? target.name : 'Simulated Endpoint',
      event: testEvent,
      timestamp: new Date().toISOString(),
      statusCode: 200,
      latencyMs,
      payloadSnippet: JSON.stringify(samplePayload),
      success: true,
    };

    const logs = this.getWebhookDeliveryLogs(organizerId);
    logs.unshift(newLog);
    if (logs.length > 50) logs.pop();
    this.webhookDeliveryLogs[organizerId] = logs;
    saveToStorage('webhook_delivery_logs_map', this.webhookDeliveryLogs);

    if (target) {
      target.lastTriggeredAt = new Date().toISOString();
      target.lastResponseCode = 200;
      target.lastLatencyMs = latencyMs;
      saveToStorage('custom_webhooks_map', this.customWebhooks);
    }

    return {
      success: true,
      statusCode: 200,
      latencyMs,
      message: `HTTP 200 OK — Handshake acknowledged in ${latencyMs}ms`,
      responseBody: JSON.stringify({ received: true, event: testEvent, processedAt: new Date().toISOString() }, null, 2)
    };
  }

  // Orders
  public getOrders(): Order[] {
    return [...this.orders];
  }

  // Venue RFPs
  public getVenueRFPs(): VenueRFP[] {
    return [...this.venueRFPs];
  }

  public createVenueRFP(rfp: Omit<VenueRFP, 'id' | 'submittedAt'>): VenueRFP {
    const created: VenueRFP = {
      ...rfp,
      id: 'rfp-' + Date.now(),
      submittedAt: new Date().toISOString(),
    };
    this.venueRFPs.unshift(created);
    saveToStorage('venue_rfps', this.venueRFPs);

    this.logActivity({
      type: 'rfp',
      title: 'New Venue RFP Submitted',
      description: `RFP submitted to ${created.venueName} for ${created.expectedAttendees} attendees`,
      actor: created.contactPerson || 'Event Organizer',
    });

    return created;
  }

  // Marketing Campaigns
  public getMarketingCampaigns(): MarketingCampaign[] {
    return [...this.marketingCampaigns];
  }

  public createMarketingCampaign(camp: Omit<MarketingCampaign, 'id'>): MarketingCampaign {
    const created: MarketingCampaign = {
      ...camp,
      id: 'camp-' + Date.now(),
    };
    this.marketingCampaigns.unshift(created);
    saveToStorage('campaigns', this.marketingCampaigns);

    this.logActivity({
      type: 'campaign',
      title: 'Marketing Campaign Launched',
      description: `Campaign "${created.title}" launched to ${created.audience}`,
      actor: 'Marketing Team',
    });

    return created;
  }

  // Priority Tasks
  public getPriorityTasks(): PriorityTask[] {
    return [...this.priorityTasks];
  }

  public resolvePriorityTask(taskId: string): void {
    const task = this.priorityTasks.find(t => t.id === taskId);
    if (task) {
      task.resolved = true;
      saveToStorage('tasks', this.priorityTasks);
    }
  }

  // Activity Feed
  public getActivityFeed(): ActivityFeedItem[] {
    return [...this.activityFeed];
  }

  public logActivity(item: Omit<ActivityFeedItem, 'id' | 'timestamp'>): void {
    const created: ActivityFeedItem = {
      ...item,
      id: 'act-' + Date.now(),
      timestamp: new Date().toISOString(),
    };
    this.activityFeed.unshift(created);
    if (this.activityFeed.length > 50) this.activityFeed.pop();
    saveToStorage('activity', this.activityFeed);
  }

  // Add agenda session
  public addAgendaSession(eventId: string, session: { time: string; title: string; description?: string; speaker?: string; stage?: string }): void {
    const evt = this.getEventById(eventId);
    if (evt) {
      if (!evt.agenda) evt.agenda = [];
      evt.agenda.push(session);
      saveToStorage('events', this.events);

      this.logActivity({
        type: 'session',
        title: 'Programme Session Added',
        description: `Session "${session.title}" scheduled for ${evt.title} (${session.time})`,
        actor: session.speaker || 'Event Manager',
      });
    }
  }

  // Authentication & Session
  public getCurrentUser(): AuthUser | null {
    return this.currentUser;
  }

  public ensureOrganizerForUser(user: AuthUser): OrganizerProfile {
    const orgId = user.organizationId || 'org-' + user.id.slice(0, 8);
    const existing = this.organizers.find(o => o.id === orgId || o.email.toLowerCase() === user.email.toLowerCase());
    if (existing) {
      return existing;
    }
    const created: OrganizerProfile = {
      id: orgId,
      name: user.name ? `${user.name} Events` : 'My Event Organization',
      legalEntityName: '',
      email: user.email,
      phone: user.phone || '',
      country: user.country || 'ZA',
      city: user.city || '',
      verified: false,
      verificationStatus: 'pending_kyc',
      subscriptionPlan: 'starter',
      commissionRate: 0.05,
      bankDetails: {
        bankName: '',
        accountNumber: '',
        accountHolder: user.name || '',
        branchCode: '',
        accountType: 'Business Cheque',
        confirmed: false,
      },
    };
    this.organizers.unshift(created);
    saveToStorage('organizers', this.organizers);
    return created;
  }

  public setCurrentUser(user: AuthUser | null): void {
    this.currentUser = user;
    saveToStorage('auth_user', this.currentUser);
    if (user) {
      // Register / update user in real-time platform directory
      const idx = this.platformUsers.findIndex(
        u => u.id === user.id || u.email.toLowerCase() === user.email.toLowerCase()
      );
      const now = new Date().toISOString();
      if (idx === -1) {
        this.platformUsers.unshift({
          ...user,
          status: user.status || 'active',
          registeredAt: user.registeredAt || now,
          lastLoginAt: now,
        });
      } else {
        this.platformUsers[idx] = {
          ...this.platformUsers[idx],
          ...user,
          lastLoginAt: now,
        };
      }
      saveToStorage('platform_users', this.platformUsers);

      if (user.role === 'organizer') {
        const org = this.ensureOrganizerForUser(user);
        if (user.organizationId !== org.id) {
          user.organizationId = org.id;
          this.currentUser = user;
          saveToStorage('auth_user', this.currentUser);
        }
      }

      this.logActivity({
        type: 'checkin',
        title: 'User Authenticated',
        description: `${user.name} logged in as ${user.role}`,
        actor: user.name,
      });
    }
  }

  public logout(): void {
    this.currentUser = null;
    saveToStorage('auth_user', null);
  }

  // =========================================================================
  // User Management & Security Operations
  // =========================================================================
  public getUsers(): AuthUser[] {
    return [...this.platformUsers];
  }

  public getUserById(id: string): AuthUser | undefined {
    return this.platformUsers.find(
      u => u.id === id || u.email.toLowerCase() === id.toLowerCase()
    );
  }

  public updateUser(id: string, updates: Partial<AuthUser>): AuthUser | null {
    const idx = this.platformUsers.findIndex(
      u => u.id === id || u.email.toLowerCase() === id.toLowerCase()
    );
    if (idx === -1) return null;

    const existing = this.platformUsers[idx];
    const updated: AuthUser = {
      ...existing,
      ...updates,
    };

    this.platformUsers[idx] = updated;
    saveToStorage('platform_users', this.platformUsers);

    return updated;
  }

  public suspendUser(id: string, reason: string): boolean {
    const user = this.getUserById(id);
    if (!user) return false;

    this.updateUser(user.id, {
      status: 'suspended',
      suspensionReason: reason,
      riskScore: Math.max(user.riskScore || 0, 80),
    });

    this.logActivity({
      type: 'profile',
      title: 'User Account Suspended',
      description: `Account for ${user.name} (${user.email}) suspended by Super Admin. Reason: ${reason}`,
      actor: 'Super Admin',
    });

    return true;
  }

  public unsuspendUser(id: string): boolean {
    const user = this.getUserById(id);
    if (!user) return false;

    this.updateUser(user.id, {
      status: 'active',
      suspensionReason: undefined,
      riskScore: Math.min(user.riskScore || 20, 20),
    });

    this.logActivity({
      type: 'profile',
      title: 'User Account Reinstated',
      description: `Account suspension lifted for ${user.name} (${user.email}) by Super Admin.`,
      actor: 'Super Admin',
    });

    return true;
  }

  public resetUserRole(id: string, newRole: AuthUser['role']): boolean {
    const user = this.getUserById(id);
    if (!user) return false;

    const oldRole = user.role;
    this.updateUser(user.id, { role: newRole });

    this.logActivity({
      type: 'profile',
      title: 'User Role Reset',
      description: `Role for ${user.name} updated from ${oldRole} to ${newRole} by Super Admin.`,
      actor: 'Super Admin',
    });

    return true;
  }

  public getUserOrders(userEmailOrId: string): Order[] {
    const target = userEmailOrId.toLowerCase();
    const user = this.getUserById(userEmailOrId);
    const userEmail = user?.email.toLowerCase() || target;
    const userName = user?.name.toLowerCase() || '';

    return this.orders.filter(o => 
      o.customerEmail.toLowerCase() === userEmail ||
      (userName && o.customerName.toLowerCase() === userName) ||
      o.id.toLowerCase() === target
    );
  }

  public getUserTickets(userEmailOrId: string): Ticket[] {
    const target = userEmailOrId.toLowerCase();
    const user = this.getUserById(userEmailOrId);
    const userEmail = user?.email.toLowerCase() || target;
    const userName = user?.name.toLowerCase() || '';

    return this.tickets.filter(t => 
      t.attendeeEmail.toLowerCase() === userEmail ||
      (userName && t.attendeeName.toLowerCase().includes(userName)) ||
      t.id.toLowerCase() === target
    );
  }

  public getUserLedgerEntries(userEmailOrId: string): LedgerEntry[] {
    const userOrders = this.getUserOrders(userEmailOrId);
    const orderIds = new Set(userOrders.map(o => o.id));
    return this.ledger.filter(l => (l.orderId && orderIds.has(l.orderId)));
  }

  // ==========================================
  // WAITLIST MANAGEMENT
  // ==========================================
  public getWaitlist(): WaitlistEntry[] {
    return [...this.waitlist];
  }

  public getWaitlistForEvent(eventId: string): WaitlistEntry[] {
    return this.waitlist.filter(w => w.eventId === eventId);
  }

  public isOnWaitlist(eventId: string, email: string): boolean {
    if (!email) return false;
    const lower = email.trim().toLowerCase();
    return this.waitlist.some(w => w.eventId === eventId && w.email.trim().toLowerCase() === lower);
  }

  public joinWaitlist(params: {
    eventId: string;
    eventTitle: string;
    email: string;
    name?: string;
    tierId?: string;
    tierName?: string;
    phone?: string;
  }): { success: boolean; entry: WaitlistEntry; message: string; isNew: boolean } {
    const cleanEmail = params.email.trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      throw new Error('Please enter a valid email address to join the waitlist.');
    }
    
    // Check if already registered on waitlist for this event
    const existing = this.waitlist.find(
      w => w.eventId === params.eventId && w.email.trim().toLowerCase() === cleanEmail
    );

    if (existing) {
      return {
        success: true,
        entry: existing,
        message: `You are already registered on the waitlist at position #${existing.position}.`,
        isNew: false
      };
    }

    const eventWaitlist = this.waitlist.filter(w => w.eventId === params.eventId);
    const nextPosition = eventWaitlist.length + 1;

    const newEntry: WaitlistEntry = {
      id: generateUniqueId('wait'),
      eventId: params.eventId,
      eventTitle: params.eventTitle,
      email: cleanEmail,
      name: sanitizeText(params.name, 100) || cleanEmail.split('@')[0],
      tierId: params.tierId,
      tierName: params.tierName,
      phone: params.phone,
      joinedAt: new Date().toISOString(),
      status: 'waiting',
      position: nextPosition
    };

    this.waitlist = [newEntry, ...this.waitlist];
    saveToStorage('waitlist', this.waitlist);

    this.logActivity({
      type: 'purchase',
      title: 'Attendee Joined Waitlist',
      description: `${newEntry.name} (${cleanEmail}) joined waitlist for ${params.eventTitle} (Position #${nextPosition})`,
      actor: newEntry.name || 'Attendee'
    });

    return {
      success: true,
      entry: newEntry,
      message: `You've joined the waitlist at position #${nextPosition}! We'll email you immediately if tickets become available.`,
      isNew: true
    };
  }

  // ==========================================
  // COMMUNITY PULSE HIGHLIGHTS
  // ==========================================
  public getCommunityHighlights(): CommunityHighlight[] {
    return [...this.communityHighlights];
  }

  public likeCommunityHighlight(id: string): CommunityHighlight | null {
    const item = this.communityHighlights.find(h => h.id === id);
    if (!item) return null;

    const userLiked = !item.userLiked;
    const likesCount = userLiked ? item.likesCount + 1 : Math.max(0, item.likesCount - 1);

    item.userLiked = userLiked;
    item.likesCount = likesCount;

    saveToStorage('community_highlights', this.communityHighlights);
    return { ...item };
  }

  // ==========================================
  // WAITLIST RECLAMATION AUTOMATION ENGINE
  // ==========================================
  public triggerWaitlistReclamation(eventId: string, ticketCount: number = 1): {
    reclaimed: WaitlistEntry[];
    message: string;
  } {
    const event = this.getEventById(eventId);
    const waitingEntries = this.waitlist
      .filter(w => w.eventId === eventId && w.status === 'waiting')
      .sort((a, b) => a.position - b.position);

    if (waitingEntries.length === 0) {
      return {
        reclaimed: [],
        message: 'No attendees currently waiting in queue for this event.'
      };
    }

    const toNotify = waitingEntries.slice(0, ticketCount);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 2 * 60 * 60 * 1000); // 2 hours

    toNotify.forEach(entry => {
      const claimToken = generateClaimToken();
      entry.status = 'notified';
      entry.claimToken = claimToken;
      entry.notifiedAt = now.toISOString();
      entry.claimExpiresAt = expiresAt.toISOString();
      entry.notificationDispatchLog = {
        emailSent: true,
        smsSent: Boolean(entry.phone),
        provider: 'SendGrid',
        messageId: generateUniqueId('sg-msg')
      };

      this.logActivity({
        type: 'purchase',
        title: 'Waitlist Allocation Released',
        description: `Exclusive 2-hour claim token issued to ${entry.name} (${entry.email}) for ${event?.title || entry.eventTitle}. Token: ${claimToken}`,
        actor: 'Waitlist Engine'
      });
    });

    saveToStorage('waitlist', this.waitlist);

    return {
      reclaimed: toNotify,
      message: `Released ${toNotify.length} exclusive ticket reservation(s) via automated SendGrid/Twilio notification! 2-hour claim window started.`
    };
  }

  public claimWaitlistTicket(claimToken: string): {
    success: boolean;
    entry?: WaitlistEntry;
    event?: Event;
    message: string;
  } {
    const entry = this.waitlist.find(w => w.claimToken === claimToken);
    if (!entry) {
      return { success: false, message: 'Invalid or expired waitlist claim token.' };
    }

    if (entry.status === 'claimed') {
      return { success: false, entry, message: 'This waitlist ticket allocation has already been claimed.' };
    }

    if (entry.claimExpiresAt && new Date(entry.claimExpiresAt).getTime() < Date.now()) {
      entry.status = 'expired';
      saveToStorage('waitlist', this.waitlist);
      return { success: false, entry, message: 'Your 2-hour waitlist claim window has expired. The ticket rolled over to the next attendee in line.' };
    }

    const event = this.getEventById(entry.eventId);
    return {
      success: true,
      entry,
      event,
      message: 'Waitlist ticket allocation verified! Complete checkout before the countdown timer expires.'
    };
  }

  public markWaitlistClaimed(claimToken: string): boolean {
    const entry = this.waitlist.find(w => w.claimToken === claimToken);
    if (!entry) return false;
    entry.status = 'claimed';
    entry.claimedAt = new Date().toISOString();
    saveToStorage('waitlist', this.waitlist);
    return true;
  }

  public getActiveClaimForUser(email?: string): WaitlistEntry | undefined {
    if (!email) return undefined;
    const lower = email.trim().toLowerCase();
    const now = Date.now();
    return this.waitlist.find(w => 
      w.email.trim().toLowerCase() === lower &&
      w.status === 'notified' &&
      w.claimExpiresAt &&
      new Date(w.claimExpiresAt).getTime() > now
    );
  }

  // ==========================================
  // CASHLESS RFID WRISTBAND MANAGEMENT
  // ==========================================
  public getCashlessWristbands(): CashlessWristband[] {
    return [...this.wristbands];
  }

  public getWristbandByUid(uid: string): CashlessWristband | undefined {
    return this.wristbands.find(w => w.uid.toLowerCase() === uid.trim().toLowerCase());
  }

  public getWristbandForAttendee(email: string): CashlessWristband | undefined {
    const lower = email.trim().toLowerCase();
    return this.wristbands.find(w => w.attendeeEmail.trim().toLowerCase() === lower);
  }

  public pairWristband(params: {
    uid: string;
    attendeeEmail: string;
    attendeeName: string;
    eventId: string;
    eventTitle: string;
    initialBalanceMinor?: number;
    currency?: string;
  }): CashlessWristband {
    const existing = this.getWristbandByUid(params.uid);
    if (existing) {
      existing.attendeeEmail = params.attendeeEmail;
      existing.attendeeName = params.attendeeName;
      existing.eventId = params.eventId;
      existing.eventTitle = params.eventTitle;
      saveToStorage('wristbands', this.wristbands);
      return existing;
    }

    const newWristband: CashlessWristband = {
      id: 'wb-' + Date.now().toString(36),
      uid: params.uid.toUpperCase(),
      attendeeEmail: params.attendeeEmail,
      attendeeName: params.attendeeName,
      eventId: params.eventId,
      eventTitle: params.eventTitle,
      balanceMinor: params.initialBalanceMinor || 0,
      currency: params.currency || 'ZAR',
      status: 'active',
      pinRequired: false,
      lastTappedAt: new Date().toISOString(),
      transactions: params.initialBalanceMinor ? [{
        id: 'wtx-' + Date.now().toString(36),
        type: 'topup',
        amountMinor: params.initialBalanceMinor,
        vendorName: 'Initial Cashless Top-up',
        timestamp: new Date().toISOString(),
        balanceAfterMinor: params.initialBalanceMinor
      }] : []
    };

    this.wristbands = [newWristband, ...this.wristbands];
    saveToStorage('wristbands', this.wristbands);
    return newWristband;
  }

  public topUpWristband(uid: string, amountMinor: number, paymentMethod: string): {
    success: boolean;
    wristband?: CashlessWristband;
    message: string;
  } {
    const wb = this.getWristbandByUid(uid);
    if (!wb) return { success: false, message: 'Wristband UID not recognized.' };

    wb.balanceMinor += amountMinor;
    wb.lastTappedAt = new Date().toISOString();
    wb.transactions.unshift({
      id: 'wtx-' + Date.now().toString(36),
      type: 'topup',
      amountMinor,
      vendorName: `Top-up via ${paymentMethod}`,
      timestamp: new Date().toISOString(),
      balanceAfterMinor: wb.balanceMinor
    });

    saveToStorage('wristbands', this.wristbands);

    this.recordTransaction({
      type: 'payment',
      amountMinor,
      currency: wb.currency,
      description: `Cashless RFID Wristband Top-up [${wb.uid}] - ${wb.attendeeName} via ${paymentMethod}`,
      reference: `NFC-TOPUP-${wb.uid}`
    });

    return {
      success: true,
      wristband: { ...wb },
      message: `Loaded funds onto wristband ${wb.uid} successfully! New balance: ${wb.currency} ${(wb.balanceMinor / 100).toFixed(2)}.`
    };
  }

  public chargeWristband(uid: string, amountMinor: number, vendorName: string): {
    success: boolean;
    wristband?: CashlessWristband;
    message: string;
  } {
    const wb = this.getWristbandByUid(uid);
    if (!wb) return { success: false, message: 'Wristband not paired.' };
    if (wb.status !== 'active') return { success: false, message: `Wristband is ${wb.status}.` };
    if (wb.balanceMinor < amountMinor) {
      return { 
        success: false, 
        wristband: wb, 
        message: `Insufficient funds. Balance: ${wb.currency} ${(wb.balanceMinor / 100).toFixed(2)}, Required: ${wb.currency} ${(amountMinor / 100).toFixed(2)}.` 
      };
    }

    wb.balanceMinor -= amountMinor;
    wb.lastTappedAt = new Date().toISOString();
    wb.transactions.unshift({
      id: 'wtx-' + Date.now().toString(36),
      type: 'purchase',
      amountMinor,
      vendorName,
      timestamp: new Date().toISOString(),
      balanceAfterMinor: wb.balanceMinor
    });

    saveToStorage('wristbands', this.wristbands);

    this.recordTransaction({
      type: 'payment',
      amountMinor,
      currency: wb.currency,
      description: `POS Tap Payment at ${vendorName} [${wb.uid}] - ${wb.attendeeName}`,
      reference: `POS-${wb.uid}-${Date.now().toString(36).slice(-4)}`
    });

    const posRewardTokens = Math.max(10, Math.round(amountMinor * 0.02));
    this.mintCreditTokens({
      email: wb.attendeeEmail,
      displayName: wb.attendeeName,
      tokensAmount: posRewardTokens,
      txType: 'mint_pos_reward',
      currency: wb.currency,
      eventId: wb.eventId,
      wristbandUid: wb.uid,
      description: `2% Cashless POS Loyalty Reward at ${vendorName} (+${posRewardTokens.toLocaleString()} NXR)`,
    });

    return {
      success: true,
      wristband: { ...wb },
      message: `Approved! ${wb.currency} ${(amountMinor / 100).toFixed(2)} deducted (+${posRewardTokens.toLocaleString()} NXR earned). New balance: ${wb.currency} ${(wb.balanceMinor / 100).toFixed(2)}.`
    };
  }

  // ==========================================
  // CASHLESS & LOYALTY CREDIT TOKENIZATION (NXR)
  // ==========================================
  public getLoyaltyTierForLifetime(lifetimeMintedTokens: number): CreditTokenTier {
    if (lifetimeMintedTokens >= 150000) return 'Obsidian';
    if (lifetimeMintedTokens >= 50000) return 'Gold';
    if (lifetimeMintedTokens >= 10000) return 'Silver';
    return 'Bronze';
  }

  public getLoyaltyCashbackRate(tier: CreditTokenTier): number {
    switch (tier) {
      case 'Obsidian':
        return 0.125;
      case 'Gold':
        return 0.10;
      case 'Silver':
        return 0.075;
      default:
        return 0.05;
    }
  }

  public getNextLoyaltyTierInfo(lifetimeMintedTokens: number): {
    currentTier: CreditTokenTier;
    nextTier: CreditTokenTier | null;
    tokensRemaining: number;
    progressPct: number;
  } {
    const currentTier = this.getLoyaltyTierForLifetime(lifetimeMintedTokens);
    if (currentTier === 'Bronze') {
      return {
        currentTier,
        nextTier: 'Silver',
        tokensRemaining: Math.max(0, 10000 - lifetimeMintedTokens),
        progressPct: Math.min(100, Math.round((lifetimeMintedTokens / 10000) * 100)),
      };
    }
    if (currentTier === 'Silver') {
      return {
        currentTier,
        nextTier: 'Gold',
        tokensRemaining: Math.max(0, 50000 - lifetimeMintedTokens),
        progressPct: Math.min(100, Math.round(((lifetimeMintedTokens - 10000) / 40000) * 100)),
      };
    }
    if (currentTier === 'Gold') {
      return {
        currentTier,
        nextTier: 'Obsidian',
        tokensRemaining: Math.max(0, 150000 - lifetimeMintedTokens),
        progressPct: Math.min(100, Math.round(((lifetimeMintedTokens - 50000) / 100000) * 100)),
      };
    }
    return {
      currentTier: 'Obsidian',
      nextTier: null,
      tokensRemaining: 0,
      progressPct: 100,
    };
  }

  public getCreditWalletForEmail(
    email?: string,
    displayName = 'Attendee',
    currency = 'ZAR'
  ): CreditTokenWallet {
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail || !isValidEmail(cleanEmail)) {
      const now = new Date().toISOString();
      return {
        id: 'cw-guest',
        email: '',
        displayName,
        tokenSymbol: 'NXR',
        currency,
        balanceTokens: 0,
        lifetimeMintedTokens: 0,
        lifetimeRedeemedTokens: 0,
        loyaltyTier: 'Bronze',
        createdAt: now,
        updatedAt: now,
      };
    }

    const existing = this.creditWallets.find(w => w.email.toLowerCase() === cleanEmail);
    if (existing) {
      if (displayName && displayName !== 'Attendee' && existing.displayName !== displayName) {
        existing.displayName = sanitizeText(displayName, 120);
        saveToStorage('credit_wallets', this.creditWallets);
      }
      return { ...existing };
    }

    const now = new Date().toISOString();
    const wallet: CreditTokenWallet = {
      id: generateUniqueId('cw'),
      email: cleanEmail,
      displayName: sanitizeText(displayName, 120) || 'Attendee',
      tokenSymbol: 'NXR',
      currency: currency || 'ZAR',
      balanceTokens: 0,
      lifetimeMintedTokens: 0,
      lifetimeRedeemedTokens: 0,
      loyaltyTier: 'Bronze',
      createdAt: now,
      updatedAt: now,
    };
    this.creditWallets.unshift(wallet);
    saveToStorage('credit_wallets', this.creditWallets);
    return { ...wallet };
  }

  public getCreditTransactionsForEmail(email?: string): CreditTokenTransaction[] {
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail) return [];
    return this.creditTransactions
      .filter(tx => tx.email.toLowerCase() === cleanEmail)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public getCreditVouchers(organizerId?: string): CreditTokenVoucher[] {
    const list = organizerId
      ? this.creditVouchers.filter(v => v.organizerId === organizerId)
      : this.creditVouchers;
    return [...list];
  }

  public getOrganizerCreditSummary(organizerId: string): {
    totalMintedTokens: number;
    totalRedeemedTokens: number;
    outstandingTokens: number;
    activeVouchersCount: number;
    currency: string;
    recentTransactions: CreditTokenTransaction[];
  } {
    const orgTxs = this.creditTransactions.filter(tx => tx.organizerId === organizerId);
    const totalMintedTokens = orgTxs
      .filter(tx => tx.tokensDelta > 0)
      .reduce((sum, tx) => sum + tx.tokensDelta, 0);
    const totalRedeemedTokens = orgTxs
      .filter(tx => tx.tokensDelta < 0)
      .reduce((sum, tx) => sum + Math.abs(tx.tokensDelta), 0);
    const orgEvents = this.getPlatformEvents().filter(e => e.organizer.id === organizerId);
    const currency = orgTxs[0]?.currency || orgEvents[0]?.currency || 'ZAR';
    const activeVouchersCount = this.creditVouchers.filter(
      v => v.organizerId === organizerId && v.active && v.redemptionsCount < v.maxRedemptions
    ).length;

    return {
      totalMintedTokens,
      totalRedeemedTokens,
      outstandingTokens: Math.max(0, totalMintedTokens - totalRedeemedTokens),
      activeVouchersCount,
      currency,
      recentTransactions: orgTxs.slice(0, 20),
    };
  }

  public mintCreditTokens(params: {
    email: string;
    tokensAmount: number;
    txType?: Extract<CreditTokenTxType, 'mint_cashback' | 'mint_organizer_grant' | 'mint_voucher' | 'mint_pos_reward' | 'wristband_refund'>;
    currency?: string;
    displayName?: string;
    orderId?: string;
    eventId?: string;
    organizerId?: string;
    wristbandUid?: string;
    voucherCode?: string;
    tokenSignature?: string;
    description: string;
  }): { success: boolean; wallet?: CreditTokenWallet; transaction?: CreditTokenTransaction; error?: string } {
    const cleanEmail = params.email.trim().toLowerCase();
    const amount = Math.floor(Number(params.tokensAmount) || 0);
    if (!isValidEmail(cleanEmail)) {
      return { success: false, error: 'Valid attendee email address is required.' };
    }
    if (amount <= 0) {
      return { success: false, error: 'Mint amount must be a positive integer.' };
    }

    this.getCreditWalletForEmail(cleanEmail, params.displayName, params.currency || 'ZAR');
    const walletIndex = this.creditWallets.findIndex(w => w.email.toLowerCase() === cleanEmail);
    if (walletIndex === -1) {
      return { success: false, error: 'Unable to initialize NXR credit wallet.' };
    }

    const wallet = this.creditWallets[walletIndex];
    wallet.balanceTokens += amount;
    wallet.lifetimeMintedTokens += amount;
    wallet.loyaltyTier = this.getLoyaltyTierForLifetime(wallet.lifetimeMintedTokens);
    wallet.updatedAt = new Date().toISOString();
    this.creditWallets[walletIndex] = wallet;
    saveToStorage('credit_wallets', this.creditWallets);

    const txId = generateUniqueId('ctx');
    const sig =
      params.tokenSignature ||
      `nxr_sig_${generateHmacFingerprint()}`;

    const tx: CreditTokenTransaction = {
      id: txId,
      walletId: wallet.id,
      email: cleanEmail,
      txType: params.txType || 'mint_cashback',
      tokensDelta: amount,
      balanceAfterTokens: wallet.balanceTokens,
      currency: params.currency || wallet.currency,
      orderId: params.orderId,
      eventId: params.eventId,
      organizerId: params.organizerId,
      wristbandUid: params.wristbandUid,
      voucherCode: params.voucherCode,
      tokenSignature: sig,
      description: sanitizeText(params.description, 220),
      createdAt: wallet.updatedAt,
    };

    this.creditTransactions.unshift(tx);
    saveToStorage('credit_transactions', this.creditTransactions);

    return { success: true, wallet: { ...wallet }, transaction: tx };
  }

  public redeemCreditTokens(params: {
    email: string;
    tokensAmount: number;
    txType?: Extract<CreditTokenTxType, 'redeem_checkout' | 'convert_wristband'>;
    currency?: string;
    orderId?: string;
    eventId?: string;
    organizerId?: string;
    wristbandUid?: string;
    description: string;
  }): { success: boolean; wallet?: CreditTokenWallet; transaction?: CreditTokenTransaction; error?: string } {
    const cleanEmail = params.email.trim().toLowerCase();
    const amount = Math.floor(Number(params.tokensAmount) || 0);
    if (!isValidEmail(cleanEmail)) {
      return { success: false, error: 'Valid attendee email address is required.' };
    }
    if (amount <= 0) {
      return { success: false, error: 'Redeem amount must be greater than zero.' };
    }

    const walletIndex = this.creditWallets.findIndex(w => w.email.toLowerCase() === cleanEmail);
    if (walletIndex === -1 || this.creditWallets[walletIndex].balanceTokens < amount) {
      const available = walletIndex === -1 ? 0 : this.creditWallets[walletIndex].balanceTokens;
      return {
        success: false,
        error: `Insufficient NXR credit balance (${available.toLocaleString()} NXR available).`,
      };
    }

    const wallet = this.creditWallets[walletIndex];
    wallet.balanceTokens -= amount;
    wallet.lifetimeRedeemedTokens += amount;
    wallet.updatedAt = new Date().toISOString();
    this.creditWallets[walletIndex] = wallet;
    saveToStorage('credit_wallets', this.creditWallets);

    const txId = generateUniqueId('ctx');
    const tx: CreditTokenTransaction = {
      id: txId,
      walletId: wallet.id,
      email: cleanEmail,
      txType: params.txType || 'redeem_checkout',
      tokensDelta: -amount,
      balanceAfterTokens: wallet.balanceTokens,
      currency: params.currency || wallet.currency,
      orderId: params.orderId,
      eventId: params.eventId,
      organizerId: params.organizerId,
      wristbandUid: params.wristbandUid,
      tokenSignature: `nxr_red_${generateHmacFingerprint()}`,
      description: sanitizeText(params.description, 220),
      createdAt: wallet.updatedAt,
    };

    this.creditTransactions.unshift(tx);
    saveToStorage('credit_transactions', this.creditTransactions);

    return { success: true, wallet: { ...wallet }, transaction: tx };
  }

  public convertCreditsToWristband(params: {
    email: string;
    wristbandUid: string;
    tokensAmount: number;
  }): {
    success: boolean;
    wristband?: CashlessWristband;
    wallet?: CreditTokenWallet;
    message: string;
  } {
    const wb = this.getWristbandByUid(params.wristbandUid);
    if (!wb) {
      return { success: false, message: 'NFC Wristband UID not found.' };
    }
    const amount = Math.floor(Number(params.tokensAmount) || 0);
    if (amount <= 0) {
      return { success: false, message: 'Enter a positive NXR credit amount to convert.' };
    }

    const redeemRes = this.redeemCreditTokens({
      email: params.email,
      tokensAmount: amount,
      txType: 'convert_wristband',
      currency: wb.currency,
      eventId: wb.eventId,
      wristbandUid: wb.uid,
      description: `Converted ${amount.toLocaleString()} NXR Credits to NFC Wristband [${wb.uid}]`,
    });

    if (!redeemRes.success) {
      return { success: false, message: redeemRes.error || 'Insufficient NXR credit balance.' };
    }

    wb.balanceMinor += amount;
    wb.lastTappedAt = new Date().toISOString();
    wb.transactions.unshift({
      id: 'wtx-' + Date.now().toString(36),
      type: 'topup',
      amountMinor: amount,
      vendorName: 'NXR Loyalty Credits Bridge',
      timestamp: wb.lastTappedAt,
      balanceAfterMinor: wb.balanceMinor,
    });
    saveToStorage('wristbands', this.wristbands);

    return {
      success: true,
      wristband: { ...wb },
      wallet: redeemRes.wallet,
      message: `Converted ${amount.toLocaleString()} NXR Credits onto wristband ${wb.uid}. New NFC balance: ${wb.currency} ${(wb.balanceMinor / 100).toFixed(2)}.`,
    };
  }

  public transferCreditTokens(params: {
    fromEmail: string;
    toEmail: string;
    tokensAmount: number;
    toName?: string;
    note?: string;
  }): { success: boolean; wallet?: CreditTokenWallet; error?: string } {
    const fromEmail = params.fromEmail.trim().toLowerCase();
    const toEmail = params.toEmail.trim().toLowerCase();
    const amount = Math.floor(Number(params.tokensAmount) || 0);

    if (!isValidEmail(fromEmail) || !isValidEmail(toEmail)) {
      return { success: false, error: 'Enter valid sender and recipient email addresses.' };
    }
    if (fromEmail === toEmail) {
      return { success: false, error: 'Cannot transfer credits to your own wallet.' };
    }
    if (amount <= 0) {
      return { success: false, error: 'Transfer amount must be positive.' };
    }

    const fromIndex = this.creditWallets.findIndex(w => w.email.toLowerCase() === fromEmail);
    if (fromIndex === -1 || this.creditWallets[fromIndex].balanceTokens < amount) {
      return { success: false, error: 'Insufficient NXR credit balance for this transfer.' };
    }

    const sender = this.creditWallets[fromIndex];
    sender.balanceTokens -= amount;
    sender.lifetimeRedeemedTokens += amount;
    sender.updatedAt = new Date().toISOString();
    this.creditWallets[fromIndex] = sender;

    this.getCreditWalletForEmail(toEmail, params.toName || 'Attendee', sender.currency);
    const toIndex = this.creditWallets.findIndex(w => w.email.toLowerCase() === toEmail);
    const recipient = this.creditWallets[toIndex];
    recipient.balanceTokens += amount;
    recipient.lifetimeMintedTokens += amount;
    recipient.loyaltyTier = this.getLoyaltyTierForLifetime(recipient.lifetimeMintedTokens);
    recipient.updatedAt = sender.updatedAt;
    this.creditWallets[toIndex] = recipient;
    saveToStorage('credit_wallets', this.creditWallets);

    const sig = `nxr_p2p_${generateHmacFingerprint()}`;

    this.creditTransactions.unshift(
      {
        id: generateUniqueId('ctx'),
        walletId: sender.id,
        email: fromEmail,
        txType: 'transfer_out',
        tokensDelta: -amount,
        balanceAfterTokens: sender.balanceTokens,
        currency: sender.currency,
        tokenSignature: sig,
        description: `Transferred ${amount.toLocaleString()} NXR Credits to ${toEmail}`,
        createdAt: sender.updatedAt,
      },
      {
        id: generateUniqueId('ctx'),
        walletId: recipient.id,
        email: toEmail,
        txType: 'transfer_in',
        tokensDelta: amount,
        balanceAfterTokens: recipient.balanceTokens,
        currency: recipient.currency,
        tokenSignature: sig,
        description: sanitizeText(params.note || `Received ${amount.toLocaleString()} NXR Credits from ${fromEmail}`, 200),
        createdAt: sender.updatedAt,
      }
    );
    saveToStorage('credit_transactions', this.creditTransactions);

    return { success: true, wallet: { ...sender } };
  }

  public createCreditVoucher(params: {
    organizerId: string;
    code: string;
    tokensAmount: number;
    currency?: string;
    maxRedemptions?: number;
    eventId?: string;
    eventTitle?: string;
    tokenSignature?: string;
  }): { success: boolean; voucher?: CreditTokenVoucher; error?: string } {
    const cleanCode = params.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    const amount = Math.floor(Number(params.tokensAmount) || 0);
    const maxRedemptions = Math.max(1, Math.floor(Number(params.maxRedemptions) || 1));

    if (cleanCode.length < 4) {
      return { success: false, error: 'Voucher code must be at least 4 alphanumeric characters.' };
    }
    if (amount <= 0) {
      return { success: false, error: 'Voucher token value must be positive.' };
    }
    if (this.creditVouchers.some(v => v.code === cleanCode)) {
      return { success: false, error: `Credit voucher "${cleanCode}" already exists.` };
    }

    const now = new Date().toISOString();
    const voucher: CreditTokenVoucher = {
      id: generateUniqueId('cvc'),
      code: cleanCode,
      organizerId: params.organizerId,
      eventId: params.eventId,
      eventTitle: params.eventTitle,
      tokensAmount: amount,
      currency: params.currency || 'ZAR',
      maxRedemptions,
      redemptionsCount: 0,
      claimedByEmails: [],
      tokenSignature:
        params.tokenSignature ||
        `nxr_vch_${generateHmacFingerprint()}`,
      active: true,
      createdAt: now,
    };

    this.creditVouchers.unshift(voucher);
    saveToStorage('credit_vouchers', this.creditVouchers);
    return { success: true, voucher };
  }

  public claimCreditVoucher(params: {
    code: string;
    email: string;
    displayName?: string;
  }): { success: boolean; voucher?: CreditTokenVoucher; wallet?: CreditTokenWallet; error?: string } {
    const cleanCode = params.code.trim().toUpperCase();
    const cleanEmail = params.email.trim().toLowerCase();
    if (!cleanCode) return { success: false, error: 'Enter a credit voucher code.' };
    if (!isValidEmail(cleanEmail)) {
      return { success: false, error: 'Sign in or provide a valid email address to claim credits.' };
    }

    const idx = this.creditVouchers.findIndex(v => v.code === cleanCode && v.active);
    if (idx === -1) {
      return { success: false, error: `Credit voucher "${cleanCode}" was not found or is inactive.` };
    }

    const voucher = this.creditVouchers[idx];
    if (voucher.expiresAt && new Date(voucher.expiresAt).getTime() <= Date.now()) {
      return { success: false, error: 'This credit voucher has expired.' };
    }
    if (voucher.redemptionsCount >= voucher.maxRedemptions) {
      return { success: false, error: 'This credit voucher has reached its redemption cap.' };
    }
    if (voucher.claimedByEmails.some(e => e.toLowerCase() === cleanEmail)) {
      return { success: false, error: 'You have already claimed this credit voucher.' };
    }

    voucher.claimedByEmails.push(cleanEmail);
    voucher.redemptionsCount += 1;
    this.creditVouchers[idx] = voucher;
    saveToStorage('credit_vouchers', this.creditVouchers);

    const minted = this.mintCreditTokens({
      email: cleanEmail,
      displayName: params.displayName,
      tokensAmount: voucher.tokensAmount,
      txType: 'mint_voucher',
      currency: voucher.currency,
      eventId: voucher.eventId,
      organizerId: voucher.organizerId,
      voucherCode: voucher.code,
      tokenSignature: voucher.tokenSignature,
      description: `Claimed signed NXR Credit Voucher ${voucher.code} (+${voucher.tokensAmount.toLocaleString()} NXR)`,
    });

    if (!minted.success) {
      return { success: false, error: minted.error };
    }

    return { success: true, voucher, wallet: minted.wallet };
  }

  public attachSignedTokenSignature(txId: string, tokenSignature: string): void {
    const idx = this.creditTransactions.findIndex(t => t.id === txId);
    if (idx !== -1 && tokenSignature) {
      this.creditTransactions[idx].tokenSignature = tokenSignature;
      saveToStorage('credit_transactions', this.creditTransactions);
    }
  }

  public recordTransaction(entry: {
    type?: string;
    amountMinor: number;
    currency: string;
    description: string;
    reference: string;
    organizerId?: string;
    eventId?: string;
  }): void {
    const ledgerItem: LedgerEntry = {
      id: generateUniqueId('led'),
      organizerId: entry.organizerId || '',
      eventId: entry.eventId || '',
      type: 'customer_clearing',
      debitMinor: entry.amountMinor,
      creditMinor: 0,
      currency: entry.currency,
      description: `${entry.description} (Ref: ${entry.reference})`,
      timestamp: new Date().toISOString()
    };
    this.ledger.unshift(ledgerItem);
    saveToStorage('ledger', this.ledger);
  }

  public clearPlatformMockData(): void {
    this.orders = [];
    this.tickets = [];
    this.ledger = [];
    this.webhookLogs = [];
    this.checkIns = [];
    this.payouts = [];
    this.refundRequests = [];
    this.wristbands = [];
    this.creditWallets = [];
    this.creditTransactions = [];
    this.creditVouchers = [];
    tokenizationService.clearAll();
    this.waitlist = [];
    this.priorityTasks = [];
    this.marketingCampaigns = [];
    this.venueRFPs = [];
    this.activityFeed = [];
    this.teamMembers = [];
    this.platformUsers = [];
    this.currentUser = null;
    saveToStorage('ledger', this.ledger);
    saveToStorage('webhooks', this.webhookLogs);
    saveToStorage('checkins', this.checkIns);
    saveToStorage('payouts', this.payouts);
    saveToStorage('refunds', this.refundRequests);
    saveToStorage('wristbands', this.wristbands);
    saveToStorage('credit_wallets', this.creditWallets);
    saveToStorage('credit_transactions', this.creditTransactions);
    saveToStorage('credit_vouchers', this.creditVouchers);
    saveToStorage('waitlist', this.waitlist);
    saveToStorage('tasks', this.priorityTasks);
    saveToStorage('campaigns', this.marketingCampaigns);
    saveToStorage('venue_rfps', this.venueRFPs);
    saveToStorage('activity', this.activityFeed);
    saveToStorage('team', this.teamMembers);
    saveToStorage('platform_users', this.platformUsers);
    saveToStorage('auth_user', this.currentUser);
  }
}

export const store = new NexoraStore();


