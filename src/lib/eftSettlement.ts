import { Event } from '../types';

export const EFT_SETTLEMENT_BUSINESS_DAYS = 4;

export interface EftBankDirectoryEntry {
  code: string;
  name: string;
  country: string;
  currency: string;
  universalBranchCode: string;
  swiftCode: string;
  railLabel: string;
  accountHint: string;
}

export interface EventEftSettlementInfo {
  isEnded: boolean;
  isClearedForEft: boolean;
  phase: 'draft_or_cancelled' | 'upcoming_escrow' | 'clearing_t4' | 'cleared_for_eft';
  eventEndAtIso: string | null;
  unlockAtIso: string | null;
  msUntilEventEnds: number;
  msUntilEftClears: number;
  businessDaysRemaining: number;
  unlockDateFormatted: string;
  countdownLabel: string;
  statusLabel: string;
}

/**
 * Adds N Mon–Fri business days (in UTC) to a given timestamp, preserving the time-of-day.
 * Matches PostgreSQL `public.add_business_days(TIMESTAMPTZ, INTEGER)` identically.
 */
export function addBusinessDaysUtc(
  startInput: string | Date,
  businessDays = EFT_SETTLEMENT_BUSINESS_DAYS
): Date | null {
  const start = startInput instanceof Date ? new Date(startInput.getTime()) : new Date(startInput);
  if (Number.isNaN(start.getTime())) return null;

  const targetDays = Math.max(0, Math.floor(businessDays));
  if (targetDays === 0) return start;

  const cursor = new Date(start.getTime());
  let counted = 0;
  let guard = 0;
  while (counted < targetDays && guard < 365) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const utcDay = cursor.getUTCDay(); // 0=Sun, 1=Mon ... 5=Fri, 6=Sat
    if (utcDay >= 1 && utcDay <= 5) {
      counted += 1;
    }
    guard += 1;
  }
  return cursor;
}

/**
 * Counts how many Mon–Fri business days remain between `fromDate` and `targetDate`.
 */
export function countBusinessDaysRemainingUtc(fromDate: Date, targetDate: Date): number {
  if (targetDate.getTime() <= fromDate.getTime()) return 0;

  const cursor = new Date(Date.UTC(fromDate.getUTCFullYear(), fromDate.getUTCMonth(), fromDate.getUTCDate()));
  const endDay = Date.UTC(targetDate.getUTCFullYear(), targetDate.getUTCMonth(), targetDate.getUTCDate());
  let count = 0;
  let guard = 0;

  while (cursor.getTime() < endDay && guard < 365) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const utcDay = cursor.getUTCDay();
    if (utcDay >= 1 && utcDay <= 5) {
      count += 1;
    }
    guard += 1;
  }
  return count;
}

export function formatCountdownDuration(ms: number): string {
  if (ms <= 0) return 'Now';
  const totalMinutes = Math.ceil(ms / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function getEventEftSettlementInfo(
  event?: Pick<Event, 'status' | 'startDate' | 'endDate'> | null,
  nowMs = Date.now()
): EventEftSettlementInfo {
  if (!event || event.status === 'cancelled' || event.status === 'draft') {
    return {
      isEnded: false,
      isClearedForEft: false,
      phase: 'draft_or_cancelled',
      eventEndAtIso: null,
      unlockAtIso: null,
      msUntilEventEnds: 0,
      msUntilEftClears: 0,
      businessDaysRemaining: 0,
      unlockDateFormatted: 'N/A',
      countdownLabel: event?.status === 'cancelled' ? 'Held for refunds' : 'Draft event',
      statusLabel:
        event?.status === 'cancelled'
          ? 'Cancelled — Held for Refunds'
          : 'Draft — Not Active',
    };
  }

  const rawEndIso = event.endDate || event.startDate;
  const parsedEndMs = Date.parse(rawEndIso);
  if (Number.isNaN(parsedEndMs)) {
    const isMarkedEnded = event.status === 'ended';
    return {
      isEnded: isMarkedEnded,
      isClearedForEft: false,
      phase: isMarkedEnded ? 'clearing_t4' : 'upcoming_escrow',
      eventEndAtIso: null,
      unlockAtIso: null,
      msUntilEventEnds: 0,
      msUntilEftClears: 0,
      businessDaysRemaining: EFT_SETTLEMENT_BUSINESS_DAYS,
      unlockDateFormatted: 'TBD',
      countdownLabel: 'Pending event end timestamp',
      statusLabel: 'T+4 Business Days Pending Date',
    };
  }

  const effectiveEndMs =
    event.status === 'ended' && parsedEndMs > nowMs ? nowMs : parsedEndMs;
  const effectiveEndDate = new Date(effectiveEndMs);
  const isEnded = event.status === 'ended' || effectiveEndMs <= nowMs;
  const unlockDate = addBusinessDaysUtc(effectiveEndDate, EFT_SETTLEMENT_BUSINESS_DAYS);
  const unlockMs = unlockDate ? unlockDate.getTime() : effectiveEndMs;
  const isClearedForEft = isEnded && nowMs >= unlockMs;

  const msUntilEventEnds = Math.max(0, effectiveEndMs - nowMs);
  const msUntilEftClears = Math.max(0, unlockMs - nowMs);
  const businessDaysRemaining = isClearedForEft
    ? 0
    : countBusinessDaysRemainingUtc(new Date(nowMs), unlockDate || effectiveEndDate);

  const unlockDateFormatted = unlockDate
    ? unlockDate.toLocaleDateString('en-ZA', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : 'TBD';

  const endDateFormatted = effectiveEndDate.toLocaleDateString('en-ZA', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  if (isClearedForEft) {
    return {
      isEnded: true,
      isClearedForEft: true,
      phase: 'cleared_for_eft',
      eventEndAtIso: effectiveEndDate.toISOString(),
      unlockAtIso: unlockDate ? unlockDate.toISOString() : null,
      msUntilEventEnds: 0,
      msUntilEftClears: 0,
      businessDaysRemaining: 0,
      unlockDateFormatted,
      countdownLabel: 'Cleared · Ready for EFT',
      statusLabel: `Event Completed · EFT Cleared (T+4)`,
    };
  }

  if (isEnded) {
    return {
      isEnded: true,
      isClearedForEft: false,
      phase: 'clearing_t4',
      eventEndAtIso: effectiveEndDate.toISOString(),
      unlockAtIso: unlockDate ? unlockDate.toISOString() : null,
      msUntilEventEnds: 0,
      msUntilEftClears,
      businessDaysRemaining,
      unlockDateFormatted,
      countdownLabel: `Clears in ${formatCountdownDuration(msUntilEftClears)}`,
      statusLabel: `T+4 Clearing (${businessDaysRemaining} bd left · ${unlockDateFormatted})`,
    };
  }

  return {
    isEnded: false,
    isClearedForEft: false,
    phase: 'upcoming_escrow',
    eventEndAtIso: effectiveEndDate.toISOString(),
    unlockAtIso: unlockDate ? unlockDate.toISOString() : null,
    msUntilEventEnds,
    msUntilEftClears,
    businessDaysRemaining,
    unlockDateFormatted,
    countdownLabel: `EFT unlocks ${unlockDateFormatted}`,
    statusLabel: `Ends ${endDateFormatted} · EFT ${unlockDateFormatted} (T+4 bd)`,
  };
}

/**
 * Validates IBAN using ISO 13616 Mod-97 check.
 */
export function isValidIbanFormat(raw: string): boolean {
  const cleaned = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(cleaned)) return false;
  const rearranged = cleaned.slice(4) + cleaned.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    const expanded = code >= 65 && code <= 90 ? String(code - 55) : ch;
    for (const digitChar of expanded) {
      remainder = (remainder * 10 + Number(digitChar)) % 97;
    }
  }
  return remainder === 1;
}

/**
 * Validates SWIFT / BIC (8 or 11 alphanumeric characters).
 */
export function isValidSwiftBic(raw: string): boolean {
  const cleaned = raw.replace(/\s+/g, '').toUpperCase();
  return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(cleaned);
}
