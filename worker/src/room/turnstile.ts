// Server-side Cloudflare Turnstile siteverify helper (fail-closed in production).

export interface TurnstileEnv {
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_HOSTNAMES?: string;
}

export type TurnstileCheckResult =
  | { ok: true; bypassed?: boolean }
  | { ok: false; reason: string };

interface SiteverifyPayload {
  success?: boolean;
  action?: string;
  hostname?: string;
  'error-codes'?: string[];
}

export async function verifyTurnstileToken(
  token: unknown,
  env: TurnstileEnv,
  clientIp: string,
  expectedAction: string,
  options?: { fetchFn?: typeof fetch },
): Promise<TurnstileCheckResult> {
  const siteKey = env.TURNSTILE_SITE_KEY?.trim() ?? '';
  const secret = env.TURNSTILE_SECRET?.trim() ?? '';

  // Local dev / unit tests with Turnstile completely unconfigured.
  if (!siteKey && !secret) {
    return { ok: true, bypassed: true };
  }

  if (!secret) {
    return { ok: false, reason: 'missing_turnstile_secret' };
  }

  const expectedHostnames = new Set(
    (env.TURNSTILE_HOSTNAMES ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
  if (expectedHostnames.size === 0) {
    return { ok: false, reason: 'missing_turnstile_hostnames' };
  }

  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) {
    return { ok: false, reason: 'invalid_token_format' };
  }

  const params = new URLSearchParams({
    secret,
    response: token,
  });
  if (clientIp) {
    params.set('remoteip', clientIp);
  }

  let data: SiteverifyPayload;
  try {
    const fetchImpl = options?.fetchFn ?? fetch;
    const res = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(10_000),
      body: params,
    });
    if (!res.ok) {
      return { ok: false, reason: `siteverify_http_${res.status}` };
    }
    data = (await res.json()) as SiteverifyPayload;
  } catch {
    return { ok: false, reason: 'siteverify_network_error' };
  }

  if (data.success !== true) {
    const codes = Array.isArray(data['error-codes']) ? data['error-codes'].join(',') : 'failed';
    return { ok: false, reason: `siteverify_rejected:${codes}` };
  }
  if (data.action !== expectedAction) {
    return { ok: false, reason: 'action_mismatch' };
  }
  const hostname = typeof data.hostname === 'string' ? data.hostname.toLowerCase() : '';
  if (!expectedHostnames.has(hostname)) {
    return { ok: false, reason: 'hostname_mismatch' };
  }

  return { ok: true };
}
