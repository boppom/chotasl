import crypto from 'node:crypto';
import { ProxyAgent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours (Fyers daily token resets ~06:30 IST)
const MAX_SESSIONS = 2000;

export const FYERS_STATE_COOKIE_NAME = 'fyers_oauth_state_nonce';
export const FYERS_SESSION_COOKIE_NAME = 'fyers_oauth_session';
export const FYERS_TOKEN_COOKIE_NAME = 'fyers_oauth_token';

interface PendingStateEntry {
  nonceHash: string;
  expiresAt: number;
}

interface SessionEntry {
  accessToken: string;
  fyersId?: string;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __fyersOAuthPendingStates?: Map<string, PendingStateEntry>;
  __fyersOAuthSessions?: Map<string, SessionEntry>;
  __fyersSessionKey?: Buffer;
  __fyersProxyAgentUrl?: string;
  __fyersProxyAgent?: ProxyAgent;
};

const pendingStates = (globalStore.__fyersOAuthPendingStates ??= new Map());
const sessions = (globalStore.__fyersOAuthSessions ??= new Map());

export function getAppUrl(): string {
  const explicit = (process.env['APP_URL'] || '').trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const vercelProd = (process.env['VERCEL_PROJECT_PRODUCTION_URL'] || '').trim();
  if (vercelProd) return `https://${vercelProd.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`;
  const vercelPreview = (process.env['VERCEL_URL'] || '').trim();
  if (vercelPreview) return `https://${vercelPreview.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`;
  return 'http://localhost:3000';
}

export function getFyersRedirectUri(): string {
  const explicit = (process.env['FYERS_REDIRECT_URI'] || '').trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  return `${getAppUrl()}/auth/callback`;
}

export function getExpectedOrigin(): string {
  const explicitRedirect = (process.env['FYERS_REDIRECT_URI'] || '').trim();
  if (explicitRedirect) {
    try {
      return new URL(explicitRedirect).origin;
    } catch {
      // Fallback to APP_URL origin below
    }
  }
  return new URL(getAppUrl()).origin;
}

export function getAllowedOrigins(): Set<string> {
  const allowed = new Set<string>();
  const addUrlOrigin = (candidate: string | undefined) => {
    if (!candidate) return;
    const trimmed = candidate.trim();
    if (!trimmed) return;
    try {
      const normalized = trimmed.startsWith('http://') || trimmed.startsWith('https://')
        ? trimmed
        : `https://${trimmed}`;
      allowed.add(new URL(normalized).origin);
    } catch {
      // Ignore malformed origin candidates
    }
  };
  addUrlOrigin(getAppUrl());
  addUrlOrigin(process.env['APP_URL']);
  addUrlOrigin(process.env['FYERS_REDIRECT_URI']);
  addUrlOrigin(process.env['VERCEL_PROJECT_PRODUCTION_URL']);
  addUrlOrigin(process.env['VERCEL_URL']);
  return allowed;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  return getAllowedOrigins().has(originHeader);
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function getSigningKey(): Buffer {
  const envSecret = (
    process.env['FYERS_SESSION_SECRET'] ||
    process.env['FYERS_SECRET_KEY'] ||
    ''
  ).trim();
  if (envSecret) {
    return crypto.createHash('sha256').update(`fyers-session:${envSecret}`, 'utf8').digest();
  }
  if (!globalStore.__fyersSessionKey) {
    globalStore.__fyersSessionKey = crypto.randomBytes(32);
  }
  return globalStore.__fyersSessionKey;
}

function signPayload(payloadB64: string): string {
  return crypto
    .createHmac('sha256', getSigningKey())
    .update(payloadB64, 'utf8')
    .digest('base64url');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

// Creates a browser-bound CSRF state token that verifies both via in-memory TTL map
// and HMAC signature (so stateless Vercel serverless cold starts also succeed safely).
export function createFyersOAuthState(): { state: string; nonce: string } {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }

  const nonce = crypto.randomBytes(32).toString('hex');
  const nonceHash = sha256Hex(nonce);
  const exp = now + STATE_TTL_MS;
  const payloadB64 = Buffer.from(
    JSON.stringify({ n: nonceHash, e: exp, r: crypto.randomBytes(8).toString('hex') }),
    'utf8'
  ).toString('base64url');
  const state = `${payloadB64}.${signPayload(payloadB64)}`;

  pendingStates.set(state, { nonceHash, expiresAt: exp });
  return { state, nonce };
}

export function consumeFyersOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): boolean {
  if (!incomingState || !cookieNonce) return false;
  const actualNonceHash = sha256Hex(cookieNonce);

  const memEntry = pendingStates.get(incomingState);
  if (memEntry) {
    pendingStates.delete(incomingState); // Single-use in-process
    if (memEntry.expiresAt <= Date.now()) return false;
    return timingSafeEqualStr(memEntry.nonceHash, actualNonceHash);
  }

  // Stateless fallback for multi-instance serverless deployments (e.g., Vercel)
  // Only valid if signature matches AND browser-bound nonce cookie matches
  const parts = incomingState.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sig] = parts;
  if (!payloadB64 || !sig) return false;
  const expectedSig = signPayload(payloadB64);
  if (!timingSafeEqualStr(sig, expectedSig)) return false;

  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      n?: string;
      e?: number;
    };
    if (typeof decoded.n !== 'string' || typeof decoded.e !== 'number') return false;
    if (decoded.e <= Date.now()) return false;
    return timingSafeEqualStr(decoded.n, actualNonceHash);
  } catch {
    return false;
  }
}

export function saveFyersSessionToken(
  sessionId: string,
  accessToken: string,
  fyersId?: string
): void {
  const now = Date.now();
  for (const [key, entry] of sessions.entries()) {
    if (entry.expiresAt <= now) sessions.delete(key);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }
  sessions.set(sessionId, {
    accessToken,
    fyersId,
    expiresAt: now + SESSION_TTL_MS,
  });
}

export function getFyersSessionEntry(sessionId: string | undefined): SessionEntry | null {
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return entry;
}

export function deleteFyersSessionToken(sessionId: string | undefined): void {
  if (sessionId) sessions.delete(sessionId);
}

// AES-256-GCM sealed HttpOnly cookie so serverless Vercel instances can read the session token safely
export function sealFyersTokenCookie(accessToken: string, fyersId?: string): string {
  const key = getSigningKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const payload = JSON.stringify({
    t: accessToken,
    u: fyersId || '',
    e: Date.now() + SESSION_TTL_MS,
  });
  const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function unsealFyersTokenCookie(
  sealed: string | undefined
): { accessToken: string; fyersId?: string } | null {
  if (!sealed) return null;
  const parts = sealed.split('.');
  if (parts.length !== 3) return null;
  try {
    const [ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, 'base64url');
    const tag = Buffer.from(tagB64, 'base64url');
    const data = Buffer.from(dataB64, 'base64url');
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', getSigningKey(), iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(decrypted) as { t?: string; u?: string; e?: number };
    if (typeof parsed.t !== 'string' || !parsed.t || typeof parsed.e !== 'number') return null;
    if (parsed.e <= Date.now()) return null;
    return { accessToken: parsed.t, fyersId: parsed.u || undefined };
  } catch {
    return null;
  }
}

export function getValidatedStaticProxyUrl(): string | null {
  const raw = (process.env['FYERS_STATIC_PROXY_URL'] || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    // Block loopback and cloud metadata addresses to prevent SSRF misconfiguration
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '169.254.169.254' ||
      host.startsWith('127.') ||
      host.startsWith('169.254.')
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function getProxyAgent(): ProxyAgent | undefined {
  const proxyUrl = getValidatedStaticProxyUrl();
  if (!proxyUrl) return undefined;
  if (globalStore.__fyersProxyAgent && globalStore.__fyersProxyAgentUrl === proxyUrl) {
    return globalStore.__fyersProxyAgent;
  }
  const agent = new ProxyAgent(proxyUrl);
  globalStore.__fyersProxyAgentUrl = proxyUrl;
  globalStore.__fyersProxyAgent = agent;
  return agent;
}

// Routes outbound Fyers API traffic through FYERS_STATIC_PROXY_URL when configured (for SEBI static IP compliance)
export async function fyersFetch(url: string, init?: UndiciRequestInit) {
  const dispatcher = getProxyAgent();
  return undiciFetch(url, {
    ...init,
    dispatcher,
  });
}

export function renderOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'Fyers authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Fyers connected successfully. This window will close automatically.'
    : 'Fyers connection failed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Fyers Authentication</title></head>
  <body style="font-family:system-ui,sans-serif;padding:24px;color:#0f172a;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
