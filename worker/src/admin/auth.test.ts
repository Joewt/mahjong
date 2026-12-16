import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearJwksCacheForTests,
  hashPassword,
  signSessionToken,
  toBase64Url,
  verifyAccessJwt,
  verifyPassword,
  verifySessionToken,
} from './auth';

const encoder = new TextEncoder();

async function signTestJwt(
  privateKey: CryptoKey,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): Promise<string> {
  const h = toBase64Url(encoder.encode(JSON.stringify(header)));
  const p = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(
    await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, encoder.encode(`${h}.${p}`)),
  );
  return `${h}.${p}.${toBase64Url(sig)}`;
}

describe('admin auth: PBKDF2, HMAC session & CF Access JWT', () => {
  beforeEach(() => {
    clearJwksCacheForTests();
  });

  it('hashes and verifies passwords with PBKDF2-SHA256', async () => {
    const hash = await hashPassword('SuperSecret!2026');
    expect(hash.startsWith('pbkdf2_sha256$100000$')).toBe(true);
    expect(await verifyPassword('SuperSecret!2026', hash)).toBe(true);
    expect(await verifyPassword('WrongPassword', hash)).toBe(false);
    expect(await verifyPassword('', hash)).toBe(false);
    expect(await verifyPassword('SuperSecret!2026', 'invalid_hash')).toBe(false);
  });

  it('signs and verifies HMAC session tokens with expiry and epoch revocation', async () => {
    const secret = 'test-session-secret-0123456789abcdef';
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);

    const token = await signSessionToken(
      { sub: 'admin', iat: nowSec, exp: nowSec + 3600, epoch: 3 },
      secret,
    );

    const ok = await verifySessionToken(token, secret, 3, nowMs);
    expect(ok).toMatchObject({ sub: 'admin', epoch: 3 });

    // Epoch mismatch invalidates all older tokens
    expect(await verifySessionToken(token, secret, 4, nowMs)).toBeNull();
    // Expired token fails
    expect(await verifySessionToken(token, secret, 3, nowMs + 4000_000)).toBeNull();
    // Tampered token fails
    expect(await verifySessionToken(token + 'x', secret, 3, nowMs)).toBeNull();
  });

  it('verifies valid Cloudflare Access RS256 JWT and rejects forged/expired/wrong-aud tokens', async () => {
    const kp = (await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    )) as CryptoKeyPair;

    const pubJwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey & {
      kid?: string;
    };
    pubJwk.kid = 'kid-test-1';

    const teamDomain = 'https://team.cloudflareaccess.com';
    const aud = 'aud-henan-mahjong-admin';
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    const fetchJwks = async () => ({ keys: [pubJwk] });

    const validJwt = await signTestJwt(
      kp.privateKey,
      { alg: 'RS256', kid: 'kid-test-1' },
      {
        iss: teamDomain,
        aud: [aud],
        exp: nowSec + 300,
        email: 'admin@example.com',
        sub: 'user-1',
      },
    );

    const reqOk = new Request('https://mahjong.joe.top/admin/api/overview', {
      headers: { 'Cf-Access-Jwt-Assertion': validJwt },
    });
    const resOk = await verifyAccessJwt(
      reqOk,
      { CF_ACCESS_TEAM_DOMAIN: teamDomain, CF_ACCESS_AUD: aud },
      { nowMs, fetchJwks },
    );
    expect(resOk).toEqual({
      ok: true,
      mode: 'cloudflare-access',
      email: 'admin@example.com',
      sub: 'user-1',
    });

    // Missing header -> rejected
    const missingRes = await verifyAccessJwt(
      new Request('https://mahjong.joe.top/admin/api/overview'),
      { CF_ACCESS_TEAM_DOMAIN: teamDomain, CF_ACCESS_AUD: aud },
      { nowMs, fetchJwks },
    );
    expect(missingRes).toEqual({ ok: false, reason: 'missing_jwt' });

    // Wrong audience -> rejected
    const wrongAudJwt = await signTestJwt(
      kp.privateKey,
      { alg: 'RS256', kid: 'kid-test-1' },
      { iss: teamDomain, aud: ['other-aud'], exp: nowSec + 300 },
    );
    const badAudRes = await verifyAccessJwt(
      new Request('https://mahjong.joe.top/admin/api/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': wrongAudJwt },
      }),
      { CF_ACCESS_TEAM_DOMAIN: teamDomain, CF_ACCESS_AUD: aud },
      { nowMs, fetchJwks },
    );
    expect(badAudRes).toEqual({ ok: false, reason: 'invalid_audience' });

    // Expired -> rejected
    const expJwt = await signTestJwt(
      kp.privateKey,
      { alg: 'RS256', kid: 'kid-test-1' },
      { iss: teamDomain, aud: [aud], exp: nowSec - 120 },
    );
    const expRes = await verifyAccessJwt(
      new Request('https://mahjong.joe.top/admin/api/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': expJwt },
      }),
      { CF_ACCESS_TEAM_DOMAIN: teamDomain, CF_ACCESS_AUD: aud },
      { nowMs, fetchJwks },
    );
    expect(expRes).toEqual({ ok: false, reason: 'expired' });

    // Tampered signature -> rejected
    const parts = validJwt.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${parts[2]!.slice(0, -3)}AAA`;
    const tamperedRes = await verifyAccessJwt(
      new Request('https://mahjong.joe.top/admin/api/overview', {
        headers: { 'Cf-Access-Jwt-Assertion': tampered },
      }),
      { CF_ACCESS_TEAM_DOMAIN: teamDomain, CF_ACCESS_AUD: aud },
      { nowMs, fetchJwks },
    );
    expect(tamperedRes).toEqual({ ok: false, reason: 'invalid_signature' });
  });
});
