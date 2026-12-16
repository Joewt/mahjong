import type { HistoryPlayer, MatchHistory, SeatView, MeldView } from './protocol';

export interface AdminAccessInfo {
  mode: 'cloudflare-access' | 'dev-bypass';
  email: string;
}

export interface AdminAuthMe {
  access: AdminAccessInfo;
  configured: boolean;
  authenticated: boolean;
  username: string | null;
  expiresAt: number | null;
}

export interface RoomTimingOverrides {
  turnTimeoutMs?: number;
  botTurnTimeoutMs?: number;
  responseTimeoutMs?: number;
  takeoverAfterMs?: number;
  cleanupAfterMs?: number;
  botDelayMinMs?: number;
  botDelayMaxMs?: number;
  dealDelayMs?: number;
  resultDelayMs?: number;
  phraseCooldownMs?: number;
}

export interface SystemSettings {
  announcement: string;
  announcementEnabled: boolean;
  turnstileEnabled: boolean;
  maintenanceMode: boolean;
  maintenanceMessage: string;
  timing: RoomTimingOverrides;
}

export interface RoomConfigDefaults {
  turnTimeoutMs: number;
  botTurnTimeoutMs: number;
  responseTimeoutMs: number;
  takeoverAfterMs: number;
  cleanupAfterMs: number;
  botDelayMinMs: number;
  botDelayMaxMs: number;
  resultDelayMs: number;
  dealDelayMs: number;
  phraseCooldownMs: number;
}

export interface RoomIndexItem {
  code: string;
  phase: string;
  hostName: string;
  humanCount: number;
  connectedCount: number;
  botCount: number;
  roundNo: number;
  createdAt: string;
  updatedAt: string;
  closedAt: string;
  closeReason: string;
}

export interface MatchIndexItem {
  matchKey: string;
  roomCode: string;
  localMatchId: number;
  status: 'in_progress' | 'finished';
  startedAt: string;
  endedAt: string;
  endedBy: string;
  roundCount: number;
  players: HistoryPlayer[];
  totals: number[];
  updatedAt: string;
}

export interface AuditLogItem {
  id: number;
  at: string;
  adminUser: string;
  accessEmail: string;
  ip: string;
  action: string;
  target: string;
  detail: Record<string, unknown>;
}

export interface DailySeriesPoint {
  date: string;
  rooms: number;
  matches: number;
}

export interface DashboardStats {
  activeRooms: number;
  lobbyRooms: number;
  playingRooms: number;
  settledRooms: number;
  closedRooms: number;
  totalRooms: number;
  todayRooms: number;
  onlineHumans: number;
  activeBots: number;
  totalMatches: number;
  finishedMatches: number;
  totalRounds: number;
  series7d: DailySeriesPoint[];
  recentRooms: RoomIndexItem[];
  recentAudits: AuditLogItem[];
  settings: SystemSettings;
}

export interface AdminOverviewResponse {
  stats: DashboardStats;
  defaults: RoomConfigDefaults;
}

export interface AdminRoomPlayerInspect {
  seat: number;
  handCount: number;
  melds: MeldView[];
  discards: number[];
}

export interface AdminRoomInspect {
  exists: boolean;
  code: string;
  phase?: string;
  version?: number;
  hostSeat?: number;
  createdAt?: number;
  matchId?: number;
  roundNo?: number;
  dealerSeat?: number;
  turnSeat?: number;
  turnPhase?: string;
  wallLeft?: number;
  deadlineAt?: number;
  timeoutMs?: number;
  totals?: number[];
  seats?: SeatView[];
  players?: AdminRoomPlayerInspect[];
  lastDiscard?: { seat: number; tile: number } | null;
  serverNow?: number;
  nextTaskDueAt?: number | null;
  matches: MatchHistory[];
}

export class AdminApiError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'AdminApiError';
    this.code = code;
    this.status = status;
  }
}

async function adminRequest<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      credentials: 'same-origin',
      ...init,
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new AdminApiError('NETWORK_ERROR', '网络连接失败，请稍后重试', 0);
  }

  let body: Record<string, unknown> | null = null;
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = null;
  }

  if (!res.ok) {
    const code = typeof body?.code === 'string' ? body.code : 'REQUEST_FAILED';
    const message =
      typeof body?.message === 'string'
        ? body.message
        : res.status === 403
          ? '未通过 Cloudflare Zero Trust 验证'
          : `请求失败（${res.status}）`;
    throw new AdminApiError(code, message, res.status);
  }
  return body as T;
}

export function fetchAdminMe(): Promise<AdminAuthMe> {
  return adminRequest<AdminAuthMe>('/admin/api/auth/me');
}

export function adminLogin(username: string, password: string): Promise<{ ok: boolean; username: string; expiresAt: number }> {
  return adminRequest('/admin/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
}

export function adminLogout(): Promise<{ ok: boolean }> {
  return adminRequest('/admin/api/auth/logout', { method: 'POST' });
}

export function adminLogoutAll(): Promise<{ ok: boolean }> {
  return adminRequest('/admin/api/auth/logout-all', { method: 'POST' });
}

export function adminChangePassword(
  currentPassword: string,
  newPassword: string,
): Promise<{ ok: boolean; expiresAt: number }> {
  return adminRequest('/admin/api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  });
}

export function fetchAdminOverview(): Promise<AdminOverviewResponse> {
  return adminRequest<AdminOverviewResponse>('/admin/api/overview');
}

export function fetchAdminRooms(params: {
  status?: string;
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<{ items: RoomIndexItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.status) qs.set('status', params.status);
  if (params.q) qs.set('q', params.q);
  if (params.limit !== undefined) qs.set('limit', String(params.limit));
  if (params.offset !== undefined) qs.set('offset', String(params.offset));
  return adminRequest(`/admin/api/rooms?${qs.toString()}`);
}

export function fetchAdminRoomDetail(code: string): Promise<AdminRoomInspect> {
  return adminRequest(`/admin/api/rooms/${encodeURIComponent(code)}`);
}

export function adminCloseRoom(code: string, reason: string): Promise<{ ok: boolean }> {
  return adminRequest(`/admin/api/rooms/${encodeURIComponent(code)}/close`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export function adminEndRoomMatch(code: string): Promise<{ ok: boolean }> {
  return adminRequest(`/admin/api/rooms/${encodeURIComponent(code)}/end-match`, {
    method: 'POST',
  });
}

export function adminKickRoomSeat(code: string, seat: number, reason: string): Promise<{ ok: boolean }> {
  return adminRequest(`/admin/api/rooms/${encodeURIComponent(code)}/kick`, {
    method: 'POST',
    body: JSON.stringify({ seat, reason }),
  });
}

export function adminSendRoomNotice(code: string, text: string): Promise<{ ok: boolean; recipients: number }> {
  return adminRequest(`/admin/api/rooms/${encodeURIComponent(code)}/announce`, {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
}

export function fetchAdminMatches(params: {
  status?: string;
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<{ items: MatchIndexItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.status) qs.set('status', params.status);
  if (params.q) qs.set('q', params.q);
  if (params.limit !== undefined) qs.set('limit', String(params.limit));
  if (params.offset !== undefined) qs.set('offset', String(params.offset));
  return adminRequest(`/admin/api/matches?${qs.toString()}`);
}

export function fetchAdminRoomMatches(code: string): Promise<{ room: string; matches: MatchHistory[] }> {
  return adminRequest(`/admin/api/matches/${encodeURIComponent(code)}`);
}

export function fetchAdminSettings(): Promise<{ settings: SystemSettings; defaults: RoomConfigDefaults }> {
  return adminRequest('/admin/api/settings');
}

export function saveAdminSettings(
  next: Partial<SystemSettings>,
): Promise<{ settings: SystemSettings; defaults: RoomConfigDefaults }> {
  return adminRequest('/admin/api/settings', {
    method: 'PUT',
    body: JSON.stringify(next),
  });
}

export function resetAdminSettings(): Promise<{ settings: SystemSettings; defaults: RoomConfigDefaults }> {
  return adminRequest('/admin/api/settings/reset', {
    method: 'POST',
  });
}

export function fetchAdminAuditLogs(params: {
  action?: string;
  limit?: number;
  offset?: number;
}): Promise<{ items: AuditLogItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.action) qs.set('action', params.action);
  if (params.limit !== undefined) qs.set('limit', String(params.limit));
  if (params.offset !== undefined) qs.set('offset', String(params.offset));
  return adminRequest(`/admin/api/audit-logs?${qs.toString()}`);
}
