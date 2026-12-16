import { DO_LOCATION_HINT, defaultRoomConfig, isValidCode, normalizeCode } from '../room/config';
import type { RoomEnv } from '../room/room_do';
import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_TTL_SEC,
  type AdminSessionPayload,
  buildClearSessionCookie,
  buildSessionCookie,
  hashPassword,
  parseCookie,
  signSessionToken,
  timingSafeEqualStr,
  verifyAccessJwt,
  verifyPassword,
  verifySessionToken,
} from './auth';
import type { RoomTimingOverrides, SystemSettings } from './registry_do';
import { invalidateSystemSettingsCache } from './settings_cache';

const MAX_ADMIN_BODY_BYTES = 16 * 1024;

function json(status: number, body: unknown, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'same-origin');
  headers.set('X-Frame-Options', 'DENY');
  return new Response(JSON.stringify(body), { status, headers });
}

function errJson(status: number, code: string, message: string, extraHeaders?: HeadersInit): Response {
  return json(status, { code, message }, extraHeaders);
}

async function readBody<T>(request: Request): Promise<T | null> {
  const len = request.headers.get('Content-Length');
  if (len && Number(len) > MAX_ADMIN_BODY_BYTES) return null;
  try {
    const raw = await request.text();
    if (raw.length > MAX_ADMIN_BODY_BYTES) return null;
    if (!raw.trim()) return {} as T;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as T;
  } catch {
    return null;
  }
}

function clientIp(request: Request): string {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

function isHttpsRequest(request: Request): boolean {
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return true;
  }
}

function safeDecodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function parseIntParam(raw: string | null, fallback: number, min: number, max: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(min, Math.trunc(n)), max);
}

function validateTimingOverrides(raw: unknown): { ok: true; timing: RoomTimingOverrides } | { ok: false; message: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'timing 参数格式错误' };
  }
  const input = raw as Record<string, unknown>;
  const bounds: Record<keyof RoomTimingOverrides, { label: string; min: number; max: number }> = {
    turnTimeoutMs: { label: '真人出牌超时', min: 5_000, max: 300_000 },
    botTurnTimeoutMs: { label: '机器人决策上限', min: 1_000, max: 60_000 },
    responseTimeoutMs: { label: '碰杠响应超时', min: 3_000, max: 60_000 },
    takeoverAfterMs: { label: '掉线托管等待', min: 10_000, max: 600_000 },
    cleanupAfterMs: { label: '空房销毁等待', min: 60_000, max: 86_400_000 },
    botDelayMinMs: { label: '机器人最小思考延迟', min: 0, max: 30_000 },
    botDelayMaxMs: { label: '机器人最大思考延迟', min: 0, max: 30_000 },
    dealDelayMs: { label: '开局发牌缓冲', min: 0, max: 10_000 },
    resultDelayMs: { label: '结算切局停顿', min: 500, max: 30_000 },
    phraseCooldownMs: { label: '快捷短语冷却', min: 0, max: 30_000 },
  };
  const out: RoomTimingOverrides = {};
  for (const key of Object.keys(bounds) as Array<keyof RoomTimingOverrides>) {
    const val = input[key];
    if (val === undefined || val === null || val === '') continue;
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      return { ok: false, message: `${bounds[key].label}必须是有效数字` };
    }
    const rounded = Math.round(val);
    if (rounded < bounds[key].min || rounded > bounds[key].max) {
      return {
        ok: false,
        message: `${bounds[key].label}超出允许范围（${bounds[key].min} ~ ${bounds[key].max} ms）`,
      };
    }
    out[key] = rounded;
  }
  const defs = defaultRoomConfig();
  const effMin = out.botDelayMinMs ?? defs.botDelayMinMs;
  const effMax = out.botDelayMaxMs ?? defs.botDelayMaxMs;
  if (effMax < effMin) {
    return { ok: false, message: '机器人最大思考延迟不能小于最小思考延迟' };
  }
  return { ok: true, timing: out };
}

export async function handleAdminApi(
  request: Request,
  url: URL,
  env: RoomEnv,
): Promise<Response> {
  const method = request.method.toUpperCase();
  const path = url.pathname;
  const secureCookie = isHttpsRequest(request);
  const ip = clientIp(request);

  // Layer 1: Cloudflare Zero Trust Access JWT Verification
  const accessCheck = await verifyAccessJwt(request, env);
  if (!accessCheck.ok) {
    return errJson(403, 'ACCESS_DENIED', `Cloudflare Zero Trust 验证失败（${accessCheck.reason}）`);
  }

  if (!env.ADMIN_REGISTRY) {
    return errJson(500, 'REGISTRY_MISSING', '管理注册表未配置');
  }
  const registry = env.ADMIN_REGISTRY.getByName('global', DO_LOCATION_HINT);

  const authState = await registry.getAuthState();
  const configuredUser = env.ADMIN_USERNAME?.trim() || 'admin';
  const effectiveHash = authState.passwordHashOverride || env.ADMIN_PASSWORD_HASH?.trim() || '';
  const sessionSecret = env.ADMIN_SESSION_SECRET?.trim() || '';

  const rawCookie = parseCookie(request.headers.get('Cookie'), ADMIN_SESSION_COOKIE);
  const session: AdminSessionPayload | null = await verifySessionToken(
    rawCookie,
    sessionSecret,
    authState.sessionEpoch,
  );

  // Auth inspection
  if (path === '/admin/api/auth/me') {
    if (method !== 'GET') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
    return json(200, {
      access: {
        mode: accessCheck.mode,
        email: accessCheck.email,
      },
      configured: Boolean(effectiveHash && sessionSecret),
      authenticated: Boolean(session),
      username: session ? session.sub : null,
      expiresAt: session ? session.exp * 1000 : null,
    });
  }

  // Login
  if (path === '/admin/api/auth/login') {
    if (method !== 'POST') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
    if (!effectiveHash || !sessionSecret) {
      return errJson(503, 'ADMIN_NOT_CONFIGURED', '尚未配置管理员密码与会话密钥');
    }
    const body = await readBody<{ username?: string; password?: string }>(request);
    if (!body || typeof body.username !== 'string' || typeof body.password !== 'string') {
      return errJson(400, 'BAD_REQUEST', '请填写用户名和密码');
    }
    const username = body.username.trim();
    const password = body.password;
    const rateKey = `${ip}|${username.toLowerCase()}`;
    const limit = await registry.checkLoginRateLimit(rateKey);
    if (!limit.allowed) {
      return errJson(
        429,
        'RATE_LIMITED',
        `登录尝试过于频繁，请在 ${limit.retryAfterSec} 秒后再试`,
      );
    }

    const userMatch = timingSafeEqualStr(username, configuredUser);
    const passMatch = await verifyPassword(password, effectiveHash);
    if (!userMatch || !passMatch) {
      await registry.recordLoginResult(rateKey, false);
      await registry.appendAuditLog({
        adminUser: username || '(empty)',
        accessEmail: accessCheck.email,
        ip,
        action: 'login_failed',
        target: 'admin_auth',
        detail: { reason: userMatch ? 'bad_password' : 'bad_username' },
      });
      return errJson(401, 'INVALID_CREDENTIALS', '用户名或密码错误');
    }

    await registry.recordLoginResult(rateKey, true);
    const nowSec = Math.floor(Date.now() / 1000);
    const token = await signSessionToken(
      {
        sub: configuredUser,
        iat: nowSec,
        exp: nowSec + ADMIN_SESSION_TTL_SEC,
        epoch: authState.sessionEpoch,
      },
      sessionSecret,
    );
    await registry.appendAuditLog({
      adminUser: configuredUser,
      accessEmail: accessCheck.email,
      ip,
      action: 'login_success',
      target: 'admin_auth',
      detail: { mode: accessCheck.mode },
    });

    return json(
      200,
      {
        ok: true,
        username: configuredUser,
        expiresAt: (nowSec + ADMIN_SESSION_TTL_SEC) * 1000,
      },
      { 'Set-Cookie': buildSessionCookie(token, ADMIN_SESSION_TTL_SEC, secureCookie) },
    );
  }

  // Logout (allowed even if cookie already stale)
  if (path === '/admin/api/auth/logout') {
    if (method !== 'POST') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
    if (session) {
      await registry.appendAuditLog({
        adminUser: session.sub,
        accessEmail: accessCheck.email,
        ip,
        action: 'logout',
        target: 'admin_auth',
      });
    }
    return json(
      200,
      { ok: true },
      { 'Set-Cookie': buildClearSessionCookie(secureCookie) },
    );
  }

  // Layer 2 guard: All remaining endpoints require a valid signed session
  if (!session) {
    return errJson(401, 'UNAUTHORIZED', '请先登录后台账号');
  }

  if (path === '/admin/api/auth/logout-all') {
    if (method !== 'POST') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
    const nextEpoch = await registry.bumpSessionEpoch();
    await registry.appendAuditLog({
      adminUser: session.sub,
      accessEmail: accessCheck.email,
      ip,
      action: 'logout_all',
      target: 'admin_auth',
      detail: { sessionEpoch: nextEpoch },
    });
    return json(
      200,
      { ok: true },
      { 'Set-Cookie': buildClearSessionCookie(secureCookie) },
    );
  }

  if (path === '/admin/api/auth/change-password') {
    if (method !== 'POST') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
    const body = await readBody<{ currentPassword?: string; newPassword?: string }>(request);
    if (!body || typeof body.currentPassword !== 'string' || typeof body.newPassword !== 'string') {
      return errJson(400, 'BAD_REQUEST', '请填写原密码与新密码');
    }
    if (body.newPassword.length < 8 || body.newPassword.length > 128) {
      return errJson(400, 'WEAK_PASSWORD', '新密码长度需为 8-128 个字符');
    }
    const okOld = await verifyPassword(body.currentPassword, effectiveHash);
    if (!okOld) {
      await registry.appendAuditLog({
        adminUser: session.sub,
        accessEmail: accessCheck.email,
        ip,
        action: 'change_password_failed',
        target: 'admin_auth',
      });
      return errJson(400, 'BAD_PASSWORD', '当前密码不正确');
    }
    const nextHash = await hashPassword(body.newPassword);
    const nextEpoch = await registry.updatePasswordOverride(nextHash);
    const nowSec = Math.floor(Date.now() / 1000);
    const refreshed = await signSessionToken(
      {
        sub: session.sub,
        iat: nowSec,
        exp: nowSec + ADMIN_SESSION_TTL_SEC,
        epoch: nextEpoch,
      },
      sessionSecret,
    );
    await registry.appendAuditLog({
      adminUser: session.sub,
      accessEmail: accessCheck.email,
      ip,
      action: 'change_password',
      target: 'admin_auth',
      detail: { sessionEpoch: nextEpoch },
    });
    return json(
      200,
      { ok: true, expiresAt: (nowSec + ADMIN_SESSION_TTL_SEC) * 1000 },
      { 'Set-Cookie': buildSessionCookie(refreshed, ADMIN_SESSION_TTL_SEC, secureCookie) },
    );
  }

  if (path === '/admin/api/overview') {
    if (method !== 'GET') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
    const stats = await registry.getDashboardStats();
    return json(200, {
      stats,
      defaults: defaultRoomConfig(),
    });
  }

  if (path === '/admin/api/rooms') {
    if (method !== 'GET') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
    const status = url.searchParams.get('status') ?? 'active';
    const q = url.searchParams.get('q') ?? '';
    const limit = parseIntParam(url.searchParams.get('limit'), 50, 1, 200);
    const offset = parseIntParam(url.searchParams.get('offset'), 0, 0, 100_000);
    const data = await registry.listRooms({ status, q, limit, offset });
    return json(200, data);
  }

  if (path.startsWith('/admin/api/rooms/')) {
    const rest = path.slice('/admin/api/rooms/'.length);
    const parts = rest.split('/').filter(Boolean);
    const rawCode = parts[0] ?? '';
    const decodedCode = safeDecodeSegment(rawCode);
    if (decodedCode === null) {
      return errJson(400, 'BAD_REQUEST', '房间码编码格式不正确');
    }
    const code = normalizeCode(decodedCode);
    if (!isValidCode(code)) {
      return errJson(400, 'BAD_REQUEST', '房间码格式不正确');
    }
    const stub = env.ROOMS.getByName(code, DO_LOCATION_HINT);

    if (parts.length === 1) {
      if (method !== 'GET') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
      const inspect = await stub.adminInspect(code);
      return json(200, inspect);
    }

    const action = parts[1];
    if (parts.length === 2 && action === 'close') {
      if (method !== 'POST') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
      const body = await readBody<{ reason?: string }>(request);
      const reason = body?.reason?.trim() || '房间已被管理员解散';
      const res = await stub.adminForceClose(code, reason);
      if (!res.ok) return errJson(404, 'ROOM_NOT_FOUND', res.error || '房间不存在或已关闭');
      await registry.appendAuditLog({
        adminUser: session.sub,
        accessEmail: accessCheck.email,
        ip,
        action: 'room_force_close',
        target: code,
        detail: { reason },
      });
      return json(200, { ok: true });
    }

    if (parts.length === 2 && action === 'end-match') {
      if (method !== 'POST') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
      const res = await stub.adminForceEndMatch(`管理员(${session.sub})`);
      if (!res.ok) return errJson(400, 'ACTION_FAILED', res.error || '无法结束该对局');
      await registry.appendAuditLog({
        adminUser: session.sub,
        accessEmail: accessCheck.email,
        ip,
        action: 'room_force_end_match',
        target: code,
      });
      return json(200, { ok: true });
    }

    if (parts.length === 2 && action === 'kick') {
      if (method !== 'POST') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
      const body = await readBody<{ seat?: number; reason?: string }>(request);
      const seat = body?.seat;
      if (typeof seat !== 'number' || !Number.isInteger(seat) || seat < 0 || seat > 3) {
        return errJson(400, 'BAD_REQUEST', '座位号无效（需为 0~3）');
      }
      const reason = body?.reason?.trim() || '已被管理员移出房间';
      const res = await stub.adminKickSeat(seat, reason);
      if (!res.ok) return errJson(400, 'ACTION_FAILED', res.error || '踢出失败');
      await registry.appendAuditLog({
        adminUser: session.sub,
        accessEmail: accessCheck.email,
        ip,
        action: 'room_kick_seat',
        target: `${code}#seat${seat}`,
        detail: { seat, reason },
      });
      return json(200, { ok: true });
    }

    if (parts.length === 2 && action === 'announce') {
      if (method !== 'POST') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
      const body = await readBody<{ text?: string }>(request);
      const text = body?.text?.trim() ?? '';
      if (!text || [...text].length > 120) {
        return errJson(400, 'BAD_REQUEST', '通知内容需在 1-120 字之间');
      }
      const res = await stub.adminBroadcastNotice(text);
      if (!res.ok) return errJson(404, 'ROOM_NOT_FOUND', res.error || '房间不存在或已关闭');
      await registry.appendAuditLog({
        adminUser: session.sub,
        accessEmail: accessCheck.email,
        ip,
        action: 'room_notice',
        target: code,
        detail: { text, recipients: res.recipients },
      });
      return json(200, res);
    }

    return errJson(404, 'NOT_FOUND', '接口不存在');
  }

  if (path === '/admin/api/matches') {
    if (method !== 'GET') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
    const status = url.searchParams.get('status') ?? 'all';
    const q = url.searchParams.get('q') ?? '';
    const limit = parseIntParam(url.searchParams.get('limit'), 50, 1, 200);
    const offset = parseIntParam(url.searchParams.get('offset'), 0, 0, 100_000);
    const data = await registry.listMatches({ status, q, limit, offset });
    return json(200, data);
  }

  if (path.startsWith('/admin/api/matches/')) {
    if (method !== 'GET') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
    const rawCode = path.slice('/admin/api/matches/'.length);
    const decodedCode = safeDecodeSegment(rawCode);
    if (decodedCode === null) {
      return errJson(400, 'BAD_REQUEST', '房间码编码格式不正确');
    }
    const code = normalizeCode(decodedCode);
    if (!isValidCode(code)) {
      return errJson(400, 'BAD_REQUEST', '房间码格式不正确');
    }
    const matches = await env.ROOMS.getByName(code, DO_LOCATION_HINT).history(code, '');
    return json(200, { room: code, matches });
  }

  if (path === '/admin/api/settings') {
    if (method === 'GET') {
      const settings = await registry.getSystemSettings();
      return json(200, { settings, defaults: defaultRoomConfig() });
    }
    if (method === 'PUT') {
      const body = await readBody<Partial<SystemSettings>>(request);
      if (!body) return errJson(400, 'BAD_REQUEST', '请求格式不正确');
      const cur = await registry.getSystemSettings();

      const announcement =
        typeof body.announcement === 'string' ? body.announcement.trim().slice(0, 300) : cur.announcement;
      const announcementEnabled =
        typeof body.announcementEnabled === 'boolean'
          ? body.announcementEnabled
          : cur.announcementEnabled;
      const turnstileEnabled =
        typeof body.turnstileEnabled === 'boolean' ? body.turnstileEnabled : cur.turnstileEnabled;
      const maintenanceMode =
        typeof body.maintenanceMode === 'boolean' ? body.maintenanceMode : cur.maintenanceMode;
      const maintenanceMessage =
        typeof body.maintenanceMessage === 'string' && body.maintenanceMessage.trim()
          ? body.maintenanceMessage.trim().slice(0, 200)
          : cur.maintenanceMessage;

      let nextTiming = cur.timing;
      if (body.timing !== undefined) {
        const checked = validateTimingOverrides(body.timing);
        if (!checked.ok) {
          return errJson(400, 'INVALID_TIMING', checked.message);
        }
        nextTiming = checked.timing;
      }

      const saved = await registry.updateSystemSettings({
        announcement,
        announcementEnabled,
        turnstileEnabled,
        maintenanceMode,
        maintenanceMessage,
        timing: nextTiming,
      });
      invalidateSystemSettingsCache();

      await registry.appendAuditLog({
        adminUser: session.sub,
        accessEmail: accessCheck.email,
        ip,
        action: 'settings_update',
        target: 'system_config',
        detail: saved as unknown as Record<string, unknown>,
      });

      return json(200, { settings: saved, defaults: defaultRoomConfig() });
    }
    return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
  }

  if (path === '/admin/api/settings/reset') {
    if (method !== 'POST') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
    const saved = await registry.resetSystemSettings();
    invalidateSystemSettingsCache();
    await registry.appendAuditLog({
      adminUser: session.sub,
      accessEmail: accessCheck.email,
      ip,
      action: 'settings_reset',
      target: 'system_config',
    });
    return json(200, { settings: saved, defaults: defaultRoomConfig() });
  }

  if (path === '/admin/api/audit-logs') {
    if (method !== 'GET') return errJson(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
    const action = url.searchParams.get('action') ?? '';
    const limit = parseIntParam(url.searchParams.get('limit'), 50, 1, 200);
    const offset = parseIntParam(url.searchParams.get('offset'), 0, 0, 100_000);
    const data = await registry.listAuditLogs({ action, limit, offset });
    return json(200, data);
  }

  return errJson(404, 'NOT_FOUND', '后台接口不存在');
}
