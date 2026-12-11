/**
 * NEXORA Security & Cryptographic Utility Module
 * - CSPRNG token & reference generation (Web Crypto API)
 * - RFC-4180 CSV export with Spreadsheet Formula Injection neutralization
 * - URL, Email, Input, and Prototype-Pollution-safe JSON guards
 * - Salted SHA-256 credential verification for offline fallback mode
 */

const LOCAL_CRED_STORAGE_KEY = 'nexora_local_auth_vault_v1';

// ============================================================================
// 1. Cryptographically Secure Pseudo-Random Generators (CSPRNG)
// ============================================================================

export function getRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
    return bytes;
  }
  throw new Error('Cryptographically secure random number generator is unavailable in this environment.');
}

export function generateRandomHex(byteLength = 12): string {
  const bytes = getRandomBytes(byteLength);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function generateRandomDigits(digits = 6): string {
  const bytes = getRandomBytes(digits);
  let out = '';
  for (let i = 0; i < digits; i++) {
    out += (bytes[i] % 10).toString();
  }
  return out;
}

export function generateUniqueId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${generateRandomHex(4)}`;
}

export function generateOrderReference(): string {
  return `NX-${generateRandomDigits(6)}-${generateRandomHex(2).toUpperCase()}`;
}

export function generateTransactionReference(): string {
  return `TXN-${generateRandomHex(6).toUpperCase()}`;
}

export function generateTicketCode(sequenceNumber: number): string {
  return `NX-${generateRandomDigits(6)}-${sequenceNumber}`;
}

export function generateTicketToken(): string {
  return `nx_${generateRandomHex(16)}`;
}

export function generateClaimToken(): string {
  return `CLAIM-${generateRandomHex(5).toUpperCase()}-${Date.now().toString(36).slice(-3).toUpperCase()}`;
}

export function generateHmacFingerprint(): string {
  return `hmac_sha256_${generateRandomHex(10)}`;
}

// ============================================================================
// 2. CSV Formula Injection Protection & Safe Exporter
// ============================================================================

const DANGEROUS_CSV_PREFIX = /^[\s\u0000-\u001F]*[=+\-@\t\r]/;

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) and formats RFC-4180 CSV cell.
 */
export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '""';
  let str = String(value).replace(/\r\n/g, ' ').replace(/[\r\n]/g, ' ');
  if (DANGEROUS_CSV_PREFIX.test(str)) {
    str = `'${str}`;
  }
  const escaped = str.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function buildSafeCsv(headers: string[], rows: unknown[][]): string {
  const headerLine = headers.map(sanitizeCsvCell).join(',');
  const dataLines = rows.map((row) => row.map(sanitizeCsvCell).join(','));
  return [headerLine, ...dataLines].join('\n');
}

export function downloadSafeCsv(filename: string, headers: string[], rows: unknown[][]): void {
  const safeFilename = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  const csv = buildSafeCsv(headers, rows);
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = safeFilename.endsWith('.csv') ? safeFilename : `${safeFilename}.csv`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================================
// 3. Input Validation, URL Guards & Safe JSON Parsing
// ============================================================================

export function isValidEmail(email: string): boolean {
  const trimmed = email.trim();
  if (trimmed.length < 5 || trimmed.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

export function sanitizeText(input: unknown, maxLength = 500): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLength);
}

export function isSafeHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export type PlatformRole =
  | 'attendee'
  | 'organizer'
  | 'scanner'
  | 'admin'
  | 'support_lead'
  | 'gate_supervisor';

export const ALL_PLATFORM_ROLES: ReadonlySet<PlatformRole> = new Set<PlatformRole>([
  'attendee',
  'organizer',
  'scanner',
  'admin',
  'support_lead',
  'gate_supervisor',
]);

export function normalizePlatformRole(
  rawRole: unknown,
  fallback: PlatformRole = 'attendee'
): PlatformRole {
  if (typeof rawRole === 'string') {
    const cleaned = rawRole.trim().toLowerCase() as PlatformRole;
    if (ALL_PLATFORM_ROLES.has(cleaned)) {
      return cleaned;
    }
  }
  return fallback;
}

export function sanitizeSelfSignupRole(role: unknown): 'attendee' | 'organizer' {
  return role === 'organizer' ? 'organizer' : 'attendee';
}

export function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    const parsed = JSON.parse(raw, (key, value) => {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        return undefined;
      }
      return value;
    });
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

// ============================================================================
// 4. Super Admin Session Token Helpers (In-memory server-signed token)
// ============================================================================

let inMemoryAdminToken: string | null = null;

export function getAdminSessionToken(): string | null {
  return inMemoryAdminToken;
}

export function setAdminSessionToken(token: string): void {
  inMemoryAdminToken = token;
}

export function clearAdminSessionToken(): void {
  inMemoryAdminToken = null;
}

// ============================================================================
// 5. Offline-Mode Salted Password Hashing (Only used when Supabase is unconfigured)
// ============================================================================

interface LocalCredentialRecord {
  id: string;
  email: string;
  name: string;
  role: 'attendee' | 'organizer';
  saltHex: string;
  hashHex: string;
  createdAt: string;
}

async function deriveSaltedPasswordHash(password: string, saltHex: string): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Web Crypto API is required for password verification.');
  }
  const encoder = new TextEncoder();
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const saltBytes = new Uint8Array(saltHex.match(/.{1,2}/g)!.map((byte) => parseInt(byte, 16)));
  const bits = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('');
}

function constantTimeStringEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function loadLocalVault(): Record<string, LocalCredentialRecord> {
  try {
    const raw = localStorage.getItem(LOCAL_CRED_STORAGE_KEY);
    if (!raw) return {};
    return safeJsonParse<Record<string, LocalCredentialRecord>>(raw, {});
  } catch {
    return {};
  }
}

function saveLocalVault(vault: Record<string, LocalCredentialRecord>): void {
  try {
    localStorage.setItem(LOCAL_CRED_STORAGE_KEY, JSON.stringify(vault));
  } catch {
    // Ignore storage quota errors
  }
}

const COMMON_WEAK_PASSWORDS = new Set([
  'password',
  'password123',
  '12345678',
  '123456789',
  '1234567890',
  'qwerty123',
  'letmein123',
  'admin123',
  'welcome1',
  'nexora123',
  'iloveyou1',
  'passw0rd',
]);

function pickUnbiasedChar(alphabet: string): string {
  const maxValid = Math.floor(256 / alphabet.length) * alphabet.length;
  while (true) {
    const [byte] = getRandomBytes(1);
    if (byte < maxValid) {
      return alphabet[byte % alphabet.length];
    }
  }
}

/**
 * Generates a high-entropy CSPRNG password guaranteed to include uppercase,
 * lowercase, numeric, and symbol characters using unbiased rejection sampling.
 */
export function generateStrongPassword(length = 16): string {
  const targetLen = Math.max(12, Math.min(length, 64));
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*-_=+?';
  const allChars = `${upper}${lower}${digits}${symbols}`;

  const chars: string[] = [
    pickUnbiasedChar(upper),
    pickUnbiasedChar(lower),
    pickUnbiasedChar(digits),
    pickUnbiasedChar(symbols),
  ];

  while (chars.length < targetLen) {
    chars.push(pickUnbiasedChar(allChars));
  }

  // Cryptographic Fisher-Yates shuffle
  for (let i = chars.length - 1; i > 0; i--) {
    const maxValid = Math.floor(256 / (i + 1)) * (i + 1);
    let randByte = 255;
    do {
      [randByte] = getRandomBytes(1);
    } while (randByte >= maxValid);
    const j = randByte % (i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }

  return chars.join('');
}

export interface PasswordStrengthResult {
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  color: string;
  meetsPolicy: boolean;
  issues: string[];
}

export function evaluatePasswordStrength(password: string, email?: string): PasswordStrengthResult {
  if (!password) {
    return {
      score: 0,
      label: '',
      color: 'bg-gray-200',
      meetsPolicy: false,
      issues: ['Password is required.'],
    };
  }

  const lower = password.toLowerCase();
  const issues: string[] = [];

  if (password.length < 8) {
    issues.push('Use at least 8 characters (12+ recommended).');
  }
  const hasUpper = /[A-Z]/.test(password);
  const hasLower = /[a-z]/.test(password);
  const hasDigit = /[0-9]/.test(password);
  const hasSymbol = /[^A-Za-z0-9]/.test(password);

  if (!hasUpper) issues.push('Add an uppercase letter.');
  if (!hasLower) issues.push('Add a lowercase letter.');
  if (!hasDigit) issues.push('Add a number.');
  if (!hasSymbol) issues.push('Add a special symbol.');

  if (COMMON_WEAK_PASSWORDS.has(lower)) {
    issues.push('Avoid commonly leaked passwords.');
  }

  const emailLocal = email ? email.trim().toLowerCase().split('@')[0] : '';
  if (emailLocal && emailLocal.length >= 4 && lower.includes(emailLocal)) {
    issues.push('Do not include your email address in your password.');
  }

  let scoreNum = 0;
  if (password.length >= 8) scoreNum += 1;
  if (password.length >= 12) scoreNum += 1;
  if (hasUpper && hasLower) scoreNum += 1;
  if (hasDigit && hasSymbol) scoreNum += 1;

  const isWeakPattern =
    COMMON_WEAK_PASSWORDS.has(lower) ||
    Boolean(emailLocal && emailLocal.length >= 4 && lower.includes(emailLocal));

  if (isWeakPattern) {
    scoreNum = Math.min(scoreNum, 1);
  }

  const clampedScore = Math.max(1, Math.min(scoreNum, 4)) as 1 | 2 | 3 | 4;
  const varietyCount = [hasUpper, hasLower, hasDigit, hasSymbol].filter(Boolean).length;
  const meetsPolicy =
    password.length >= 8 &&
    !isWeakPattern &&
    (varietyCount >= 3 || (password.length >= 12 && varietyCount >= 2));

  if (clampedScore === 1) {
    return { score: 1, label: 'Weak', color: 'bg-red-500', meetsPolicy, issues };
  }
  if (clampedScore === 2) {
    return { score: 2, label: 'Fair', color: 'bg-amber-500', meetsPolicy, issues };
  }
  if (clampedScore === 3) {
    return { score: 3, label: 'Good', color: 'bg-blue-500', meetsPolicy, issues };
  }
  return { score: 4, label: 'Strong', color: 'bg-emerald-500', meetsPolicy, issues };
}

// Per-account brute-force protection for offline fallback auth
const MAX_LOCAL_FAILED_ATTEMPTS = 5;
const LOCAL_LOCKOUT_MS = 5 * 60 * 1000;
const localLoginAttemptTracker = new Map<string, { failures: number; lockedUntil: number }>();

export async function registerLocalCredential(params: {
  email: string;
  password: string;
  name: string;
  role: 'attendee' | 'organizer';
}): Promise<{ id: string; email: string; name: string; role: 'attendee' | 'organizer' }> {
  const email = params.email.trim().toLowerCase();
  const strength = evaluatePasswordStrength(params.password, email);
  if (!strength.meetsPolicy) {
    throw new Error(
      strength.issues[0] ||
        'Please choose a stronger password (min 8 characters with mixed letters, numbers, or symbols).'
    );
  }

  const vault = loadLocalVault();
  if (vault[email]) {
    throw new Error('An account with this email already exists.');
  }
  const saltHex = generateRandomHex(16);
  const hashHex = await deriveSaltedPasswordHash(params.password, saltHex);
  const id = generateUniqueId('usr');
  const record: LocalCredentialRecord = {
    id,
    email,
    name: sanitizeText(params.name, 100) || email.split('@')[0],
    role: sanitizeSelfSignupRole(params.role),
    saltHex,
    hashHex,
    createdAt: new Date().toISOString(),
  };
  vault[email] = record;
  saveLocalVault(vault);
  return { id: record.id, email: record.email, name: record.name, role: record.role };
}

export async function verifyLocalCredential(
  emailInput: string,
  password: string
): Promise<{ id: string; email: string; name: string; role: 'attendee' | 'organizer' }> {
  const email = emailInput.trim().toLowerCase();
  const now = Date.now();
  const tracker = localLoginAttemptTracker.get(email);
  if (tracker && tracker.lockedUntil > now) {
    const remainingSec = Math.ceil((tracker.lockedUntil - now) / 1000);
    throw new Error(`Too many failed sign-in attempts. Please wait ${remainingSec}s and try again.`);
  }

  const vault = loadLocalVault();
  const record = vault[email];
  if (!record) {
    const nextFailures = (tracker?.failures || 0) + 1;
    localLoginAttemptTracker.set(email, {
      failures: nextFailures,
      lockedUntil: nextFailures >= MAX_LOCAL_FAILED_ATTEMPTS ? now + LOCAL_LOCKOUT_MS : 0,
    });
    throw new Error('Invalid login credentials.');
  }
  const computedHash = await deriveSaltedPasswordHash(password, record.saltHex);
  if (!constantTimeStringEqual(computedHash, record.hashHex)) {
    const nextFailures = (tracker?.failures || 0) + 1;
    localLoginAttemptTracker.set(email, {
      failures: nextFailures,
      lockedUntil: nextFailures >= MAX_LOCAL_FAILED_ATTEMPTS ? now + LOCAL_LOCKOUT_MS : 0,
    });
    throw new Error('Invalid login credentials.');
  }

  localLoginAttemptTracker.delete(email);
  return {
    id: record.id,
    email: record.email,
    name: record.name,
    role: sanitizeSelfSignupRole(record.role),
  };
}

// ============================================================================
// 6. Cookie Consent Preferences & Privacy Sync
// ============================================================================

export interface CookieCatalogItem {
  id: string;
  cookieName: string;
  category: 'essential' | 'functional' | 'analytics' | 'marketing';
  title: string;
  description: string;
  host: string;
  partitioned: boolean;
  httpOnly: boolean;
  secure: boolean;
  activeInRequest: boolean;
  defaultEnabled: boolean;
}

export interface CookieConsentPreferences {
  necessary: boolean;
  functional: boolean;
  analytics: boolean;
  marketing: boolean;
  selectedCookies: Record<string, boolean>;
  updatedAt: string;
  version: string;
}

const COOKIE_CONSENT_STORAGE_KEY = 'nexora_cookie_consent_v1';

export function getStoredCookieConsent(): CookieConsentPreferences | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = safeJsonParse<Partial<CookieConsentPreferences> | null>(raw, null);
    if (!parsed || typeof parsed.functional !== 'boolean' || typeof parsed.analytics !== 'boolean') {
      return null;
    }
    const rawSelected =
      parsed.selectedCookies && typeof parsed.selectedCookies === 'object'
        ? parsed.selectedCookies
        : {};
    const selectedCookies: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(rawSelected)) {
      selectedCookies[k] = Boolean(v);
    }
    return {
      necessary: parsed.necessary !== undefined ? Boolean(parsed.necessary) : true,
      functional: Boolean(parsed.functional),
      analytics: Boolean(parsed.analytics),
      marketing: Boolean(parsed.marketing),
      selectedCookies,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      version: typeof parsed.version === 'string' ? parsed.version : '2026.1',
    };
  } catch {
    return null;
  }
}

export function saveCookieConsentLocally(prefs: CookieConsentPreferences): void {
  try {
    if (typeof window !== 'undefined') {
      localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY, JSON.stringify(prefs));
    }
  } catch {
    // Ignore storage quota restrictions
  }
}

export async function syncCookieConsentToServer(prefs: {
  necessary?: boolean;
  functional: boolean;
  analytics: boolean;
  marketing: boolean;
  selectedCookies?: Record<string, boolean>;
}): Promise<{ preferences: CookieConsentPreferences; catalog: CookieCatalogItem[] }> {
  const fullPrefs: CookieConsentPreferences = {
    necessary: prefs.necessary !== undefined ? Boolean(prefs.necessary) : true,
    functional: Boolean(prefs.functional),
    analytics: Boolean(prefs.analytics),
    marketing: Boolean(prefs.marketing),
    selectedCookies: prefs.selectedCookies || {},
    updatedAt: new Date().toISOString(),
    version: '2026.1',
  };
  saveCookieConsentLocally(fullPrefs);

  try {
    const res = await fetch('/api/privacy/cookie-consent', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'NexoraWeb',
      },
      body: JSON.stringify({
        necessary: fullPrefs.necessary,
        functional: fullPrefs.functional,
        analytics: fullPrefs.analytics,
        marketing: fullPrefs.marketing,
        selectedCookies: fullPrefs.selectedCookies,
      }),
    });
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as {
        preferences?: CookieConsentPreferences;
        catalog?: CookieCatalogItem[];
      } | null;
      if (data?.preferences) {
        saveCookieConsentLocally(data.preferences);
        return {
          preferences: data.preferences,
          catalog: Array.isArray(data.catalog) ? data.catalog : [],
        };
      }
    }
  } catch {
    // Offline fallback already saved locally
  }
  return { preferences: fullPrefs, catalog: [] };
}

export async function fetchServerCookieConsent(): Promise<{
  consented: boolean;
  preferences: CookieConsentPreferences | null;
  catalog: CookieCatalogItem[];
} | null> {
  try {
    const res = await fetch('/api/privacy/cookie-consent', {
      method: 'GET',
      credentials: 'include',
      headers: {
        'X-Requested-With': 'NexoraWeb',
      },
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      consented?: boolean;
      preferences?: CookieConsentPreferences | null;
      catalog?: CookieCatalogItem[];
    } | null;
    if (!data) return null;
    if (data.consented && data.preferences) {
      saveCookieConsentLocally(data.preferences);
    }
    return {
      consented: Boolean(data.consented),
      preferences: data.preferences || null,
      catalog: Array.isArray(data.catalog) ? data.catalog : [],
    };
  } catch {
    // Non-fatal
  }
  return null;
}


