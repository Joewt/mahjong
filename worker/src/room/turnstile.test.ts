import { describe, expect, it } from 'vitest';
import { verifyTurnstileToken } from './turnstile';

describe('verifyTurnstileToken', () => {
  const baseEnv = {
    TURNSTILE_SITE_KEY: '0x4AAAAA_TEST_KEY',
    TURNSTILE_SECRET: '0x4AAAAA_TEST_SECRET',
    TURNSTILE_HOSTNAMES: 'mahjong.joe.top',
  };

  it('bypasses only when both sitekey and secret are unconfigured', async () => {
    const res = await verifyTurnstileToken('', {}, '1.2.3.4', 'create_room');
    expect(res).toEqual({ ok: true, bypassed: true });
  });

  it('fails closed when token is missing, oversized, or secret/hostnames missing', async () => {
    expect((await verifyTurnstileToken('', baseEnv, '1.2.3.4', 'create_room')).ok).toBe(false);
    expect(
      (await verifyTurnstileToken('x'.repeat(2049), baseEnv, '1.2.3.4', 'create_room')).ok,
    ).toBe(false);
    expect(
      (
        await verifyTurnstileToken('tok', { TURNSTILE_SITE_KEY: 'k', TURNSTILE_HOSTNAMES: 'a.com' }, '1.2.3.4', 'create_room')
      ).ok,
    ).toBe(false);
    expect(
      (
        await verifyTurnstileToken('tok', { TURNSTILE_SITE_KEY: 'k', TURNSTILE_SECRET: 's' }, '1.2.3.4', 'create_room')
      ).ok,
    ).toBe(false);
  });

  it('accepts valid siteverify response matching expected action and hostname', async () => {
    let sentUrl = '';
    let sentBody = '';
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      sentUrl = String(input);
      sentBody = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          success: true,
          action: 'create_room',
          hostname: 'mahjong.joe.top',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const res = await verifyTurnstileToken('valid-token', baseEnv, '203.0.113.5', 'create_room', {
      fetchFn,
    });
    expect(res).toEqual({ ok: true });
    expect(sentUrl).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(sentBody).toContain('secret=0x4AAAAA_TEST_SECRET');
    expect(sentBody).toContain('response=valid-token');
    expect(sentBody).toContain('remoteip=203.0.113.5');
  });

  it('rejects wrong action, disallowed hostname (such as localhost), failed challenge, or network error', async () => {
    const mkFetch = (payload: unknown, status = 200) =>
      (async () =>
        new Response(JSON.stringify(payload), {
          status,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

    // Action mismatch
    expect(
      await verifyTurnstileToken('tok', baseEnv, '1.2.3.4', 'create_room', {
        fetchFn: mkFetch({ success: true, action: 'other', hostname: 'mahjong.joe.top' }),
      }),
    ).toEqual({ ok: false, reason: 'action_mismatch' });

    // Hostname mismatch (localhost must be rejected by prod allowlist)
    expect(
      await verifyTurnstileToken('tok', baseEnv, '1.2.3.4', 'create_room', {
        fetchFn: mkFetch({ success: true, action: 'create_room', hostname: 'localhost' }),
      }),
    ).toEqual({ ok: false, reason: 'hostname_mismatch' });

    // Challenge rejected
    expect(
      await verifyTurnstileToken('tok', baseEnv, '1.2.3.4', 'create_room', {
        fetchFn: mkFetch({ success: false, 'error-codes': ['invalid-input-response'] }),
      }),
    ).toEqual({ ok: false, reason: 'siteverify_rejected:invalid-input-response' });

    // Non-2xx HTTP -> fail closed
    expect(
      await verifyTurnstileToken('tok', baseEnv, '1.2.3.4', 'create_room', {
        fetchFn: mkFetch({}, 502),
      }),
    ).toEqual({ ok: false, reason: 'siteverify_http_502' });

    // Network throw -> fail closed
    expect(
      await verifyTurnstileToken('tok', baseEnv, '1.2.3.4', 'create_room', {
        fetchFn: (async () => {
          throw new Error('timeout');
        }) as typeof fetch,
      }),
    ).toEqual({ ok: false, reason: 'siteverify_network_error' });
  });
});
