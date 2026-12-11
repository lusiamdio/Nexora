import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Heart,
  Share2,
  Check,
  Camera,
  Star,
  ExternalLink,
  ShieldCheck,
  Plus,
  X,
  Upload,
  Clock,
  Image as ImageIcon,
  AtSign,
  Send,
} from 'lucide-react';
import { AuthUser, CommunityHighlight, Event } from '../../types';
import { store } from '../../lib/store';

interface CommunityPulseProps {
  events: Event[];
  currentUser?: AuthUser | null;
  onSelectEvent?: (event: Event) => void;
  theme?: 'light' | 'dark';
}

const COMMUNITY_POST_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function getInitials(name: string): string {
  const parts = (name || 'NX').trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0].charAt(0)}${parts[parts.length - 1].charAt(0)}`.toUpperCase();
}

function formatExpiryCountdown(item: CommunityHighlight): string {
  const targetMs = item.expiresAt
    ? new Date(item.expiresAt).getTime()
    : item.createdAt
      ? new Date(item.createdAt).getTime() + COMMUNITY_POST_TTL_MS
      : Date.now() + COMMUNITY_POST_TTL_MS;
  const remainingMs = Math.max(0, targetMs - Date.now());
  const totalHours = Math.ceil(remainingMs / (60 * 60 * 1000));
  if (totalHours <= 1) return 'Expires <1h';
  if (totalHours < 24) return `Expires in ${totalHours}h`;
  const days = Math.ceil(totalHours / 24);
  return `Expires in ${days}d`;
}

function formatPostedAgo(item: CommunityHighlight): string {
  if (!item.createdAt) return item.timestamp || 'Just now';
  const createdMs = new Date(item.createdAt).getTime();
  if (!Number.isFinite(createdMs)) return item.timestamp || 'Just now';
  const diffSec = Math.max(0, Math.floor((Date.now() - createdMs) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

async function compressPhotoToDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose a valid image file (JPEG, PNG, or WebP).');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const imageEl = new Image();
      imageEl.onload = () => resolve(imageEl);
      imageEl.onerror = () => reject(new Error('Could not read the selected photo.'));
      imageEl.src = objectUrl;
    });

    const maxDim = 960;
    let targetW = img.naturalWidth || 800;
    let targetH = img.naturalHeight || 800;
    if (targetW > maxDim || targetH > maxDim) {
      if (targetW >= targetH) {
        targetH = Math.round((targetH * maxDim) / targetW);
        targetW = maxDim;
      } else {
        targetW = Math.round((targetW * maxDim) / targetH);
        targetH = maxDim;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, targetW);
    canvas.height = Math.max(1, targetH);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Unable to process photo in this browser.');
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    let quality = 0.8;
    let result = canvas.toDataURL('image/jpeg', quality);
    while (result.length > 180_000 && quality > 0.35) {
      quality -= 0.12;
      result = canvas.toDataURL('image/jpeg', quality);
    }

    if (result.length > 195_000) {
      const scale = 0.72;
      const smallCanvas = document.createElement('canvas');
      smallCanvas.width = Math.max(1, Math.round(canvas.width * scale));
      smallCanvas.height = Math.max(1, Math.round(canvas.height * scale));
      const smallCtx = smallCanvas.getContext('2d');
      if (smallCtx) {
        smallCtx.drawImage(canvas, 0, 0, smallCanvas.width, smallCanvas.height);
        result = smallCanvas.toDataURL('image/jpeg', 0.72);
      }
    }

    return result;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export const CommunityPulse: React.FC<CommunityPulseProps> = ({
  events,
  currentUser,
  onSelectEvent,
  theme = 'dark',
}) => {
  const isDark = theme === 'dark';

  const [highlights, setHighlights] = useState<CommunityHighlight[]>(() =>
    store.getCommunityHighlights()
  );
  const [selectedFilter, setSelectedFilter] = useState<string>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Post Experience Composer state
  const [isComposerOpen, setIsComposerOpen] = useState(false);
  const [authorName, setAuthorName] = useState(() => currentUser?.name || '');
  const [authorHandle, setAuthorHandle] = useState('');
  const [platform, setPlatform] = useState<'instagram' | 'x' | 'tiktok'>('instagram');
  const [city, setCity] = useState('Cape Town');
  const [roleBadge, setRoleBadge] = useState('Verified Attendee');
  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [customEventTitle, setCustomEventTitle] = useState('');
  const [quote, setQuote] = useState('');
  const [rating, setRating] = useState<number>(5);
  const [aspectRatio, setAspectRatio] = useState<'portrait' | 'square' | 'tall'>('portrait');
  const [photoSourceMode, setPhotoSourceMode] = useState<'upload' | 'url'>('upload');
  const [uploadedPhotoData, setUploadedPhotoData] = useState('');
  const [photoUrlInput, setPhotoUrlInput] = useState('');
  const [isCompressingPhoto, setIsCompressingPhoto] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [justPublishedNotice, setJustPublishedNotice] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (currentUser?.name && !authorName) {
      setAuthorName(currentUser.name);
    }
  }, [currentUser?.name]);

  useEffect(() => {
    return store.subscribe(() => {
      setHighlights(store.getCommunityHighlights());
    });
  }, []);

  const activePhotoPreview = useMemo(() => {
    return photoSourceMode === 'upload' ? uploadedPhotoData : photoUrlInput.trim();
  }, [photoSourceMode, uploadedPhotoData, photoUrlInput]);

  const openComposer = () => {
    setFormError(null);
    if (currentUser?.name && !authorName) {
      setAuthorName(currentUser.name);
    }
    if (events.length > 0 && !selectedEventId && !customEventTitle) {
      setSelectedEventId(events[0].id);
      if (events[0].venue?.city) {
        setCity(events[0].venue.city);
      }
    }
    setIsComposerOpen(true);
  };

  const handlePhotoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFormError(null);
    setIsCompressingPhoto(true);
    try {
      const compressed = await compressPhotoToDataUrl(file);
      setUploadedPhotoData(compressed);
    } catch (err: any) {
      setFormError(err?.message || 'Unable to process this photo. Please try a different image.');
    } finally {
      setIsCompressingPhoto(false);
    }
  };

  const handleSubmitExperience = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || isCompressingPhoto) return;
    setFormError(null);

    const matchedEvent = events.find((ev) => ev.id === selectedEventId);
    const resolvedTitle =
      matchedEvent?.title || customEventTitle.trim() || 'Nexora Live Experience';

    if (!activePhotoPreview) {
      setFormError('Please upload a photo or provide a valid HTTPS image URL.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await store.createCommunityHighlightAsync({
        authorName,
        authorHandle,
        roleBadge,
        platform,
        imageUrl: activePhotoPreview,
        aspectRatio,
        quote,
        rating,
        city,
        eventId: matchedEvent?.id,
        eventTitle: resolvedTitle,
      });

      if (!res.success) {
        setFormError(res.error || 'Could not post your experience right now.');
        return;
      }

      setHighlights(store.getCommunityHighlights());
      setSelectedFilter('all');
      setQuote('');
      setUploadedPhotoData('');
      setPhotoUrlInput('');
      setCustomEventTitle('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setIsComposerOpen(false);
      setJustPublishedNotice(true);
      setTimeout(() => setJustPublishedNotice(false), 5000);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleLike = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const updated = store.likeCommunityHighlight(id);
    if (updated) {
      setHighlights(prev => prev.map(h => (h.id === id ? updated : h)));
    }
  };

  const handleShareHighlight = (id: string, quoteText: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (navigator.clipboard) {
      navigator.clipboard.writeText(`"${quoteText}" — shared from Nexora Community Pulse`);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    }
  };

  const handleEventClick = (eventId?: string) => {
    if (!eventId) return;
    const matched = events.find(e => e.id === eventId);
    if (matched && onSelectEvent) {
      onSelectEvent(matched);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const filteredHighlights = highlights.filter(h => {
    if (selectedFilter === 'all') return true;
    if (selectedFilter === 'instagram' || selectedFilter === 'x' || selectedFilter === 'tiktok') {
      return h.platform === selectedFilter;
    }
    return h.eventId === selectedFilter;
  });

  return (
    <section
      id="community-pulse"
      className={`w-full py-16 border-t transition-colors reveal-on-scroll ${
        isDark ? 'bg-[#060608] border-white/10 text-white' : 'bg-neutral-50 border-black/10 text-black'
      }`}
    >
      <div className="w-full px-4 sm:px-6 lg:px-8 xl:px-12 2xl:px-16 space-y-10">

        {/* Section Header */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 pb-6 border-b border-inherit">
          <div className="space-y-3 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono font-bold tracking-widest uppercase opacity-75">
              <Camera className="w-4 h-4 text-amber-400" />
              <span>Attendee Gallery</span>
              <span>·</span>
              <span className="text-amber-400">7-Day Live Feed</span>
            </div>

            <h2 className="text-3xl sm:text-4xl lg:text-5xl font-black tracking-tight leading-tight">
              Community Pulse
            </h2>

            <p className={`text-sm sm:text-base leading-relaxed ${
              isDark ? 'text-white/70' : 'text-black/70'
            }`}>
              Share your event photos, social handles, and honest highlights directly to the live feed. New dispatches appear instantly and automatically expire after 7 days.
            </p>
          </div>

          {/* Right Controls: Share CTA & Platform Filter Controls */}
          <div className="flex flex-wrap items-center gap-3 self-start lg:self-end">
            <button
              type="button"
              onClick={openComposer}
              className={`px-4 py-2 text-xs font-bold rounded-xl transition-all cursor-pointer inline-flex items-center gap-2 shadow-sm ${
                isDark
                  ? 'bg-white text-black hover:bg-neutral-200'
                  : 'bg-black text-white hover:bg-neutral-800'
              }`}
            >
              <Plus className="w-4 h-4" />
              <span>Share Your Experience</span>
            </button>

            <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl border border-inherit">
              <button
                type="button"
                onClick={() => setSelectedFilter('all')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                  selectedFilter === 'all'
                    ? (isDark ? 'bg-white text-black font-bold shadow-xs' : 'bg-black text-white font-bold shadow-xs')
                    : (isDark ? 'text-white/60 hover:text-white' : 'text-black/60 hover:text-black')
                }`}
              >
                All Drops
              </button>
              <button
                type="button"
                onClick={() => setSelectedFilter('instagram')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                  selectedFilter === 'instagram'
                    ? (isDark ? 'bg-white text-black font-bold shadow-xs' : 'bg-black text-white font-bold shadow-xs')
                    : (isDark ? 'text-white/60 hover:text-white' : 'text-black/60 hover:text-black')
                }`}
              >
                Instagram
              </button>
              <button
                type="button"
                onClick={() => setSelectedFilter('x')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                  selectedFilter === 'x'
                    ? (isDark ? 'bg-white text-black font-bold shadow-xs' : 'bg-black text-white font-bold shadow-xs')
                    : (isDark ? 'text-white/60 hover:text-white' : 'text-black/60 hover:text-black')
                }`}
              >
                X (Twitter)
              </button>
              <button
                type="button"
                onClick={() => setSelectedFilter('tiktok')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                  selectedFilter === 'tiktok'
                    ? (isDark ? 'bg-white text-black font-bold shadow-xs' : 'bg-black text-white font-bold shadow-xs')
                    : (isDark ? 'text-white/60 hover:text-white' : 'text-black/60 hover:text-black')
                }`}
              >
                TikTok
              </button>
            </div>
          </div>
        </div>

        {/* Live Confirmation Banner */}
        {justPublishedNotice && (
          <div className="p-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400 text-xs font-medium flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Check className="w-4 h-4 shrink-0" />
              <span>Your experience is live on Community Pulse and will remain visible for 7 days.</span>
            </div>
            <button
              type="button"
              onClick={() => setJustPublishedNotice(false)}
              className="opacity-70 hover:opacity-100 cursor-pointer"
              aria-label="Dismiss confirmation"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* EMPTY STATE OR MASONRY GRID */}
        {highlights.length === 0 ? (
          <div className={`py-16 px-6 rounded-2xl border text-center space-y-4 ${
            isDark ? 'bg-[#0C0C10] border-white/15 text-white' : 'bg-white border-black/15 text-black'
          }`}>
            <div className={`w-14 h-14 rounded-full border flex items-center justify-center mx-auto ${
              isDark ? 'bg-black border-white/20 text-white/60' : 'bg-neutral-50 border-black/20 text-black/60'
            }`}>
              <Camera className="w-6 h-6" />
            </div>
            <div className="space-y-1.5 max-w-md mx-auto">
              <h3 className="text-base font-bold">No active community dispatches right now</h3>
              <p className={`text-xs leading-relaxed ${isDark ? 'text-white/60' : 'text-black/60'}`}>
                Be the first to share a photo, your social handle, and a comment from an event. Every post goes live immediately and automatically clears after 7 days.
              </p>
            </div>
            <button
              type="button"
              onClick={openComposer}
              className={`px-5 py-2.5 text-xs font-bold rounded-xl transition-all cursor-pointer inline-flex items-center gap-2 ${
                isDark ? 'bg-white text-black hover:bg-neutral-200' : 'bg-black text-white hover:bg-neutral-800'
              }`}
            >
              <Plus className="w-4 h-4" />
              <span>Post Your Experience</span>
            </button>
          </div>
        ) : filteredHighlights.length === 0 ? (
          <div className={`py-14 px-6 rounded-2xl border text-center space-y-3 ${
            isDark ? 'bg-[#0C0C10] border-white/15 text-white' : 'bg-white border-black/15 text-black'
          }`}>
            <p className={`text-xs ${isDark ? 'text-white/65' : 'text-black/65'}`}>
              No posts matching this social channel yet.
            </p>
            <button
              type="button"
              onClick={() => setSelectedFilter('all')}
              className={`px-4 py-2 text-xs font-bold rounded-lg cursor-pointer ${
                isDark ? 'bg-white text-black hover:bg-neutral-200' : 'bg-black text-white hover:bg-neutral-800'
              }`}
            >
              Show All Drops
            </button>
          </div>
        ) : (
          <div className="columns-1 sm:columns-2 lg:columns-3 xl:columns-4 gap-6 space-y-6">
            {filteredHighlights.map(item => {
              const isPortrait = item.aspectRatio === 'portrait';
              const isTall = item.aspectRatio === 'tall';
              const isLinkedEvent = Boolean(item.eventId && events.some(ev => ev.id === item.eventId));

              return (
                <div
                  key={item.id}
                  className={`break-inside-avoid rounded-2xl border overflow-hidden transition-all duration-300 hover:shadow-xl flex flex-col group ${
                    isDark
                      ? 'bg-[#0C0C10] border-white/10 hover:border-white/30 text-white'
                      : 'bg-white border-black/10 hover:border-black/30 text-black'
                  }`}
                >
                  {/* Media Image Container */}
                  <div
                    role={isLinkedEvent ? 'button' : undefined}
                    tabIndex={isLinkedEvent ? 0 : undefined}
                    aria-label={isLinkedEvent ? `View event ${item.eventTitle} shared by ${item.authorName}` : undefined}
                    className={`relative w-full overflow-hidden ${isLinkedEvent ? 'cursor-pointer focus:outline-none focus:ring-2 focus:ring-emerald-400/70' : ''} ${
                      isTall ? 'aspect-[3/4]' : isPortrait ? 'aspect-[4/5]' : 'aspect-square'
                    }`}
                    onClick={() => isLinkedEvent && handleEventClick(item.eventId)}
                    onKeyDown={(e) => {
                      if (!isLinkedEvent || e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleEventClick(item.eventId);
                      }
                    }}
                  >
                    <img
                      src={item.imageUrl}
                      alt={item.eventTitle}
                      loading="lazy"
                      className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent pointer-events-none" />

                    {/* Top Bar on Image: Platform indicator & Share */}
                    <div className="absolute top-3 left-3 right-3 flex items-center justify-between z-10">
                      <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase tracking-wider backdrop-blur-md bg-black/60 text-white border border-white/20">
                        {item.platform}
                      </span>

                      <button
                        type="button"
                        tabIndex={0}
                        aria-label={copiedId === item.id ? 'Highlight quote copied' : `Share highlight by ${item.authorName}`}
                        onClick={(e) => handleShareHighlight(item.id, item.quote, e)}
                        onKeyDown={(e) => e.stopPropagation()}
                        className="p-1.5 rounded-full backdrop-blur-md bg-black/60 text-white hover:bg-black transition-colors cursor-pointer border border-white/10"
                        title="Share highlight"
                      >
                        {copiedId === item.id ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Share2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>

                    {/* Bottom Strip on Image: Event Reference */}
                    <div className="absolute bottom-3 left-3 right-3 z-10">
                      <div className={`text-white text-xs font-bold leading-snug drop-shadow flex items-center gap-1.5 ${isLinkedEvent ? 'hover:underline' : ''}`}>
                        <span className="line-clamp-1">{item.eventTitle}</span>
                        {isLinkedEvent && <ExternalLink className="w-3 h-3 shrink-0 opacity-80" />}
                      </div>
                    </div>
                  </div>

                  {/* Card Body & Attendee Meta */}
                  <div className="p-4 space-y-3.5 flex-1 flex flex-col justify-between">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1 text-amber-400">
                          {[...Array(item.rating || 5)].map((_, i) => (
                            <Star key={i} className="w-3 h-3 fill-amber-400" />
                          ))}
                        </div>
                        <span className={`inline-flex items-center gap-1 text-[10px] font-mono ${isDark ? 'text-white/50' : 'text-black/50'}`}>
                          <Clock className="w-3 h-3" />
                          <span>{formatExpiryCountdown(item)}</span>
                        </span>
                      </div>
                      <p className={`text-xs sm:text-sm leading-relaxed ${
                        isDark ? 'text-white/85' : 'text-black/85'
                      }`}>
                        "{item.quote}"
                      </p>
                    </div>

                    {/* Author Information Strip */}
                    <div className="pt-3 border-t border-inherit flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        {item.authorAvatar ? (
                          <img
                            src={item.authorAvatar}
                            alt={item.authorName}
                            className="w-8 h-8 rounded-full object-cover shrink-0 border border-white/20"
                          />
                        ) : (
                          <div className={`w-8 h-8 rounded-full shrink-0 flex items-center justify-center text-[11px] font-bold border ${
                            isDark ? 'bg-white/10 border-white/20 text-white' : 'bg-black/10 border-black/20 text-black'
                          }`}>
                            {getInitials(item.authorName)}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-xs truncate">{item.authorName}</span>
                            <span title="Community Contributor" className="inline-flex items-center">
                              <ShieldCheck className="w-3 h-3 text-emerald-400 shrink-0" />
                            </span>
                          </div>
                          <div className="text-[10px] font-mono opacity-65 truncate">
                            {item.authorHandle} · {item.roleBadge}
                          </div>
                        </div>
                      </div>

                      {/* Like Button */}
                      <button
                        type="button"
                        tabIndex={0}
                        aria-pressed={item.userLiked}
                        aria-label={item.userLiked ? `Unlike post by ${item.authorName}` : `Like post by ${item.authorName}`}
                        onClick={(e) => handleLike(item.id, e)}
                        className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-mono transition-all cursor-pointer shrink-0 border ${
                          item.userLiked
                            ? 'bg-rose-500/10 text-rose-500 border-rose-500/30'
                            : isDark
                              ? 'bg-white/5 hover:bg-white/10 text-white/70 border-white/10'
                              : 'bg-black/5 hover:bg-black/10 text-black/70 border-black/10'
                        }`}
                        title={item.userLiked ? 'Unlike' : 'Like post'}
                      >
                        <Heart className={`w-3.5 h-3.5 ${item.userLiked ? 'fill-rose-500 text-rose-500' : ''}`} />
                        <span className="text-[11px] font-bold">{item.likesCount}</span>
                      </button>
                    </div>

                    {/* Footer Meta: City & Timestamp */}
                    <div className="flex items-center justify-between text-[10px] font-mono opacity-50 pt-0.5">
                      <span>{item.city}</span>
                      <span>{formatPostedAgo(item)}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ========================================================= */}
      {/* SHARE YOUR EXPERIENCE MODAL                               */}
      {/* ========================================================= */}
      {isComposerOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="community-composer-title"
        >
          <div className={`w-full max-w-xl rounded-2xl border shadow-2xl overflow-hidden my-8 ${
            isDark ? 'bg-[#0C0D12] border-white/15 text-white' : 'bg-white border-black/15 text-black'
          }`}>
            {/* Modal Header */}
            <div className={`px-6 py-4 border-b flex items-center justify-between ${
              isDark ? 'border-white/10' : 'border-black/10'
            }`}>
              <div>
                <h3 id="community-composer-title" className="text-base font-black tracking-tight">
                  Share Your Event Experience
                </h3>
                <p className={`text-[11px] font-mono ${isDark ? 'text-white/55' : 'text-black/55'}`}>
                  Appears immediately on the landing page · Auto-expires after 7 days
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsComposerOpen(false)}
                className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                  isDark ? 'hover:bg-white/10 text-white/70' : 'hover:bg-black/5 text-black/70'
                }`}
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitExperience} className="p-6 space-y-5 max-h-[80vh] overflow-y-auto">
              {formError && (
                <div className="p-3 rounded-xl border border-red-500/40 bg-red-500/10 text-red-400 text-xs font-medium">
                  {formError}
                </div>
              )}

              {/* Photo Upload or URL */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-bold">Event Photo *</label>
                  <div className={`flex items-center gap-1 p-0.5 rounded-lg border text-[11px] ${
                    isDark ? 'border-white/15 bg-black/40' : 'border-black/15 bg-neutral-100'
                  }`}>
                    <button
                      type="button"
                      onClick={() => setPhotoSourceMode('upload')}
                      className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                        photoSourceMode === 'upload'
                          ? (isDark ? 'bg-white text-black' : 'bg-black text-white')
                          : 'opacity-70'
                      }`}
                    >
                      Upload Photo
                    </button>
                    <button
                      type="button"
                      onClick={() => setPhotoSourceMode('url')}
                      className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                        photoSourceMode === 'url'
                          ? (isDark ? 'bg-white text-black' : 'bg-black text-white')
                          : 'opacity-70'
                      }`}
                    >
                      Image URL
                    </button>
                  </div>
                </div>

                {photoSourceMode === 'upload' ? (
                  <div
                    onClick={() => fileInputRef.current?.click()}
                    className={`border-2 border-dashed rounded-xl p-4 text-center cursor-pointer transition-colors ${
                      isDark
                        ? 'border-white/20 hover:border-white/40 bg-black/30'
                        : 'border-black/20 hover:border-black/40 bg-neutral-50'
                    }`}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={handlePhotoFileChange}
                      className="hidden"
                    />
                    {activePhotoPreview ? (
                      <div className="flex items-center gap-4 text-left">
                        <img
                          src={activePhotoPreview}
                          alt="Selected preview"
                          className="w-20 h-20 rounded-lg object-cover border border-white/15 shrink-0"
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="text-xs font-bold text-emerald-400">Photo ready to publish</div>
                          <p className="text-[11px] opacity-65">Click to replace photo</p>
                        </div>
                      </div>
                    ) : (
                      <div className="py-3 space-y-1.5">
                        <Upload className="w-5 h-5 mx-auto opacity-70" />
                        <div className="text-xs font-semibold">
                          {isCompressingPhoto ? 'Optimizing photo...' : 'Click to choose a photo from your device'}
                        </div>
                        <div className="text-[11px] opacity-55">JPEG, PNG, or WebP</div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="relative">
                      <ImageIcon className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 opacity-50" />
                      <input
                        type="url"
                        value={photoUrlInput}
                        onChange={(e) => setPhotoUrlInput(e.target.value)}
                        placeholder="https://images.example.com/my-event-moment.jpg"
                        className={`w-full pl-9 pr-3.5 py-2.5 rounded-xl border text-xs focus:outline-hidden ${
                          isDark
                            ? 'bg-black/40 border-white/15 text-white focus:border-white'
                            : 'bg-neutral-50 border-black/15 text-black focus:border-black'
                        }`}
                      />
                    </div>
                  </div>
                )}

                {/* Card Aspect Ratio */}
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="opacity-65">Frame:</span>
                  {(['portrait', 'square', 'tall'] as const).map((ratio) => (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => setAspectRatio(ratio)}
                      className={`px-2.5 py-1 rounded-lg border font-mono capitalize cursor-pointer ${
                        aspectRatio === ratio
                          ? (isDark ? 'bg-white text-black border-white font-bold' : 'bg-black text-white border-black font-bold')
                          : (isDark ? 'border-white/15 text-white/65' : 'border-black/15 text-black/65')
                      }`}
                    >
                      {ratio}
                    </button>
                  ))}
                </div>
              </div>

              {/* Name & Social Handle */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="text-xs font-bold block mb-1">Your Name *</label>
                  <input
                    type="text"
                    required
                    maxLength={80}
                    value={authorName}
                    onChange={(e) => setAuthorName(e.target.value)}
                    placeholder="e.g. Thabo Mokoena"
                    className={`w-full px-3.5 py-2.5 rounded-xl border text-xs focus:outline-hidden ${
                      isDark
                        ? 'bg-black/40 border-white/15 text-white focus:border-white'
                        : 'bg-neutral-50 border-black/15 text-black focus:border-black'
                    }`}
                  />
                </div>

                <div>
                  <label className="text-xs font-bold block mb-1">Social Media Handle *</label>
                  <div className="relative">
                    <AtSign className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 opacity-55" />
                    <input
                      type="text"
                      required
                      maxLength={41}
                      value={authorHandle}
                      onChange={(e) => setAuthorHandle(e.target.value)}
                      placeholder="yourhandle"
                      className={`w-full pl-8 pr-3.5 py-2.5 rounded-xl border text-xs font-mono focus:outline-hidden ${
                        isDark
                          ? 'bg-black/40 border-white/15 text-white focus:border-white'
                          : 'bg-neutral-50 border-black/15 text-black focus:border-black'
                      }`}
                    />
                  </div>
                </div>
              </div>

              {/* Social Platform & Role */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="text-xs font-bold block mb-1">Social Channel</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[
                      { id: 'instagram' as const, label: 'Instagram' },
                      { id: 'x' as const, label: 'X' },
                      { id: 'tiktok' as const, label: 'TikTok' },
                    ].map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setPlatform(p.id)}
                        className={`py-2 text-xs font-semibold rounded-xl border cursor-pointer transition-colors ${
                          platform === p.id
                            ? (isDark ? 'bg-white text-black border-white font-bold' : 'bg-black text-white border-black font-bold')
                            : (isDark ? 'bg-black/40 border-white/15 text-white/70' : 'bg-neutral-50 border-black/15 text-black/70')
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="text-xs font-bold block mb-1">City</label>
                  <input
                    type="text"
                    maxLength={80}
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="e.g. Cape Town"
                    className={`w-full px-3.5 py-2 rounded-xl border text-xs focus:outline-hidden ${
                      isDark
                        ? 'bg-black/40 border-white/15 text-white focus:border-white'
                        : 'bg-neutral-50 border-black/15 text-black focus:border-black'
                    }`}
                  />
                </div>
              </div>

              {/* Event Reference & Role Badge */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="text-xs font-bold block mb-1">Event Attended</label>
                  {events.length > 0 ? (
                    <select
                      value={selectedEventId}
                      onChange={(e) => {
                        setSelectedEventId(e.target.value);
                        const found = events.find((ev) => ev.id === e.target.value);
                        if (found?.venue?.city) setCity(found.venue.city);
                      }}
                      className={`w-full px-3 py-2.5 rounded-xl border text-xs focus:outline-hidden cursor-pointer ${
                        isDark
                          ? 'bg-black/40 border-white/15 text-white focus:border-white'
                          : 'bg-neutral-50 border-black/15 text-black focus:border-black'
                      }`}
                    >
                      {events.map((ev) => (
                        <option key={ev.id} value={ev.id}>
                          {ev.title}
                        </option>
                      ))}
                      <option value="__custom__">Other Event / Experience</option>
                    </select>
                  ) : (
                    <input
                      type="text"
                      maxLength={140}
                      value={customEventTitle}
                      onChange={(e) => setCustomEventTitle(e.target.value)}
                      placeholder="e.g. Live Music Night"
                      className={`w-full px-3.5 py-2.5 rounded-xl border text-xs focus:outline-hidden ${
                        isDark
                          ? 'bg-black/40 border-white/15 text-white focus:border-white'
                          : 'bg-neutral-50 border-black/15 text-black focus:border-black'
                      }`}
                    />
                  )}
                  {events.length > 0 && selectedEventId === '__custom__' && (
                    <input
                      type="text"
                      maxLength={140}
                      value={customEventTitle}
                      onChange={(e) => setCustomEventTitle(e.target.value)}
                      placeholder="Enter event name"
                      className={`mt-2 w-full px-3.5 py-2 rounded-xl border text-xs focus:outline-hidden ${
                        isDark
                          ? 'bg-black/40 border-white/15 text-white focus:border-white'
                          : 'bg-neutral-50 border-black/15 text-black focus:border-black'
                      }`}
                    />
                  )}
                </div>

                <div>
                  <label className="text-xs font-bold block mb-1">Role / Pass Type</label>
                  <select
                    value={roleBadge}
                    onChange={(e) => setRoleBadge(e.target.value)}
                    className={`w-full px-3 py-2.5 rounded-xl border text-xs focus:outline-hidden cursor-pointer ${
                      isDark
                        ? 'bg-black/40 border-white/15 text-white focus:border-white'
                        : 'bg-neutral-50 border-black/15 text-black focus:border-black'
                    }`}
                  >
                    <option value="Verified Attendee">Verified Attendee</option>
                    <option value="VIP Guest">VIP Guest</option>
                    <option value="Festival Goer">Festival Goer</option>
                    <option value="Delegate">Delegate</option>
                    <option value="Speaker">Speaker</option>
                    <option value="Organizer">Organizer</option>
                  </select>
                </div>
              </div>

              {/* Rating & Comment */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold">Experience Comment *</label>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        onClick={() => setRating(star)}
                        className="p-0.5 cursor-pointer"
                        aria-label={`Rate ${star} out of 5 stars`}
                      >
                        <Star
                          className={`w-4 h-4 ${
                            star <= rating ? 'fill-amber-400 text-amber-400' : 'opacity-30'
                          }`}
                        />
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  rows={3}
                  required
                  maxLength={500}
                  value={quote}
                  onChange={(e) => setQuote(e.target.value)}
                  placeholder="Share how the vibe, gate check-in, sound, or speakers were..."
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-xs focus:outline-hidden ${
                    isDark
                      ? 'bg-black/40 border-white/15 text-white focus:border-white'
                      : 'bg-neutral-50 border-black/15 text-black focus:border-black'
                  }`}
                />
                <div className="flex items-center justify-between text-[11px] font-mono opacity-55">
                  <span>Auto-removed after 7 days</span>
                  <span>{quote.length} / 500</span>
                </div>
              </div>

              {/* Actions */}
              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsComposerOpen(false)}
                  className={`px-4 py-2.5 text-xs font-semibold rounded-xl border cursor-pointer ${
                    isDark
                      ? 'border-white/20 text-white/80 hover:bg-white/5'
                      : 'border-black/20 text-black/80 hover:bg-black/5'
                  }`}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting || isCompressingPhoto}
                  className={`px-5 py-2.5 text-xs font-bold rounded-xl cursor-pointer inline-flex items-center gap-2 disabled:opacity-50 ${
                    isDark
                      ? 'bg-white text-black hover:bg-neutral-200'
                      : 'bg-black text-white hover:bg-neutral-800'
                  }`}
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{isSubmitting ? 'Publishing...' : 'Publish Live'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
};
