import type { HistoryPlayer, PublicConfigResponse } from '../protocol/protocol';
import type { RoomConfig } from '../room/config';

export type RoomTimingOverrides = Partial<
  Pick<
    RoomConfig,
    | 'turnTimeoutMs'
    | 'botTurnTimeoutMs'
    | 'responseTimeoutMs'
    | 'takeoverAfterMs'
    | 'cleanupAfterMs'
    | 'botDelayMinMs'
    | 'botDelayMaxMs'
    | 'dealDelayMs'
    | 'resultDelayMs'
    | 'phraseCooldownMs'
  >
>;

export interface SystemSettings {
  announcement: string;
  announcementEnabled: boolean;
  turnstileEnabled: boolean;
  maintenanceMode: boolean;
  maintenanceMessage: string;
  timing: RoomTimingOverrides;
}

export function defaultSystemSettings(): SystemSettings {
  return {
    announcement: '',
    announcementEnabled: false,
    turnstileEnabled: true,
    maintenanceMode: false,
    maintenanceMessage: '系统维护中，暂不可创建新房间；进行中的牌局可继续完成。',
    timing: {},
  };
}

export interface RoomSummaryInput {
  code: string;
  phase: string;
  hostName: string;
  humanCount: number;
  connectedCount: number;
  botCount: number;
  roundNo: number;
  updatedAt?: string;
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

export interface MatchSummaryInput {
  roomCode: string;
  localMatchId: number;
  status: 'in_progress' | 'finished';
  startedAt: string;
  endedAt?: string;
  endedBy?: string;
  roundCount: number;
  players: HistoryPlayer[];
  totals: number[];
  updatedAt?: string;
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

export interface AuditLogInput {
  at?: string;
  adminUser: string;
  accessEmail: string;
  ip: string;
  action: string;
  target: string;
  detail?: Record<string, unknown>;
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

export interface SqlCursorLike<T> {
  toArray(): T[];
  one(): T;
}

export interface SqlExecutorLike {
  exec<T extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    ...bindings: unknown[]
  ): SqlCursorLike<T>;
}

const MAX_LOGIN_FAILS = 5;
const LOGIN_LOCK_MS = 10 * 60 * 1000;
const MAX_AUDIT_ROWS = 2000;
const LOGIN_ATTEMPT_RETENTION_MS = 24 * 60 * 60 * 1000;

function safeInt(val: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(Math.max(min, Math.trunc(val)), max);
}

/**
 * Pure SQL-backed Admin Registry store, cleanly separated from DurableObject
 * runtime so unit tests can run directly against in-memory SQLite.
 */
export class AdminRegistryStore {
  private readonly sql: SqlExecutorLike;

  constructor(sql: SqlExecutorLike) {
    this.sql = sql;
    this.initSchema();
  }

  private initSchema(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS rooms_index (
        code TEXT PRIMARY KEY,
        phase TEXT NOT NULL,
        host_name TEXT NOT NULL DEFAULT '',
        human_count INTEGER NOT NULL DEFAULT 0,
        connected_count INTEGER NOT NULL DEFAULT 0,
        bot_count INTEGER NOT NULL DEFAULT 0,
        round_no INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        closed_at TEXT NOT NULL DEFAULT '',
        close_reason TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_rooms_phase_updated ON rooms_index(phase, updated_at DESC);

      CREATE TABLE IF NOT EXISTS matches_index (
        match_key TEXT PRIMARY KEY,
        room_code TEXT NOT NULL,
        local_match_id INTEGER NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT NOT NULL DEFAULT '',
        ended_by TEXT NOT NULL DEFAULT '',
        round_count INTEGER NOT NULL DEFAULT 0,
        players_json TEXT NOT NULL,
        totals_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_matches_updated ON matches_index(started_at DESC);

      CREATE TABLE IF NOT EXISTS system_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        config_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS admin_auth_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        password_hash_override TEXT NOT NULL DEFAULT '',
        session_epoch INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        admin_user TEXT NOT NULL,
        access_email TEXT NOT NULL,
        ip TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        detail_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_logs(id DESC);

      CREATE TABLE IF NOT EXISTS login_attempts (
        key TEXT PRIMARY KEY,
        fail_count INTEGER NOT NULL DEFAULT 0,
        locked_until INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  upsertRoomSummary(input: RoomSummaryInput): void {
    const nowIso = input.updatedAt || new Date().toISOString();
    this.sql.exec(
      `INSERT INTO rooms_index(
         code, phase, host_name, human_count, connected_count, bot_count,
         round_no, created_at, updated_at, closed_at, close_reason
       ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, '', '')
       ON CONFLICT(code) DO UPDATE SET
         phase = excluded.phase,
         host_name = excluded.host_name,
         human_count = excluded.human_count,
         connected_count = excluded.connected_count,
         bot_count = excluded.bot_count,
         round_no = excluded.round_no,
         updated_at = excluded.updated_at,
         closed_at = '',
         close_reason = ''`,
      input.code,
      input.phase,
      input.hostName,
      input.humanCount,
      input.connectedCount,
      input.botCount,
      input.roundNo,
      nowIso,
      nowIso,
    );
  }

  markRoomClosed(code: string, reason: string, closedAt = new Date().toISOString()): void {
    const rows = this.sql
      .exec<{ code: string }>('SELECT code FROM rooms_index WHERE code = ?', code)
      .toArray();
    if (rows.length === 0) {
      this.sql.exec(
        `INSERT INTO rooms_index(
           code, phase, host_name, human_count, connected_count, bot_count,
           round_no, created_at, updated_at, closed_at, close_reason
         ) VALUES(?, 'closed', '', 0, 0, 0, 0, ?, ?, ?, ?)`,
        code,
        closedAt,
        closedAt,
        closedAt,
        reason,
      );
      return;
    }
    this.sql.exec(
      `UPDATE rooms_index
       SET phase = 'closed', connected_count = 0, closed_at = ?, close_reason = ?, updated_at = ?
       WHERE code = ?`,
      closedAt,
      reason,
      closedAt,
      code,
    );
  }

  upsertMatchSummary(input: MatchSummaryInput): void {
    const nowIso = input.updatedAt || new Date().toISOString();
    const matchKey = `${input.roomCode}:${input.localMatchId}`;
    this.sql.exec(
      `INSERT INTO matches_index(
         match_key, room_code, local_match_id, status, started_at,
         ended_at, ended_by, round_count, players_json, totals_json, updated_at
       ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(match_key) DO UPDATE SET
         status = excluded.status,
         ended_at = excluded.ended_at,
         ended_by = excluded.ended_by,
         round_count = excluded.round_count,
         players_json = excluded.players_json,
         totals_json = excluded.totals_json,
         updated_at = excluded.updated_at`,
      matchKey,
      input.roomCode,
      input.localMatchId,
      input.status,
      input.startedAt,
      input.endedAt ?? '',
      input.endedBy ?? '',
      input.roundCount,
      JSON.stringify(input.players),
      JSON.stringify(input.totals),
      nowIso,
    );
  }

  getSystemSettings(): SystemSettings {
    const rows = this.sql
      .exec<{ config_json: string }>('SELECT config_json FROM system_config WHERE id = 1')
      .toArray();
    const def = defaultSystemSettings();
    if (rows.length === 0) return def;
    try {
      const parsed = JSON.parse(rows[0]!.config_json) as Partial<SystemSettings>;
      return {
        announcement: typeof parsed.announcement === 'string' ? parsed.announcement : def.announcement,
        announcementEnabled: Boolean(parsed.announcementEnabled),
        // Settings saved before the switch existed inherit the safe default (enabled).
        turnstileEnabled:
          typeof parsed.turnstileEnabled === 'boolean' ? parsed.turnstileEnabled : def.turnstileEnabled,
        maintenanceMode: Boolean(parsed.maintenanceMode),
        maintenanceMessage:
          typeof parsed.maintenanceMessage === 'string' && parsed.maintenanceMessage.trim()
            ? parsed.maintenanceMessage
            : def.maintenanceMessage,
        timing: parsed.timing && typeof parsed.timing === 'object' ? { ...parsed.timing } : {},
      };
    } catch {
      return def;
    }
  }

  updateSystemSettings(next: SystemSettings, updatedAt = new Date().toISOString()): SystemSettings {
    this.sql.exec(
      `INSERT INTO system_config(id, config_json, updated_at)
       VALUES(1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at`,
      JSON.stringify(next),
      updatedAt,
    );
    return this.getSystemSettings();
  }

  resetSystemSettings(updatedAt = new Date().toISOString()): SystemSettings {
    return this.updateSystemSettings(defaultSystemSettings(), updatedAt);
  }

  getPublicConfig(): PublicConfigResponse {
    const s = this.getSystemSettings();
    return {
      announcement: s.announcement,
      announcementEnabled: s.announcementEnabled && s.announcement.trim().length > 0,
      turnstileEnabled: s.turnstileEnabled,
      maintenanceMode: s.maintenanceMode,
      maintenanceMessage: s.maintenanceMessage,
    };
  }

  listRooms(params: { status?: string; q?: string; limit?: number; offset?: number }): {
    items: RoomIndexItem[];
    total: number;
  } {
    const limit = safeInt(params.limit, 50, 1, 200);
    const offset = safeInt(params.offset, 0, 0, 100_000);
    const status = (params.status ?? 'active').trim();
    const q = (params.q ?? '').trim().toUpperCase();

    const rows = this.sql
      .exec<{
        code: string;
        phase: string;
        host_name: string;
        human_count: number;
        connected_count: number;
        bot_count: number;
        round_no: number;
        created_at: string;
        updated_at: string;
        closed_at: string;
        close_reason: string;
      }>('SELECT * FROM rooms_index ORDER BY updated_at DESC')
      .toArray();

    const filtered = rows.filter((r) => {
      if (status === 'active' && r.phase === 'closed') return false;
      if (status === 'closed' && r.phase !== 'closed') return false;
      if (
        (status === 'lobby' || status === 'playing' || status === 'round_end' || status === 'settled') &&
        r.phase !== status
      ) {
        return false;
      }
      if (q) {
        const hay = `${r.code} ${r.host_name}`.toUpperCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return {
      total: filtered.length,
      items: filtered.slice(offset, offset + limit).map(mapRoomRow),
    };
  }

  listMatches(params: { status?: string; q?: string; limit?: number; offset?: number }): {
    items: MatchIndexItem[];
    total: number;
  } {
    const limit = safeInt(params.limit, 50, 1, 200);
    const offset = safeInt(params.offset, 0, 0, 100_000);
    const status = (params.status ?? 'all').trim();
    const q = (params.q ?? '').trim().toUpperCase();

    const rows = this.sql
      .exec<{
        match_key: string;
        room_code: string;
        local_match_id: number;
        status: string;
        started_at: string;
        ended_at: string;
        ended_by: string;
        round_count: number;
        players_json: string;
        totals_json: string;
        updated_at: string;
      }>('SELECT * FROM matches_index ORDER BY started_at DESC')
      .toArray();

    const mapped = rows.map(mapMatchRow);
    const filtered = mapped.filter((m) => {
      if (status === 'in_progress' && m.status !== 'in_progress') return false;
      if (status === 'finished' && m.status !== 'finished') return false;
      if (q) {
        const playerNames = m.players.map((p) => p.name).join(' ');
        const hay = `${m.roomCode} ${playerNames} ${m.endedBy}`.toUpperCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return {
      total: filtered.length,
      items: filtered.slice(offset, offset + limit),
    };
  }

  appendAuditLog(entry: AuditLogInput): number {
    const at = entry.at || new Date().toISOString();
    const res = this.sql
      .exec<{ id: number }>(
        `INSERT INTO audit_logs(at, admin_user, access_email, ip, action, target, detail_json)
         VALUES(?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        at,
        entry.adminUser,
        entry.accessEmail,
        entry.ip,
        entry.action,
        entry.target,
        JSON.stringify(entry.detail ?? {}),
      )
      .one();
    this.sql.exec(
      `DELETE FROM audit_logs WHERE id <= (
         SELECT id FROM audit_logs ORDER BY id DESC LIMIT 1 OFFSET ?
       )`,
      MAX_AUDIT_ROWS,
    );
    return Number(res.id);
  }

  listAuditLogs(params: { action?: string; limit?: number; offset?: number }): {
    items: AuditLogItem[];
    total: number;
  } {
    const limit = safeInt(params.limit, 50, 1, 200);
    const offset = safeInt(params.offset, 0, 0, 100_000);
    const action = (params.action ?? '').trim();

    const totalRow = action
      ? this.sql
          .exec<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = ?', action)
          .one()
      : this.sql.exec<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM audit_logs').one();

    const rows = action
      ? this.sql
          .exec<{
            id: number;
            at: string;
            admin_user: string;
            access_email: string;
            ip: string;
            action: string;
            target: string;
            detail_json: string;
          }>('SELECT * FROM audit_logs WHERE action = ? ORDER BY id DESC LIMIT ? OFFSET ?', action, limit, offset)
          .toArray()
      : this.sql
          .exec<{
            id: number;
            at: string;
            admin_user: string;
            access_email: string;
            ip: string;
            action: string;
            target: string;
            detail_json: string;
          }>('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ? OFFSET ?', limit, offset)
          .toArray();

    return {
      total: Number(totalRow.cnt) || 0,
      items: rows.map(mapAuditRow),
    };
  }

  checkLoginRateLimit(key: string, nowMs = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const rows = this.sql
      .exec<{ fail_count: number; locked_until: number }>(
        'SELECT fail_count, locked_until FROM login_attempts WHERE key = ?',
        key,
      )
      .toArray();
    if (rows.length === 0) return { allowed: true, retryAfterSec: 0 };
    const row = rows[0]!;
    if (Number(row.locked_until) > nowMs) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((Number(row.locked_until) - nowMs) / 1000)),
      };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  recordLoginResult(key: string, success: boolean, nowMs = Date.now()): void {
    this.sql.exec(
      'DELETE FROM login_attempts WHERE updated_at < ? AND locked_until <= ?',
      nowMs - LOGIN_ATTEMPT_RETENTION_MS,
      nowMs,
    );
    if (success) {
      this.sql.exec('DELETE FROM login_attempts WHERE key = ?', key);
      return;
    }
    const rows = this.sql
      .exec<{ fail_count: number; locked_until: number }>(
        'SELECT fail_count, locked_until FROM login_attempts WHERE key = ?',
        key,
      )
      .toArray();
    const prev = rows[0];
    const nextCount =
      prev && Number(prev.locked_until) <= nowMs ? Number(prev.fail_count) + 1 : 1;
    const lockedUntil = nextCount >= MAX_LOGIN_FAILS ? nowMs + LOGIN_LOCK_MS : 0;
    this.sql.exec(
      `INSERT INTO login_attempts(key, fail_count, locked_until, updated_at)
       VALUES(?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         fail_count = excluded.fail_count,
         locked_until = excluded.locked_until,
         updated_at = excluded.updated_at`,
      key,
      lockedUntil > 0 ? 0 : nextCount,
      lockedUntil,
      nowMs,
    );
  }

  getAuthState(): { passwordHashOverride: string; sessionEpoch: number } {
    const rows = this.sql
      .exec<{ password_hash_override: string; session_epoch: number }>(
        'SELECT password_hash_override, session_epoch FROM admin_auth_state WHERE id = 1',
      )
      .toArray();
    if (rows.length === 0) {
      return { passwordHashOverride: '', sessionEpoch: 1 };
    }
    return {
      passwordHashOverride: rows[0]!.password_hash_override,
      sessionEpoch: Number(rows[0]!.session_epoch) || 1,
    };
  }

  updatePasswordOverride(hash: string, updatedAt = new Date().toISOString()): number {
    const cur = this.getAuthState();
    const nextEpoch = cur.sessionEpoch + 1;
    this.sql.exec(
      `INSERT INTO admin_auth_state(id, password_hash_override, session_epoch, updated_at)
       VALUES(1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         password_hash_override = excluded.password_hash_override,
         session_epoch = excluded.session_epoch,
         updated_at = excluded.updated_at`,
      hash,
      nextEpoch,
      updatedAt,
    );
    return nextEpoch;
  }

  bumpSessionEpoch(updatedAt = new Date().toISOString()): number {
    const cur = this.getAuthState();
    const nextEpoch = cur.sessionEpoch + 1;
    this.sql.exec(
      `INSERT INTO admin_auth_state(id, password_hash_override, session_epoch, updated_at)
       VALUES(1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         session_epoch = excluded.session_epoch,
         updated_at = excluded.updated_at`,
      cur.passwordHashOverride,
      nextEpoch,
      updatedAt,
    );
    return nextEpoch;
  }

  getDashboardStats(nowMs = Date.now()): DashboardStats {
    const rooms = this.sql
      .exec<{
        code: string;
        phase: string;
        host_name: string;
        human_count: number;
        connected_count: number;
        bot_count: number;
        round_no: number;
        created_at: string;
        updated_at: string;
        closed_at: string;
        close_reason: string;
      }>('SELECT * FROM rooms_index ORDER BY updated_at DESC')
      .toArray();

    const matches = this.sql
      .exec<{
        status: string;
        started_at: string;
        round_count: number;
      }>('SELECT status, started_at, round_count FROM matches_index')
      .toArray();

    const audits = this.listAuditLogs({ limit: 8, offset: 0 }).items;

    const todayStr = new Date(nowMs).toISOString().slice(0, 10);
    const days: string[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(nowMs - i * 86_400_000).toISOString().slice(0, 10);
      days.push(d);
    }
    const dayMap = new Map<string, DailySeriesPoint>();
    for (const d of days) {
      dayMap.set(d, { date: d, rooms: 0, matches: 0 });
    }

    let lobbyRooms = 0;
    let playingRooms = 0;
    let settledRooms = 0;
    let closedRooms = 0;
    let todayRooms = 0;
    let onlineHumans = 0;
    let activeBots = 0;

    for (const r of rooms) {
      if (r.created_at.slice(0, 10) === todayStr) todayRooms++;
      const pt = dayMap.get(r.created_at.slice(0, 10));
      if (pt) pt.rooms++;

      if (r.phase === 'closed') {
        closedRooms++;
        continue;
      }
      onlineHumans += Number(r.connected_count);
      activeBots += Number(r.bot_count);
      if (r.phase === 'lobby') lobbyRooms++;
      else if (r.phase === 'playing' || r.phase === 'round_end') playingRooms++;
      else if (r.phase === 'settled') settledRooms++;
    }

    let finishedMatches = 0;
    let totalRounds = 0;
    for (const m of matches) {
      if (m.status === 'finished') finishedMatches++;
      totalRounds += Number(m.round_count);
      const pt = dayMap.get(m.started_at.slice(0, 10));
      if (pt) pt.matches++;
    }

    const recentRooms = rooms
      .filter((r) => r.phase !== 'closed')
      .slice(0, 8)
      .map(mapRoomRow);

    return {
      activeRooms: lobbyRooms + playingRooms + settledRooms,
      lobbyRooms,
      playingRooms,
      settledRooms,
      closedRooms,
      totalRooms: rooms.length,
      todayRooms,
      onlineHumans,
      activeBots,
      totalMatches: matches.length,
      finishedMatches,
      totalRounds,
      series7d: days.map((d) => dayMap.get(d)!),
      recentRooms,
      recentAudits: audits,
      settings: this.getSystemSettings(),
    };
  }
}

function mapRoomRow(r: {
  code: string;
  phase: string;
  host_name: string;
  human_count: number;
  connected_count: number;
  bot_count: number;
  round_no: number;
  created_at: string;
  updated_at: string;
  closed_at: string;
  close_reason: string;
}): RoomIndexItem {
  return {
    code: r.code,
    phase: r.phase,
    hostName: r.host_name,
    humanCount: Number(r.human_count),
    connectedCount: Number(r.connected_count),
    botCount: Number(r.bot_count),
    roundNo: Number(r.round_no),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    closedAt: r.closed_at,
    closeReason: r.close_reason,
  };
}

function mapMatchRow(m: {
  match_key: string;
  room_code: string;
  local_match_id: number;
  status: string;
  started_at: string;
  ended_at: string;
  ended_by: string;
  round_count: number;
  players_json: string;
  totals_json: string;
  updated_at: string;
}): MatchIndexItem {
  let players: HistoryPlayer[] = [];
  let totals: number[] = [0, 0, 0, 0];
  try {
    players = JSON.parse(m.players_json) as HistoryPlayer[];
  } catch {
    players = [];
  }
  try {
    totals = JSON.parse(m.totals_json) as number[];
  } catch {
    totals = [0, 0, 0, 0];
  }
  return {
    matchKey: m.match_key,
    roomCode: m.room_code,
    localMatchId: Number(m.local_match_id),
    status: m.status === 'finished' ? 'finished' : 'in_progress',
    startedAt: m.started_at,
    endedAt: m.ended_at,
    endedBy: m.ended_by,
    roundCount: Number(m.round_count),
    players,
    totals,
    updatedAt: m.updated_at,
  };
}

function mapAuditRow(a: {
  id: number;
  at: string;
  admin_user: string;
  access_email: string;
  ip: string;
  action: string;
  target: string;
  detail_json: string;
}): AuditLogItem {
  let detail: Record<string, unknown> = {};
  try {
    detail = JSON.parse(a.detail_json) as Record<string, unknown>;
  } catch {
    detail = {};
  }
  return {
    id: Number(a.id),
    at: a.at,
    adminUser: a.admin_user,
    accessEmail: a.access_email,
    ip: a.ip,
    action: a.action,
    target: a.target,
    detail,
  };
}
