import { getAdminSessionToken, isSafeHttpsUrl } from './security';
import { supabaseGetSession } from './supabase';
import type { EftBankDirectoryEntry } from './eftSettlement';

export type LivePaymentGatewayProvider = 'stripe_card';

export type StripeKeyHealthStatus = 'live' | 'test' | 'expired' | 'invalid' | 'missing';

export interface PaymentGatewayStatus {
  providers: Record<LivePaymentGatewayProvider, boolean>;
  webhooks: Record<LivePaymentGatewayProvider, boolean>;
  payouts: {
    stripe: boolean;
    eftEnabled?: boolean;
    enabled: boolean;
  };
  eft?: {
    stripeConfigured: boolean;
    stripeKeyConfigured?: boolean;
    stripeKeyStatus?: StripeKeyHealthStatus;
    stripeError?: string;
    webhookConfigured: boolean;
    settlementBusinessDays: number;
    autoSweepActive: boolean;
  };
  hasLiveProvider: boolean;
  stripeKeyConfigured?: boolean;
  stripeKeyStatus?: StripeKeyHealthStatus;
  stripeKeyMode?: 'live' | 'test' | 'restricted' | 'missing';
  stripeError?: string;
}

export interface PlatformIntegrationsStatus {
  stripe: {
    configured: boolean;
    active: boolean;
    status: StripeKeyHealthStatus;
    mode: 'live' | 'test' | 'restricted' | 'missing';
    webhookConfigured: boolean;
    error?: string;
  };
  eft: {
    configured: boolean;
    webhookConfigured: boolean;
    autoSweepActive: boolean;
    settlementBusinessDays: number;
  };
  supabase: {
    configured: boolean;
    serviceRoleConfigured: boolean;
  };
  gemini: { configured: boolean };
  openai: { configured: boolean; webhookConfigured: boolean };
  quicket: { configured: boolean; userTokenConfigured: boolean; ready: boolean };
  mailerlite: { configured: boolean };
  zernio: { configured: boolean; accountIdConfigured: boolean; webhookConfigured: boolean };
  alchemy: { configured: boolean; gasPolicyConfigured: boolean; webhookConfigured: boolean };
  googleMaps: { configured: boolean };
}

export interface InitializeGatewayPaymentResult {
  initialized: boolean;
  provider?: LivePaymentGatewayProvider;
  mode?: 'redirect';
  orderReference?: string;
  gatewayReference?: string;
  authorizationUrl?: string;
  customerMessage?: string;
  code?: string;
  requiredEnvVars?: string[];
  error?: string;
}

export interface VerifyGatewayPaymentResult {
  verified: boolean;
  status: 'succeeded' | 'pending' | 'failed';
  provider?: LivePaymentGatewayProvider;
  orderReference?: string;
  gatewayReference?: string;
  amountMinor?: number;
  currency?: string;
  message?: string;
  error?: string;
}

export interface DisburseOrganizerPayoutResult {
  disbursed: boolean;
  queued?: boolean;
  code?: string;
  provider?: 'stripe';
  payoutRail?: 'eft' | 'stripe_connect';
  transferReference?: string;
  status?: string;
  requiredEnvVars?: string[];
  error?: string;
}

export interface VerifyEftBankAccountResult {
  verified: boolean;
  railLabel?: string;
  normalizedAccountNumber?: string;
  normalizedBranchCode?: string;
  normalizedSwiftCode?: string;
  country?: string;
  currency?: string;
  checks?: string[];
  liveGatewayChecked?: boolean;
  error?: string;
}

export interface EftSettlementStatusResponse {
  serverTimeUtc: string;
  settlementBusinessDays: number;
  eft: {
    stripeConfigured: boolean;
    stripeKeyConfigured?: boolean;
    stripeKeyStatus?: StripeKeyHealthStatus;
    stripeError?: string;
    webhookConfigured: boolean;
    autoSweepActive: boolean;
  };
}

export interface EftSettlementSweepResult {
  ok: boolean;
  serverTimeUtc?: string;
  settlementBusinessDays?: number;
  walletSummary?: {
    walletBalanceMinor: number;
    escrowLockedMinor: number;
    availablePayoutMinor: number;
    payoutsCompletedMinor: number;
    bankDetailsConfirmed: boolean;
  };
  clearedEvents?: Array<{
    eventId: string;
    title: string;
    endDate: string;
    unlockAtIso: string;
  }>;
  clearingT4Events?: Array<{
    eventId: string;
    title: string;
    endDate: string;
    unlockAtIso: string;
    businessDaysRemaining: number;
  }>;
  disbursement?: DisburseOrganizerPayoutResult;
  error?: string;
}

async function buildAuthHeaders(): Promise<Record<string, string>> {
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

export async function fetchPaymentGatewayStatus(): Promise<PaymentGatewayStatus | null> {
  try {
    const res = await fetch('/api/payments/status', {
      method: 'GET',
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as PaymentGatewayStatus;
  } catch {
    return null;
  }
}

export async function fetchIntegrationsStatus(): Promise<PlatformIntegrationsStatus | null> {
  try {
    const res = await fetch('/api/integrations/status', {
      method: 'GET',
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as PlatformIntegrationsStatus;
  } catch {
    return null;
  }
}

export async function fetchEftBanksDirectory(country?: string): Promise<{
  banks: EftBankDirectoryEntry[];
  eft?: PaymentGatewayStatus['eft'];
}> {
  try {
    const qs = country ? `?country=${encodeURIComponent(country.toUpperCase())}` : '';
    const res = await fetch(`/api/eft/banks${qs}`, {
      method: 'GET',
      cache: 'no-store',
    });
    if (!res.ok) return { banks: [] };
    return (await res.json()) as { banks: EftBankDirectoryEntry[]; eft?: PaymentGatewayStatus['eft'] };
  } catch {
    return { banks: [] };
  }
}

export async function verifyEftBankAccountOnServer(params: {
  organizerId?: string;
  bankName: string;
  accountHolder: string;
  accountNumber: string;
  confirmAccountNumber: string;
  branchCode?: string;
  swiftCode?: string;
  country: string;
  currency: string;
  accountType?: string;
  persist?: boolean;
}): Promise<VerifyEftBankAccountResult> {
  try {
    const headers = await buildAuthHeaders();
    const res = await fetch('/api/eft/verify-account', {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as VerifyEftBankAccountResult;
    if (!res.ok) {
      return {
        verified: false,
        error: data.error || 'Unable to verify bank account details for EFT clearing.',
      };
    }
    return data;
  } catch (err: any) {
    return {
      verified: false,
      error: err?.message || 'Network error while validating EFT bank details.',
    };
  }
}

export async function fetchEftSettlementStatus(): Promise<EftSettlementStatusResponse | null> {
  try {
    const res = await fetch('/api/eft/settlements/status', {
      method: 'GET',
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as EftSettlementStatusResponse;
  } catch {
    return null;
  }
}

export async function triggerEftSettlementSweep(params: {
  organizerId: string;
  autoDisburse?: boolean;
  currency?: string;
}): Promise<EftSettlementSweepResult> {
  try {
    const headers = await buildAuthHeaders();
    const res = await fetch('/api/eft/settlements/sweep', {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as EftSettlementSweepResult;
    if (!res.ok) {
      return {
        ok: false,
        error: data.error || 'Unable to evaluate T+4 EFT settlements on server.',
      };
    }
    return data;
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Network error checking T+4 EFT settlements.',
    };
  }
}

export async function initializeGatewayPayment(params: {
  provider: LivePaymentGatewayProvider;
  orderReference: string;
  orderId?: string;
  email: string;
  customerName?: string;
  phone?: string;
  eventTitle?: string;
  amountMinor: number;
  currency: string;
  callbackUrl?: string;
}): Promise<InitializeGatewayPaymentResult> {
  try {
    const res = await fetch('/api/payments/initialize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as InitializeGatewayPaymentResult;
    if (!res.ok) {
      return {
        initialized: false,
        code: data.code,
        requiredEnvVars: data.requiredEnvVars,
        error: data.error || 'Payment gateway could not initialize this transaction.',
      };
    }
    if (data.authorizationUrl && !isSafeHttpsUrl(data.authorizationUrl)) {
      return {
        initialized: false,
        error: 'Gateway returned an unsafe redirect URL. Payment aborted for your protection.',
      };
    }
    return data;
  } catch (err: any) {
    return {
      initialized: false,
      error: err?.message || 'Network error while connecting to payment gateway.',
    };
  }
}

export async function verifyGatewayPayment(params: {
  provider: LivePaymentGatewayProvider;
  orderReference: string;
  gatewayReference?: string;
  amountMinor?: number;
  currency?: string;
}): Promise<VerifyGatewayPaymentResult> {
  try {
    const res = await fetch('/api/payments/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as VerifyGatewayPaymentResult & { error?: string };
    if (!res.ok) {
      return {
        verified: false,
        status: 'pending',
        error: data.error || 'Unable to verify payment status.',
      };
    }
    return data;
  } catch (err: any) {
    return {
      verified: false,
      status: 'pending',
      error: err?.message || 'Network error verifying payment.',
    };
  }
}

export async function disburseOrganizerPayout(params: {
  organizerId: string;
  payoutRequestId?: string;
  amountMinor: number;
  currency: string;
  bankName: string;
  accountNumber: string;
  accountHolder: string;
  branchCode?: string;
  swiftCode?: string;
  country?: string;
  accountType?: string;
  eventEndDates?: string[];
}): Promise<DisburseOrganizerPayoutResult> {
  try {
    const headers = await buildAuthHeaders();
    const res = await fetch('/api/payouts/disburse', {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as DisburseOrganizerPayoutResult;
    if (!res.ok) {
      return {
        disbursed: false,
        queued: Boolean(data.queued),
        code: data.code,
        requiredEnvVars: data.requiredEnvVars,
        error: data.error || 'Bank EFT disbursement could not be executed.',
      };
    }
    return data;
  } catch (err: any) {
    return {
      disbursed: false,
      error: err?.message || 'Network error initiating bank EFT transfer.',
    };
  }
}
