import { AdminRegistryDurableObject, type RoomTimingOverrides } from './admin/registry_do';
import { handleAdminApi } from './admin/routes';
import { getCachedSystemSettings } from './admin/settings_cache';
import {
  type CreateRoomRequest,
  ERR,
  type ErrorMessage,
  PHRASES,
} from './protocol/protocol';
import {
  CODE_LENGTH,
  DO_LOCATION_HINT,
  generateRoomCode,
  isValidCode,
  normalizeCode,
  sha256Hex,
} from './room/config';
import { RoomDurableObject, type RoomEnv } from './room/room_do';
import { verifyTurnstileToken } from './room/turnstile';

export { AdminRegistryDurableObject, RoomDurableObject };

const MAX_BODY_BYTES = 8 * 1024;

function securityHeaders(headers: Headers): Headers {
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'same-origin');
  headers.set('X-Frame-Options', 'DENY');
  return headers;
}

function jsonResponse(
  status: number,
  body: unknown,
  cacheControl = 'no-store',
): Response {
  const headers = securityHeaders(
    new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
    }),
  );
  return new Response(JSON.stringify(body), { status, headers });
}

function apiError(status: number, code: string, message: string): Response {
  return jsonResponse(status, { code, message });
}

function methodNotAllowed(): Response {
  return apiError(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
}

function originAllowed(request: Request, allowedRaw?: string): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) return true; // Non-browser clients (tests, scripts)
  if (allowedRaw) {
    for (const part of allowedRaw.split(',')) {
      const allowed = part.trim();
      if (!allowed) continue;
      if (allowed === '*' || allowed.toLowerCase() === origin.toLowerCase()) {
        return true;
      }
    }
  }
  try {
    const originUrl = new URL(origin);
    const reqUrl = new URL(request.url);
    const hostHeader = request.headers.get('Host') || reqUrl.host;
    return originUrl.host.toLowerCase() === hostHeader.toLowerCase();
  } catch {
    return false;
  }
}

async function readJsonBody<T>(request: Request): Promise<T | null> {
  const contentLength = request.headers.get('Content-Length');
  if (contentLength && Number(contentLength) > MAX_BODY_BYTES) {
    return null;
  }
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as T;
  } catch {
    return null;
  }
}

function rejectWebSocketWithError(code: string, message: string): Response {
  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  server.accept();
  const errMsg: ErrorMessage = {
    type: 'error',
    code,
    message,
    version: 0,
  };
  try {
    server.send(JSON.stringify(errMsg));
  } catch {
    // ignore
  }
  try {
    server.close(1000, '');
  } catch {
    // ignore
  }
  return new Response(null, { status: 101, webSocket: client });
}

async function handleCreateRoom(request: Request, env: RoomEnv): Promise<Response> {
  const body = await readJsonBody<CreateRoomRequest>(request);
  if (!body) {
    return apiError(400, ERR.BAD_REQUEST, '请求格式不正确');
  }

  const clientIp =
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    '';
  const settings = await getCachedSystemSettings(env);
  // Default to enabled when settings are unavailable (fail closed). Admins can
  // switch Turnstile off from the admin panel, in which case no token is needed.
  const turnstileEnabled = settings?.turnstileEnabled !== false;
  if (turnstileEnabled) {
    const turnstile = await verifyTurnstileToken(body.turnstileToken, env, clientIp, 'create_room');
    if (!turnstile.ok) {
      return apiError(403, 'TURNSTILE_FAILED', '人机验证未通过或已过期，请重新验证后再试');
    }
  }

  let timingOverrides: RoomTimingOverrides | undefined;
  if (settings) {
    if (settings.maintenanceMode) {
      return apiError(
        503,
        'MAINTENANCE',
        settings.maintenanceMessage || '系统维护中，暂不可创建新房间',
      );
    }
    timingOverrides = settings.timing;
  }

  for (let attempt = 0; attempt < 16; attempt++) {
    const code = generateRoomCode();
    const stub = env.ROOMS.getByName(code, DO_LOCATION_HINT);
    const res = await stub.createRoom({
      code,
      name: typeof body.name === 'string' ? body.name : '',
      token: typeof body.token === 'string' ? body.token : '',
      timingOverrides,
    });
    if (res.ok) {
      return jsonResponse(201, {
        code: res.code,
        token: res.token,
        seat: res.seat,
      });
    }
    if (res.collision) continue;
    const status =
      res.code === ERR.NAME_REQUIRED ||
      res.code === ERR.INVALID_NAME ||
      res.code === ERR.BAD_REQUEST
        ? 400
        : 500;
    return apiError(status, res.code, res.message);
  }
  return apiError(500, ERR.INTERNAL_ERROR, '暂时无法分配房间码');
}

async function handlePreviewRoom(codeRaw: string, env: RoomEnv): Promise<Response> {
  const code = normalizeCode(codeRaw);
  if (!isValidCode(code)) {
    return apiError(404, ERR.ROOM_NOT_FOUND, '房间不存在或已关闭');
  }
  const stub = env.ROOMS.getByName(code, DO_LOCATION_HINT);
  const pv = await stub.preview();
  if (!pv.exists) {
    return apiError(404, ERR.ROOM_NOT_FOUND, '房间不存在或已关闭');
  }
  return jsonResponse(200, pv);
}

async function handleHistory(url: URL, env: RoomEnv): Promise<Response> {
  const roomCode = normalizeCode(url.searchParams.get('room') ?? '');
  if (!roomCode) {
    return apiError(400, ERR.BAD_REQUEST, '缺少房间码');
  }
  if (roomCode.length !== CODE_LENGTH) {
    return apiError(400, ERR.BAD_REQUEST, '房间码格式不正确');
  }
  if (!isValidCode(roomCode)) {
    return jsonResponse(200, { room: roomCode, matches: [] });
  }
  const rawToken = (url.searchParams.get('token') ?? '').trim();
  const tokenHash = rawToken ? await sha256Hex(rawToken) : '';
  const stub = env.ROOMS.getByName(roomCode, DO_LOCATION_HINT);
  const matches = await stub.history(roomCode, tokenHash);
  return jsonResponse(200, { room: roomCode, matches });
}

async function handleWS(request: Request, url: URL, env: RoomEnv): Promise<Response> {
  if (!originAllowed(request, env.ALLOWED_ORIGINS)) {
    return new Response('origin not allowed', { status: 403 });
  }
  const upgrade = request.headers.get('Upgrade');
  if (!upgrade || upgrade.toLowerCase() !== 'websocket') {
    return apiError(426, ERR.BAD_REQUEST, '需要 WebSocket 连接');
  }
  const rawCode = url.searchParams.get('room') ?? url.searchParams.get('code') ?? '';
  const code = normalizeCode(rawCode);
  if (!code) {
    return rejectWebSocketWithError(ERR.BAD_REQUEST, '缺少房间码');
  }
  if (!isValidCode(code)) {
    return rejectWebSocketWithError(ERR.ROOM_NOT_FOUND, '房间不存在或已关闭');
  }
  const stub = env.ROOMS.getByName(code, DO_LOCATION_HINT);
  return stub.fetch(request);
}

export default {
  async fetch(request: Request, env: RoomEnv): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    if (pathname === '/healthz') {
      if (method !== 'GET') return methodNotAllowed();
      return jsonResponse(200, {
        status: 'ok',
        runtime: 'cloudflare-workers',
        time: new Date().toISOString(),
      });
    }

    if (pathname === '/api/rooms') {
      if (method !== 'POST') return methodNotAllowed();
      return handleCreateRoom(request, env);
    }

    if (pathname.startsWith('/api/rooms/')) {
      const rest = pathname.slice('/api/rooms/'.length);
      if (rest && !rest.includes('/')) {
        if (method !== 'GET') return methodNotAllowed();
        let decoded = rest;
        try {
          decoded = decodeURIComponent(rest);
        } catch {
          return apiError(404, ERR.ROOM_NOT_FOUND, '房间不存在或已关闭');
        }
        return handlePreviewRoom(decoded, env);
      }
      return apiError(404, 'NOT_FOUND', '接口不存在');
    }

    if (pathname === '/api/history') {
      if (method !== 'GET') return methodNotAllowed();
      return handleHistory(url, env);
    }

    if (pathname === '/api/phrases') {
      if (method !== 'GET') return methodNotAllowed();
      return jsonResponse(200, { phrases: PHRASES }, 'public, max-age=3600');
    }

    if (pathname === '/api/public-config') {
      if (method !== 'GET') return methodNotAllowed();
      const settings = await getCachedSystemSettings(env);
      const turnstileEnabled = settings?.turnstileEnabled ?? true;
      return jsonResponse(
        200,
        {
          announcement: settings?.announcement ?? '',
          announcementEnabled: settings?.announcementEnabled ?? false,
          turnstileEnabled,
          maintenanceMode: settings?.maintenanceMode ?? false,
          maintenanceMessage: settings?.maintenanceMessage ?? '',
          // Hide the site key while switched off so cached frontends also stop
          // rendering the Turnstile widget immediately.
          turnstileSiteKey: turnstileEnabled ? env.TURNSTILE_SITE_KEY?.trim() || '' : '',
        },
        'public, max-age=15, stale-while-revalidate=60',
      );
    }

    if (pathname === '/admin/api' || pathname.startsWith('/admin/api/')) {
      return handleAdminApi(request, url, env);
    }

    if (pathname === '/ws') {
      if (method !== 'GET') return methodNotAllowed();
      return handleWS(request, url, env);
    }

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return apiError(404, 'NOT_FOUND', '接口不存在');
    }

    return new Response('Not Found', {
      status: 404,
      headers: securityHeaders(new Headers()),
    });
  },
} satisfies ExportedHandler<RoomEnv>;
