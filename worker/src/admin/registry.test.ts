// @ts-expect-error node:sqlite is built-in in Node 22+
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { AdminRegistryStore, type SqlExecutorLike } from './registry_store';

function makeMemorySqlExecutor(): SqlExecutorLike {
  const db = new DatabaseSync(':memory:') as {
    exec(sql: string): void;
    prepare(sql: string): { all(...args: Array<string | number | null>): unknown[] };
  };
  return {
    exec<T extends Record<string, unknown> = Record<string, unknown>>(
      query: string,
      ...bindings: unknown[]
    ) {
      if (bindings.length === 0 && query.includes(';')) {
        db.exec(query);
        return {
          toArray: () => [] as T[],
          one: () => ({}) as T,
        };
      }
      const stmt = db.prepare(query);
      const rows = stmt.all(...(bindings as Array<string | number | null>)) as T[];
      return {
        toArray: () => rows,
        one: () => rows[0] as T,
      };
    },
  };
}

describe('AdminRegistryStore (SQLite)', () => {
  it('indexes rooms & matches, computes dashboard KPIs, and manages settings & maintenance', () => {
    const store = new AdminRegistryStore(makeMemorySqlExecutor());
    const nowIso = '2026-12-16T04:00:00.000Z';
    const nowMs = Date.parse(nowIso);

    store.upsertRoomSummary({
      code: 'ABC234',
      phase: 'playing',
      hostName: '郑州小王',
      humanCount: 2,
      connectedCount: 2,
      botCount: 2,
      roundNo: 3,
      updatedAt: nowIso,
    });
    store.upsertRoomSummary({
      code: 'XYZ567',
      phase: 'lobby',
      hostName: '李四',
      humanCount: 1,
      connectedCount: 1,
      botCount: 0,
      roundNo: 0,
      updatedAt: nowIso,
    });
    store.markRoomClosed('OLD999', '房间长时间无人连接，已关闭', nowIso);

    store.upsertMatchSummary({
      roomCode: 'ABC234',
      localMatchId: 1,
      status: 'finished',
      startedAt: nowIso,
      endedAt: nowIso,
      endedBy: '郑州小王',
      roundCount: 3,
      players: [
        { seat: 0, name: '郑州小王', isBot: false, finalScore: 12, isMe: false },
        { seat: 1, name: '机器人2', isBot: true, botLevel: 'normal', finalScore: -12, isMe: false },
      ],
      totals: [12, -12, 0, 0],
      updatedAt: nowIso,
    });

    const stats = store.getDashboardStats(nowMs);
    expect(stats.activeRooms).toBe(2);
    expect(stats.playingRooms).toBe(1);
    expect(stats.lobbyRooms).toBe(1);
    expect(stats.closedRooms).toBe(1);
    expect(stats.onlineHumans).toBe(3);
    expect(stats.activeBots).toBe(2);
    expect(stats.totalMatches).toBe(1);
    expect(stats.finishedMatches).toBe(1);
    expect(stats.totalRounds).toBe(3);

    expect(store.listRooms({ status: 'active' }).total).toBe(2);
    expect(store.listRooms({ status: 'closed' }).total).toBe(1);
    expect(store.listMatches({ q: '郑州' }).total).toBe(1);

    // Settings, announcement & maintenance mode
    expect(store.getSystemSettings().turnstileEnabled).toBe(true);
    const saved = store.updateSystemSettings({
      announcement: '今晚 23:00 例行更新',
      announcementEnabled: true,
      turnstileEnabled: false,
      maintenanceMode: true,
      maintenanceMessage: '维护期间停止开房',
      timing: { turnTimeoutMs: 45_000, botTurnTimeoutMs: 8_000 },
    });
    expect(saved.announcementEnabled).toBe(true);
    expect(saved.turnstileEnabled).toBe(false);
    expect(saved.timing.turnTimeoutMs).toBe(45_000);
    expect(store.getPublicConfig()).toEqual({
      announcement: '今晚 23:00 例行更新',
      announcementEnabled: true,
      turnstileEnabled: false,
      maintenanceMode: true,
      maintenanceMessage: '维护期间停止开房',
    });

    const reset = store.resetSystemSettings();
    expect(reset.maintenanceMode).toBe(false);
    expect(reset.turnstileEnabled).toBe(true);
    expect(reset.timing).toEqual({});
  });

  it('enforces login brute-force lockout, password overrides, session epochs, and audit logs', () => {
    const store = new AdminRegistryStore(makeMemorySqlExecutor());
    const key = '1.2.3.4|admin';
    let t = 1_700_000_000_000;

    for (let i = 0; i < 4; i++) {
      expect(store.checkLoginRateLimit(key, t).allowed).toBe(true);
      store.recordLoginResult(key, false, t);
    }
    // 5th failure triggers 10-minute lockout
    store.recordLoginResult(key, false, t);
    const blocked = store.checkLoginRateLimit(key, t + 1000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(500);

    // After 10m lockout expires, allowed again; success clears record
    t += 10 * 60 * 1000 + 1;
    expect(store.checkLoginRateLimit(key, t).allowed).toBe(true);
    store.recordLoginResult(key, true, t);

    // Auth state epoch bumps on password update or logout-all
    expect(store.getAuthState().sessionEpoch).toBe(1);
    const epoch2 = store.updatePasswordOverride('pbkdf2_sha256$100000$salt$hash');
    expect(epoch2).toBe(2);
    expect(store.getAuthState().passwordHashOverride).toBe('pbkdf2_sha256$100000$salt$hash');
    expect(store.bumpSessionEpoch()).toBe(3);

    // Audit logs (SQL pagination, filtering & NaN safety)
    store.appendAuditLog({
      adminUser: 'admin',
      accessEmail: 'joe@example.com',
      ip: '1.2.3.4',
      action: 'room_force_close',
      target: 'ABC234',
      detail: { reason: 'test1' },
    });
    store.appendAuditLog({
      adminUser: 'admin',
      accessEmail: 'joe@example.com',
      ip: '1.2.3.4',
      action: 'room_notice',
      target: 'ABC234',
      detail: { text: 'hi' },
    });
    store.appendAuditLog({
      adminUser: 'admin',
      accessEmail: 'joe@example.com',
      ip: '1.2.3.4',
      action: 'room_force_close',
      target: 'XYZ999',
      detail: { reason: 'test2' },
    });
    const logs = store.listAuditLogs({ action: 'room_force_close', limit: 1, offset: 1 });
    expect(logs.total).toBe(2);
    expect(logs.items.length).toBe(1);
    expect(logs.items[0]!.target).toBe('ABC234');

    const nanSafe = store.listAuditLogs({ limit: Number.NaN, offset: Number.NaN });
    expect(nanSafe.total).toBe(3);
    expect(nanSafe.items.length).toBe(3);
  });
});
