import React, { useEffect, useState, useCallback } from 'react';
import { ShieldCheck, Cookie, SlidersHorizontal, Check, X } from 'lucide-react';
import {
  CookieCatalogItem,
  CookieConsentPreferences,
  getStoredCookieConsent,
  syncCookieConsentToServer,
  fetchServerCookieConsent,
} from '../../lib/security';

interface CookieConsentBannerProps {
  theme?: 'light' | 'dark';
  forceOpen?: boolean;
  onCloseForceOpen?: () => void;
  onOpenPrivacyPolicy?: () => void;
  onConsentUpdated?: (prefs: CookieConsentPreferences) => void;
}

export const CookieConsentBanner: React.FC<CookieConsentBannerProps> = ({
  theme = 'dark',
  forceOpen = false,
  onCloseForceOpen,
  onOpenPrivacyPolicy,
  onConsentUpdated,
}) => {
  const isDark = theme === 'dark';

  const [storedConsent, setStoredConsent] = useState<CookieConsentPreferences | null>(() =>
    getStoredCookieConsent()
  );
  const [catalog, setCatalog] = useState<CookieCatalogItem[]>([]);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState<boolean>(true);
  const [isVisible, setIsVisible] = useState<boolean>(() => !getStoredCookieConsent());
  const [showCustomize, setShowCustomize] = useState<boolean>(false);
  const [selectionScope, setSelectionScope] = useState<'all' | 'essential'>('all');
  const [isSaving, setIsSaving] = useState<boolean>(false);

  const [selectedCookies, setSelectedCookies] = useState<Record<string, boolean>>(
    () => storedConsent?.selectedCookies || {}
  );

  const hydrateFromServer = useCallback(async () => {
    setIsLoadingCatalog(true);
    const serverState = await fetchServerCookieConsent();
    setIsLoadingCatalog(false);
    if (!serverState) return;

    if (serverState.catalog.length > 0) {
      setCatalog(serverState.catalog);
    }

    if (serverState.consented && serverState.preferences) {
      setStoredConsent(serverState.preferences);
      setSelectedCookies(serverState.preferences.selectedCookies || {});
      if (!forceOpen) {
        setIsVisible(false);
      }
      onConsentUpdated?.(serverState.preferences);
    } else if (serverState.catalog.length > 0) {
      setSelectedCookies((prev) => {
        if (Object.keys(prev).length > 0) return prev;
        const initial: Record<string, boolean> = {};
        for (const item of serverState.catalog) {
          initial[item.id] = item.defaultEnabled;
        }
        return initial;
      });
    }
  }, [forceOpen, onConsentUpdated]);

  useEffect(() => {
    hydrateFromServer();
  }, [hydrateFromServer]);

  useEffect(() => {
    if (forceOpen) {
      setIsVisible(true);
      setShowCustomize(true);
      setSelectionScope('all');
      hydrateFromServer();
    }
  }, [forceOpen, hydrateFromServer]);

  if (!isVisible && !forceOpen) return null;

  const commitPreferences = async (cookieSelections: Record<string, boolean>) => {
    setIsSaving(true);
    const hasEssential = catalog.some((c) => c.category === 'essential' && cookieSelections[c.id]);
    const hasFunctional = catalog.some((c) => c.category === 'functional' && cookieSelections[c.id]);
    const hasAnalytics = catalog.some((c) => c.category === 'analytics' && cookieSelections[c.id]);
    const hasMarketing = catalog.some((c) => c.category === 'marketing' && cookieSelections[c.id]);

    const result = await syncCookieConsentToServer({
      necessary: hasEssential,
      functional: hasFunctional,
      analytics: hasAnalytics,
      marketing: hasMarketing,
      selectedCookies: cookieSelections,
    });
    if (result.catalog.length > 0) {
      setCatalog(result.catalog);
    }
    setStoredConsent(result.preferences);
    setSelectedCookies(result.preferences.selectedCookies || cookieSelections);
    setIsSaving(false);
    setIsVisible(false);
    setShowCustomize(false);
    onCloseForceOpen?.();
    onConsentUpdated?.(result.preferences);
  };

  const handleAcceptAll = () => {
    const next: Record<string, boolean> = {};
    for (const item of catalog) {
      next[item.id] = true;
    }
    commitPreferences(next);
  };

  const handleOpenEssentialPicker = () => {
    const next: Record<string, boolean> = {};
    for (const item of catalog) {
      next[item.id] =
        item.category === 'essential'
          ? (selectedCookies[item.id] ?? true)
          : Boolean(selectedCookies[item.id]);
    }
    setSelectedCookies(next);
    setSelectionScope('essential');
    setShowCustomize(true);
  };

  const toggleCookieItem = (id: string) => {
    setSelectedCookies((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const visibleCatalog =
    selectionScope === 'essential'
      ? catalog.filter((item) => item.category === 'essential' || selectedCookies[item.id])
      : catalog;

  const handleDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && storedConsent) {
      setIsVisible(false);
      setShowCustomize(false);
      onCloseForceOpen?.();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label="Cookie Consent Preferences"
      aria-description="Choose which security, functional, analytics, and event dispatch cookies you want active on this host"
      onKeyDown={handleDialogKeyDown}
      className="fixed bottom-4 left-4 right-4 z-50 flex justify-center pointer-events-none"
    >
      <div
        className={`pointer-events-auto w-full max-w-4xl rounded-2xl border shadow-2xl p-5 sm:p-6 transition-colors ${
          isDark
            ? 'bg-[#0E0E12]/95 border-white/15 text-white backdrop-blur-xl'
            : 'bg-white/95 border-black/15 text-black backdrop-blur-xl'
        }`}
      >
        <div className="flex flex-col gap-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div
                className={`p-2.5 rounded-xl shrink-0 ${
                  isDark ? 'bg-white/10 text-emerald-400' : 'bg-black/5 text-emerald-700'
                }`}
              >
                <Cookie className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm font-black tracking-tight">
                    Cookie & Privacy Preferences
                  </h3>
                  <span
                    className={`inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded-md ${
                      isDark ? 'bg-white/10 text-white/80' : 'bg-black/5 text-black/80'
                    }`}
                  >
                    <ShieldCheck className="w-3 h-3 text-emerald-400" />
                    POPIA · NDPA · GDPR
                  </span>
                </div>
                <p className="text-xs leading-relaxed opacity-75 max-w-2xl">
                  Select your preferred session security, regional preference, and analytics cookies detected for this runtime host.
                </p>
              </div>
            </div>

            {storedConsent && (
              <button
                type="button"
                tabIndex={0}
                aria-label="Dismiss cookie preferences"
                aria-description="Closes the cookie preferences dialog without modifying saved choices"
                onClick={() => {
                  setIsVisible(false);
                  setShowCustomize(false);
                  onCloseForceOpen?.();
                }}
                className="p-1.5 rounded-lg opacity-60 hover:opacity-100 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {showCustomize && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                <span className="opacity-70">
                  {selectionScope === 'essential'
                    ? 'Essential Only Mode — choose your preferred cookies:'
                    : 'All Runtime Cookies — choose your preferred cookies:'}
                </span>
                <button
                  type="button"
                  tabIndex={0}
                  onClick={() =>
                    setSelectionScope((prev) => (prev === 'essential' ? 'all' : 'essential'))
                  }
                  aria-label={
                    selectionScope === 'essential'
                      ? 'Show all runtime cookies'
                      : 'Filter to essential cookies'
                  }
                  className="underline opacity-80 hover:opacity-100 cursor-pointer"
                >
                  {selectionScope === 'essential' ? 'Show all categories' : 'Essential filter'}
                </button>
              </div>

              <div
                className={`grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 rounded-xl border text-xs ${
                  isDark ? 'bg-black/50 border-white/10' : 'bg-neutral-50 border-black/10'
                }`}
              >
                {isLoadingCatalog ? (
                  <p className="col-span-full text-[11px] font-mono opacity-65">
                    Loading live cookie configuration from server...
                  </p>
                ) : visibleCatalog.length === 0 ? (
                  <p className="col-span-full text-[11px] font-mono opacity-65">
                    No active runtime cookies reported by server.
                  </p>
                ) : (
                  visibleCatalog.map((item) => {
                    const isChecked = Boolean(selectedCookies[item.id]);
                    return (
                      <label
                        key={item.id}
                        tabIndex={0}
                        aria-label={`${item.title} (${item.cookieName})`}
                        aria-description={`${item.description} Press Space to toggle.`}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            toggleCookieItem(item.id);
                          }
                        }}
                        className="flex items-start justify-between gap-3 p-2.5 rounded-lg cursor-pointer hover:bg-white/5 focus:outline-none focus:ring-2 focus:ring-emerald-400/60"
                      >
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="font-bold">{item.title}</p>
                            <span className="text-[10px] font-mono uppercase opacity-60">
                              {item.category}
                            </span>
                          </div>
                          <p className="text-[11px] opacity-65">{item.description}</p>
                          <p className="text-[10px] font-mono opacity-50">
                            {item.cookieName} · {item.host}
                          </p>
                        </div>
                        <input
                          type="checkbox"
                          tabIndex={-1}
                          aria-label={`Allow ${item.title}`}
                          checked={isChecked}
                          onChange={() => toggleCookieItem(item.id)}
                          className="mt-1 h-4 w-4 accent-emerald-500 cursor-pointer shrink-0"
                        />
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <div className="flex items-center gap-4 text-[11px] font-mono opacity-70">
              {onOpenPrivacyPolicy && (
                <button
                  type="button"
                  tabIndex={0}
                  aria-label="Read Privacy and Cookie Policy"
                  aria-description="Opens the full NEXORA POPIA, NDPA, and GDPR privacy documentation"
                  onClick={() => {
                    onOpenPrivacyPolicy();
                    if (!storedConsent) {
                      setShowCustomize(false);
                    }
                  }}
                  className="underline hover:opacity-100 cursor-pointer"
                >
                  Read Privacy & Cookie Policy
                </button>
              )}
              <button
                type="button"
                tabIndex={0}
                aria-expanded={showCustomize}
                aria-label={showCustomize ? 'Hide Cookie Settings' : 'Customize Cookies'}
                aria-description="Toggles individual runtime cookie checkboxes so you can choose your preferred cookies"
                onClick={() => {
                  setSelectionScope('all');
                  setShowCustomize((prev) => !prev);
                }}
                className="inline-flex items-center gap-1.5 underline hover:opacity-100 cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>{showCustomize ? 'Hide Settings' : 'Customize Cookies'}</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                tabIndex={0}
                disabled={isSaving || isLoadingCatalog}
                aria-label="Essential Only — Choose Preferred Cookies"
                aria-description="Opens essential cookie selection so you can choose which preferred cookies to enable"
                onClick={handleOpenEssentialPicker}
                className={`px-4 py-2.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer disabled:opacity-50 ${
                  isDark
                    ? 'border-white/20 hover:bg-white/10 text-white'
                    : 'border-black/20 hover:bg-black/5 text-black'
                }`}
              >
                Essential Only
              </button>

              {showCustomize && (
                <button
                  type="button"
                  tabIndex={0}
                  disabled={isSaving || isLoadingCatalog}
                  aria-label="Save Selected Cookies"
                  aria-description="Stores your selected cookie preferences in a signed partitioned cookie"
                  onClick={() => commitPreferences(selectedCookies)}
                  className={`px-4 py-2.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50 ${
                    isDark
                      ? 'border-emerald-400/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300'
                      : 'border-emerald-700/30 bg-emerald-50 hover:bg-emerald-100 text-emerald-800'
                  }`}
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Save Preferences</span>
                </button>
              )}

              <button
                type="button"
                tabIndex={0}
                disabled={isSaving || isLoadingCatalog}
                aria-label="Accept All Cookies"
                aria-description="Enables all runtime cookie categories and dismisses this banner"
                onClick={handleAcceptAll}
                className={`px-5 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider transition-colors cursor-pointer disabled:opacity-50 ${
                  isDark
                    ? 'bg-white text-black hover:bg-neutral-200'
                    : 'bg-black text-white hover:bg-neutral-800'
                }`}
              >
                {isSaving ? 'Saving...' : 'Accept All Cookies'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
