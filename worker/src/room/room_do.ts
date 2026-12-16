import { DurableObject } from 'cloudflare:workers';
import type {
  AdminRegistryDurableObject,
  RoomTimingOverrides,
} from '../admin/registry_do';
import type {
  ClientMessage,
  ErrorMessage,
  MatchHistory,
  RoomPreview,
  ServerMessage,
} from '../protocol/protocol';
import { ERR } from '../protocol/protocol';
import {
  DO_LOCATION_HINT,
  type RoomConfig,
  configFromEnv,
  generateToken,
  isValidToken,
  normalizeCode,
  sha256Hex,
} from './config';
import {
  type AdminRoomInspect,
  ProtoError,
  RoomEngine,
  type RoomTransport,
  type SerializedRoomState,
} from './engine';
import { DurableSqlRoomStore } from './store';

const WS_JOIN_DEADLINE_MS = 10_000;
const WS_MAX_MESSAGE_BYTES = 4_096;

interface SocketAttachment {
  connId: string;
  joined: boolean;
  seat: number;
  connectedAt: number;
}

export interface RoomEnv {
  ROOMS: DurableObjectNamespace<RoomDurableObject>;
  ADMIN_REGISTRY?: DurableObjectNamespace<AdminRegistryDurableObject>;
  ALLOWED_ORIGINS?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  ADMIN_USERNAME?: string;
  ADMIN_PASSWORD_HASH?: string;
  ADMIN_SESSION_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_HOSTNAMES?: string;
  TURN_TIMEOUT?: string;
  BOT_TURN_TIMEOUT?: string;
  RESPONSE_TIMEOUT?: string;
  TAKEOVER_TIMEOUT?: string;
  CLEANUP_TIMEOUT?: string;
  BOT_DELAY_MIN?: string;
  BOT_DELAY_MAX?: string;
  RESULT_DELAY?: string;
  DEAL_DELAY?: string;
  PHRASE_COOLDOWN?: string;
  MAHJONG_SEED?: string;
}

export type AdminRoomInspectResult =
  | (AdminRoomInspect & { matches: MatchHistory[] })
  | { exists: false; code: string; matches: MatchHistory[] };

export type CreateRoomRpcResult =
  | { ok: true; code: string; token: string; seat: number }
  | { ok: false; collision: true }
  | { ok: false; collision?: false; code: string; message: string };

/**
 * One Durable Object instance per 6-character room code.
 * Uses SQLite storage for both persistent match history and live room recovery
 * across WebSocket Hibernation, plus a single unified Alarm scheduler.
 */
export class RoomDurableObject extends DurableObject<RoomEnv> {
  private readonly store: DurableSqlRoomStore;
  private engine: RoomEngine | null = null;
  private loaded = false;
  private lastSyncedRoomSig = '';
  private lastSyncedMatchSig = '';

  constructor(ctx: DurableObjectState, env: RoomEnv) {
    super(ctx, env);
    this.store = new DurableSqlRoomStore(ctx.storage.sql);
  }

  private getTransport(): RoomTransport {
    const socketsById = new Map<string, WebSocket>();
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.readAttachment(ws);
      if (att?.connId) socketsById.set(att.connId, ws);
    }
    return {
      send(connId: string, msg: ServerMessage): boolean {
        const ws = socketsById.get(connId);
        if (!ws) return false;
        try {
          ws.send(JSON.stringify(msg));
          return true;
        } catch {
          return false;
        }
      },
      close(connId: string): void {
        const ws = socketsById.get(connId);
        if (!ws) return;
        try {
          ws.close(1000, '');
        } catch {
          // ignore
        }
      },
    };
  }

  private readAttachment(ws: WebSocket): SocketAttachment | null {
    try {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      return att && typeof att.connId === 'string' ? att : null;
    } catch {
      return null;
    }
  }

  private ensureLoaded(): RoomEngine | null {
    if (!this.loaded) {
      this.loaded = true;
      const raw = this.store.loadRoomStateJson();
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as SerializedRoomState;
          this.engine = RoomEngine.deserialize(parsed, {
            cfg: configFromEnv(this.env as unknown as Record<string, unknown>),
            store: this.store,
            transport: this.getTransport(),
          });
        } catch {
          this.store.deleteRoomStateJson();
          this.engine = null;
        }
      }
    }
    if (this.engine) {
      // Refresh live transport references after hibernation/wake-up.
      const liveIds = new Set<string>();
      for (const ws of this.ctx.getWebSockets()) {
        const att = this.readAttachment(ws);
        if (att?.connId && att.joined) liveIds.add(att.connId);
      }
      // Rebuild engine wrapper transport cleanly via fresh closure binding.
      this.rebindTransport();
      const changed = this.engine.reconcileConnections(liveIds);
      if (changed) {
        this.persistState();
        this.syncRegistry(this.engine);
      }
    }
    return this.engine;
  }

  private rebindTransport(): void {
    if (!this.engine) return;
    this.engine.setTransport(this.getTransport());
  }

  private persistState(): void {
    if (!this.engine || this.engine.destroyed) {
      this.engine = null;
      this.store.deleteRoomStateJson();
      return;
    }
    this.store.saveRoomStateJson(JSON.stringify(this.engine.serialize()));
  }

  private syncRegistry(engineSnapshot: RoomEngine | null, closedCode?: string, closedReason?: string): void {
    const regNs = this.env.ADMIN_REGISTRY;
    if (!regNs) return;
    const reg = regNs.getByName('global', DO_LOCATION_HINT);

    const work = async (): Promise<void> => {
      try {
        if (!engineSnapshot || engineSnapshot.destroyed) {
          const code = engineSnapshot?.code || closedCode;
          if (code) {
            this.lastSyncedRoomSig = '';
            this.lastSyncedMatchSig = '';
            await reg.markRoomClosed(code, closedReason || '房间已关闭', new Date().toISOString());
            const latest = this.store.latestMatchSummary(code);
            if (latest) {
              await reg.upsertMatchSummary({
                roomCode: code,
                localMatchId: latest.id,
                status: latest.status,
                startedAt: latest.startedAt,
                endedAt: latest.endedAt,
                endedBy: latest.endedBy,
                roundCount: latest.roundCount,
                players: latest.players,
                totals: latest.finalScores,
              });
            }
          }
          return;
        }
        const summary = engineSnapshot.adminSummary();
        const roomSig = JSON.stringify(summary);
        if (roomSig !== this.lastSyncedRoomSig) {
          await reg.upsertRoomSummary(summary);
          this.lastSyncedRoomSig = roomSig;
        }

        const latest = this.store.latestMatchSummary(summary.code);
        if (latest) {
          const matchPayload = {
            roomCode: summary.code,
            localMatchId: latest.id,
            status: latest.status,
            startedAt: latest.startedAt,
            endedAt: latest.endedAt,
            endedBy: latest.endedBy,
            roundCount: latest.roundCount,
            players: latest.players,
            totals: latest.finalScores,
          };
          const matchSig = JSON.stringify(matchPayload);
          if (matchSig !== this.lastSyncedMatchSig) {
            await reg.upsertMatchSummary(matchPayload);
            this.lastSyncedMatchSig = matchSig;
          }
        }
      } catch {
        // Non-blocking registry sync: never disturb gameplay.
      }
    };
    this.ctx.waitUntil(work());
  }

  private async syncAlarm(): Promise<void> {
    let earliest: number | null = this.engine && !this.engine.destroyed ? this.engine.nextTaskDueAt() : null;

    // Also ensure unjoined WebSockets time out after WS_JOIN_DEADLINE_MS.
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.readAttachment(ws);
      if (att && !att.joined) {
        const due = att.connectedAt + WS_JOIN_DEADLINE_MS;
        if (earliest === null || due < earliest) earliest = due;
      }
    }

    if (earliest === null) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.ctx.storage.setAlarm(Math.max(Date.now(), earliest));
  }

  private sendStandaloneError(ws: WebSocket, code: string, message: string): void {
    const msg: ErrorMessage = {
      type: 'error',
      code,
      message,
      version: 0,
    };
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // ignore
    }
    try {
      ws.close(1000, '');
    } catch {
      // ignore
    }
  }

  // ---- RPC Methods (called by the Worker HTTP router) ----

  async createRoom(params: {
    code: string;
    name?: string;
    token?: string;
    timingOverrides?: RoomTimingOverrides;
  }): Promise<CreateRoomRpcResult> {
    const existing = this.ensureLoaded();
    if (existing && !existing.destroyed) {
      return { ok: false, collision: true };
    }

    const code = normalizeCode(params.code);
    const rawToken = params.token?.trim();
    const token = isValidToken(rawToken) ? rawToken : generateToken();
    const tokenHash = await sha256Hex(token);

    const envCfg = configFromEnv(this.env as unknown as Record<string, unknown>);
    const mergedCfg: Partial<RoomConfig> = params.timingOverrides
      ? { ...envCfg, ...params.timingOverrides }
      : envCfg;

    const engine = new RoomEngine(code, {
      cfg: mergedCfg,
      store: this.store,
      transport: this.getTransport(),
    });

    try {
      const created = engine.createHost(params.name, token, tokenHash);
      this.engine = engine;
      this.loaded = true;
      this.persistState();
      await this.syncAlarm();
      this.syncRegistry(engine);
      return { ok: true, code, token: created.token, seat: created.seat };
    } catch (err) {
      if (err instanceof ProtoError) {
        return { ok: false, code: err.code, message: err.message };
      }
      return { ok: false, code: ERR.INTERNAL_ERROR, message: '创建房间失败' };
    }
  }

  async preview(): Promise<RoomPreview> {
    const engine = this.ensureLoaded();
    if (!engine || engine.destroyed) {
      return { exists: false, phase: '', locked: false, humanCount: 0 };
    }
    engine.runDueTasks();
    this.persistState();
    await this.syncAlarm();
    if (!this.engine || this.engine.destroyed) {
      this.syncRegistry(null, engine.code, '房间长时间无人连接，已关闭');
      return { exists: false, phase: '', locked: false, humanCount: 0 };
    }
    return this.engine.preview();
  }

  async history(roomCode: string, tokenHash: string): Promise<MatchHistory[]> {
    return this.store.historyByRoom(normalizeCode(roomCode), tokenHash);
  }

  // ---- Admin RPC Methods ----

  async adminInspect(roomCode: string): Promise<AdminRoomInspectResult> {
    const code = normalizeCode(roomCode);
    const engine = this.ensureLoaded();
    const matches = this.store.historyByRoom(code, '');
    if (!engine || engine.destroyed) {
      return { exists: false, code, matches };
    }
    return {
      ...engine.adminInspect(),
      matches,
    };
  }

  async adminForceClose(roomCode: string, reason: string): Promise<{ ok: boolean; error?: string }> {
    const code = normalizeCode(roomCode);
    const engine = this.ensureLoaded();
    if (!engine || engine.destroyed) {
      return { ok: false, error: '房间不存在或已关闭' };
    }
    this.rebindTransport();
    const msg = reason.trim() || '房间已被管理员关闭';
    engine.terminate(msg);
    this.persistState();
    await this.syncAlarm();
    this.syncRegistry(null, code, msg);
    return { ok: true };
  }

  async adminForceEndMatch(operatorName: string): Promise<{ ok: boolean; error?: string }> {
    const engine = this.ensureLoaded();
    if (!engine || engine.destroyed) {
      return { ok: false, error: '房间不存在或已关闭' };
    }
    this.rebindTransport();
    const res = engine.adminForceEndMatch(operatorName);
    if (!res.ok) return res;
    this.persistState();
    await this.syncAlarm();
    this.syncRegistry(engine);
    return { ok: true };
  }

  async adminKickSeat(seat: number, reason: string): Promise<{ ok: boolean; error?: string }> {
    const engine = this.ensureLoaded();
    if (!engine || engine.destroyed) {
      return { ok: false, error: '房间不存在或已关闭' };
    }
    this.rebindTransport();
    const kicked = engine.adminKickSeat(seat, reason);
    if (!kicked) {
      return { ok: false, error: '该座位当前没有在线真人玩家' };
    }
    this.persistState();
    await this.syncAlarm();
    this.syncRegistry(engine);
    return { ok: true };
  }

  async adminBroadcastNotice(text: string): Promise<{ ok: boolean; recipients: number; error?: string }> {
    const engine = this.ensureLoaded();
    if (!engine || engine.destroyed) {
      return { ok: false, recipients: 0, error: '房间不存在或已关闭' };
    }
    this.rebindTransport();
    const recipients = engine.adminBroadcastNotice(text);
    return { ok: true, recipients };
  }

  // ---- WebSocket Upgrade & Hibernation Handlers ----

  override async fetch(request: Request): Promise<Response> {
    const upgrade = request.headers.get('Upgrade');
    if (!upgrade || upgrade.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    const connId = crypto.randomUUID();
    this.ctx.acceptWebSocket(server);
    const attachment: SocketAttachment = {
      connId,
      joined: false,
      seat: -1,
      connectedAt: Date.now(),
    };
    server.serializeAttachment(attachment);
    await this.syncAlarm();

    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = this.readAttachment(ws);
    if (!att) {
      try {
        ws.close(1008, 'invalid session');
      } catch {
        // ignore
      }
      return;
    }

    const text =
      typeof message === 'string' ? message : new TextDecoder().decode(message);
    if (text.length > WS_MAX_MESSAGE_BYTES) {
      if (!att.joined) {
        this.sendStandaloneError(ws, ERR.BAD_REQUEST, '消息过长');
      } else {
        try {
          ws.send(
            JSON.stringify({
              type: 'error',
              code: ERR.BAD_REQUEST,
              message: '消息过长',
              version: this.engine?.version ?? 0,
            } satisfies ErrorMessage),
          );
        } catch {
          // ignore
        }
      }
      return;
    }

    let msg: ClientMessage;
    try {
      msg = JSON.parse(text) as ClientMessage;
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
        throw new Error('invalid');
      }
    } catch {
      if (!att.joined) {
        this.sendStandaloneError(ws, ERR.BAD_REQUEST, '第一条消息必须是 join');
      } else {
        try {
          ws.send(
            JSON.stringify({
              type: 'error',
              code: ERR.BAD_REQUEST,
              message: '消息格式不正确',
              version: this.engine?.version ?? 0,
            } satisfies ErrorMessage),
          );
        } catch {
          // ignore
        }
      }
      return;
    }

    if (!att.joined) {
      if (msg.type !== 'join') {
        this.sendStandaloneError(ws, ERR.BAD_REQUEST, '第一条消息必须是 join');
        return;
      }
      const code = normalizeCode(msg.code ?? '');
      if (!code) {
        this.sendStandaloneError(ws, ERR.BAD_REQUEST, '缺少房间码');
        return;
      }

      // Pre-compute async hashes before entering synchronous room state mutation.
      const trimmedTok = (msg.token ?? '').trim();
      const incomingToken = isValidToken(trimmedTok)
        ? { token: trimmedTok, tokenHash: await sha256Hex(trimmedTok) }
        : null;
      const fallbackRaw = generateToken();
      const fallbackToken = { token: fallbackRaw, tokenHash: await sha256Hex(fallbackRaw) };

      const engine = this.ensureLoaded();
      if (!engine || engine.destroyed || engine.code !== code) {
        this.sendStandaloneError(ws, ERR.ROOM_NOT_FOUND, '房间不存在或已关闭');
        return;
      }

      engine.runDueTasks();
      if (engine.destroyed) {
        this.persistState();
        await this.syncAlarm();
        this.syncRegistry(null, engine.code, '房间长时间无人连接，已关闭');
        this.sendStandaloneError(ws, ERR.ROOM_NOT_FOUND, '房间不存在或已关闭');
        return;
      }

      this.rebindTransport();
      try {
        const joined = engine.join(att.connId, msg, incomingToken, fallbackToken);
        ws.serializeAttachment({
          connId: att.connId,
          joined: true,
          seat: joined.seat,
          connectedAt: att.connectedAt,
        } satisfies SocketAttachment);
        this.persistState();
        await this.syncAlarm();
        this.syncRegistry(engine);
      } catch (err) {
        if (err instanceof ProtoError) {
          this.sendStandaloneError(ws, err.code, err.message);
        } else {
          this.sendStandaloneError(ws, ERR.INTERNAL_ERROR, '加入房间失败');
        }
      }
      return;
    }

    const engine = this.ensureLoaded();
    if (!engine || engine.destroyed) {
      this.sendStandaloneError(ws, ERR.ROOM_NOT_FOUND, '房间不存在或已关闭');
      return;
    }

    this.rebindTransport();
    engine.runDueTasks();
    if (engine.destroyed) {
      this.persistState();
      await this.syncAlarm();
      this.syncRegistry(null, engine.code, '房间长时间无人连接，已关闭');
      return;
    }

    engine.handleMessage(att.connId, msg);
    if (msg.type === 'leave') {
      try {
        ws.close(1000, '');
      } catch {
        // ignore
      }
    }
    this.persistState();
    await this.syncAlarm();
    this.syncRegistry(engine);
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleSocketEnded(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleSocketEnded(ws);
  }

  private async handleSocketEnded(ws: WebSocket): Promise<void> {
    const att = this.readAttachment(ws);
    if (!att || !att.joined) {
      await this.syncAlarm();
      return;
    }
    const engine = this.ensureLoaded();
    if (!engine || engine.destroyed) {
      await this.syncAlarm();
      return;
    }
    this.rebindTransport();
    engine.disconnect(att.connId);
    this.persistState();
    await this.syncAlarm();
    this.syncRegistry(engine);
  }

  override async alarm(): Promise<void> {
    const now = Date.now();

    // Enforce join deadline for unjoined WebSockets.
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.readAttachment(ws);
      if (att && !att.joined && now >= att.connectedAt + WS_JOIN_DEADLINE_MS) {
        this.sendStandaloneError(ws, ERR.BAD_REQUEST, '连接超时或未发送加入请求');
      }
    }

    const engine = this.ensureLoaded();
    if (engine && !engine.destroyed) {
      const prevVersion = engine.version;
      this.rebindTransport();
      engine.runDueTasks(now);
      this.persistState();
      if (engine.destroyed) {
        this.syncRegistry(null, engine.code, '房间长时间无人连接，已关闭');
      } else if (engine.version !== prevVersion) {
        this.syncRegistry(engine);
      }
    }
    await this.syncAlarm();
  }
}
