// Dual-layer Admin authentication:
// 1) Cloudflare Zero Trust Access JWT verification (RS256 via remote JWKS)
// 2) Application username/password (PBKDF2-SHA256) + HMAC-SHA256 HttpOnly cookie

export const ADMIN_SESSION_COOKIE = 'mahjong_admin_session';
export const ADMIN_SESSION_TTL_SEC = 8 * 60 * 60; // 8 hours
const JWKS_CACHE_TTL_MS = 10 * 60 * 1000;
const CLOCK_SKEW_SEC = 30;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(input: string): Uint8Array {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const bin = atob(normalized + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  return timingSafeEqual(encoder.encode(a), encoder.encode(b));
}

// ---- PBKDF2-SHA256 Password Hashing ----

export async function hashPassword(password: string, iterations = 100_000): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    key,
    256,
  );
  return `pbkdf2_sha256$${iterations}$${toBase64Url(salt)}$${toBase64Url(new Uint8Array(derived))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!password || !stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 1_000_000) {
    return false;
  }
  try {
    const salt = fromBase64Url(parts[2]!);
    const expected = fromBase64Url(parts[3]!);
    if (salt.length < 8 || expected.length !== 32) return false;
    const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
      'deriveBits',
    ]);
    const derived = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: salt as BufferSource,
        iterations,
        hash: 'SHA-256',
      },
      key,
      256,
    );
    return timingSafeEqual(new Uint8Array(derived), expected);
  } catch {
    return false;
  }
}

// ---- HMAC-SHA256 Session Token & Cookie ----

export interface AdminSessionPayload {
  sub: string;
  iat: number;
  exp: number;
  epoch: number;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function signSessionToken(
  payload: AdminSessionPayload,
  secret: string,
): Promise<string> {
  const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
  return `${body}.${toBase64Url(sig)}`;
}

export async function verifySessionToken(
  token: string | null | undefined,
  secret: string | undefined,
  expectedEpoch: number,
  nowMs = Date.now(),
): Promise<AdminSessionPayload | null> {
  if (!token || !secret) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot >= token.length - 1) return null;
  const body = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);
  try {
    const sig = fromBase64Url(sigB64);
    const key = await importHmacKey(secret);
    const ok = await crypto.subtle.verify(
      'HMAC',
      key,
      sig as BufferSource,
      encoder.encode(body),
    );
    if (!ok) return null;
    const parsed = JSON.parse(decoder.decode(fromBase64Url(body))) as Partial<AdminSessionPayload>;
    const nowSec = Math.floor(nowMs / 1000);
    if (
      typeof parsed.sub !== 'string' ||
      !parsed.sub ||
      typeof parsed.iat !== 'number' ||
      typeof parsed.exp !== 'number' ||
      typeof parsed.epoch !== 'number'
    ) {
      return null;
    }
    if (parsed.exp <= nowSec || parsed.epoch !== expectedEpoch) {
      return null;
    }
    return parsed as AdminSessionPayload;
  } catch {
    return null;
  }
}

export function parseCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const raw of pairs) {
    const idx = raw.indexOf('=');
    if (idx < 0) continue;
    const k = raw.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(raw.slice(idx + 1).trim());
    }
  }
  return null;
}

export function buildSessionCookie(token: string, maxAgeSec: number, secure: boolean): string {
  const parts = [
    `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/admin/api',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookie(secure: boolean): string {
  return buildSessionCookie('', 0, secure);
}

// ---- Cloudflare Access JWT Verification ----

export interface AccessAuthEnv {
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
}

export type AccessCheckResult =
  | {
      ok: true;
      mode: 'cloudflare-access' | 'dev-bypass';
      email: string;
      sub: string;
    }
  | {
      ok: false;
      reason: string;
    };

export interface JwksResponse {
  keys?: JsonWebKey[];
}

export type JwksFetcher = (certsUrl: string) => Promise<JwksResponse>;

interface CachedJwks {
  fetchedAt: number;
  keysByKid: Map<string, CryptoKey>;
}

const jwksCache = new Map<string, CachedJwks>();

async function defaultFetchJwks(certsUrl: string): Promise<JwksResponse> {
  const res = await fetch(certsUrl, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`JWKS fetch failed: ${res.status}`);
  }
  return (await res.json()) as JwksResponse;
}

async function importJwksMap(jwks: JwksResponse): Promise<Map<string, CryptoKey>> {
  const map = new Map<string, CryptoKey>();
  for (const jwk of jwks.keys ?? []) {
    const kid = (jwk as JsonWebKey & { kid?: string }).kid;
    if (!kid || jwk.kty !== 'RSA') continue;
    try {
      const key = await crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      );
      map.set(kid, key);
    } catch {
      // ignore unsupported key entries
    }
  }
  return map;
}

async function resolvePublicKey(
  teamDomain: string,
  kid: string,
  nowMs: number,
  fetcher: JwksFetcher,
): Promise<CryptoKey | null> {
  const certsUrl = `${teamDomain}/cdn-cgi/access/certs`;
  const cached = jwksCache.get(teamDomain);
  if (cached && nowMs - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
    const hit = cached.keysByKid.get(kid);
    if (hit) return hit;
  }
  const fresh = await fetcher(certsUrl);
  const map = await importJwksMap(fresh);
  jwksCache.set(teamDomain, { fetchedAt: nowMs, keysByKid: map });
  return map.get(kid) ?? null;
}

export function clearJwksCacheForTests(): void {
  jwksCache.clear();
}

export async function verifyAccessJwt(
  request: Request,
  env: AccessAuthEnv,
  options?: { nowMs?: number; fetchJwks?: JwksFetcher },
): Promise<AccessCheckResult> {
  const aud = env.CF_ACCESS_AUD?.trim() ?? '';
  const teamDomainRaw = env.CF_ACCESS_TEAM_DOMAIN?.trim() ?? '';
  if (!aud) {
    return {
      ok: true,
      mode: 'dev-bypass',
      email: 'local-dev@localhost',
      sub: 'local-dev',
    };
  }
  if (!teamDomainRaw) {
    return { ok: false, reason: 'missing_team_domain' };
  }
  const teamDomain = teamDomainRaw.replace(/\/+$/, '');
  const token = request.headers.get('Cf-Access-Jwt-Assertion')?.trim();
  if (!token) {
    return { ok: false, reason: 'missing_jwt' };
  }

  const segments = token.split('.');
  if (segments.length !== 3) {
    return { ok: false, reason: 'malformed_jwt' };
  }
  const [headerB64, payloadB64, sigB64] = segments as [string, string, string];

  let header: { alg?: string; kid?: string };
  let payload: {
    iss?: string;
    aud?: string | string[];
    exp?: number;
    nbf?: number;
    email?: string;
    sub?: string;
  };
  try {
    header = JSON.parse(decoder.decode(fromBase64Url(headerB64))) as typeof header;
    payload = JSON.parse(decoder.decode(fromBase64Url(payloadB64))) as typeof payload;
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }

  if (header.alg !== 'RS256' || !header.kid) {
    return { ok: false, reason: 'unsupported_alg' };
  }

  const normalizedIss = typeof payload.iss === 'string' ? payload.iss.replace(/\/+$/, '') : '';
  if (normalizedIss !== teamDomain) {
    return { ok: false, reason: 'invalid_issuer' };
  }

  const audList = Array.isArray(payload.aud)
    ? payload.aud
    : typeof payload.aud === 'string'
      ? [payload.aud]
      : [];
  if (!audList.includes(aud)) {
    return { ok: false, reason: 'invalid_audience' };
  }

  const nowMs = options?.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  if (typeof payload.exp !== 'number' || nowSec >= payload.exp + CLOCK_SKEW_SEC) {
    return { ok: false, reason: 'expired' };
  }
  if (typeof payload.nbf === 'number' && nowSec + CLOCK_SKEW_SEC < payload.nbf) {
    return { ok: false, reason: 'not_yet_valid' };
  }

  try {
    const pubKey = await resolvePublicKey(
      teamDomain,
      header.kid,
      nowMs,
      options?.fetchJwks ?? defaultFetchJwks,
    );
    if (!pubKey) {
      return { ok: false, reason: 'unknown_kid' };
    }
    const sigBytes = fromBase64Url(sigB64);
    const signedBytes = encoder.encode(`${headerB64}.${payloadB64}`);
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      pubKey,
      sigBytes as BufferSource,
      signedBytes,
    );
    if (!valid) {
      return { ok: false, reason: 'invalid_signature' };
    }
  } catch {
    return { ok: false, reason: 'jwks_verification_error' };
  }

  return {
    ok: true,
    mode: 'cloudflare-access',
    email: typeof payload.email === 'string' ? payload.email : '',
    sub: typeof payload.sub === 'string' ? payload.sub : '',
  };
}
