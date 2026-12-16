import { BotAgent, type BotLevel, type BotView, isValidBotLevel, parseBotLevel } from '../bot/bot';
import { createRng, type Rng } from '../core/rng';
import { NUM_TILE_KINDS } from '../core/tile';
import { Wall } from '../core/wall';
import {
  type Action,
  type ActionKind,
  GameError,
  type GameEvent,
  GameState,
  type Option,
  type SerializedGameState,
  isStaleGameError,
} from '../game/game';
import {
  type ClientMessage,
  type ClosedMessage,
  ERR,
  type ErrorMessage,
  type NoticeMessage,
  type PhraseMessage,
  type PlayerView,
  type RankingEntry,
  type RoomPhase,
  type RoomPreview,
  type RoundResultView,
  type SeatView,
  type ServerMessage,
  type SettlementView,
  type Snapshot,
  type StateMessage,
  type WelcomeMessage,
  meldViews,
  newRoundResultView,
  phraseById,
  sanitizeEvent,
} from '../protocol/protocol';
import { type RoomConfig, normalizeRoomConfig } from './config';
import type { RoomStore } from './store';

export class ProtoError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ProtoError';
    this.code = code;
  }
}

export interface RoomTransport {
  send(connId: string, msg: ServerMessage): boolean;
  close(connId: string): void;
}

export type ScheduledTask =
  | { kind: 'decision_timeout'; dueAt: number; seq: number }
  | { kind: 'bot_think'; dueAt: number; seat: number; seq: number }
  | { kind: 'next_round'; dueAt: number; seq: number }
  | { kind: 'takeover'; dueAt: number; seat: number; gen: number }
  | { kind: 'cleanup'; dueAt: number; gen: number };

interface SeatState {
  kind: 'empty' | 'human' | 'bot';
  name: string;
  tokenHash: string;
  botLevel: BotLevel;
  connected: boolean;
  disconnectedAt: number; // 0 if none
  takeover: boolean;
  connId: string | null;
  disconnectGen: number;
}

interface MatchState {
  id: number;
  startedAt: string;
  rounds: RoundResultView[];
}

export interface SerializedRoomState {
  code: string;
  cfg?: RoomConfig;
  version: number;
  phase: RoomPhase;
  seats: [SeatState, SeatState, SeatState, SeatState];
  hostSeat: number;
  createdAt: number;
  match: MatchState | null;
  game: SerializedGameState | null;
  dealer: number;
  roundNo: number;
  totals: [number, number, number, number];
  roundResult: RoundResultView | null;
  settlement: SettlementView | null;
  lastEvent: GameEvent | null;
  roundSeq: number;
  decisionSeq: number;
  deadlineAt: number;
  decisionTimeout: number;
  pendingDealDelay: boolean;
  reqOrder: [string[], string[], string[], string[]];
  lastPhrase: [number, number, number, number];
  noHumansSince: number;
  cleanupGen: number;
  tasks: ScheduledTask[];
}

const MAX_NAME_RUNES = 12;

export function normalizeName(name: string | undefined): string {
  const trimmed = (name ?? '').trim();
  if (!trimmed) {
    throw new ProtoError(ERR.NAME_REQUIRED, '请输入昵称');
  }
  if (/[\u0000-\u001F\u007F-\u009F]/.test(trimmed)) {
    throw new ProtoError(ERR.INVALID_NAME, '昵称不能包含控制字符');
  }
  const runes = [...trimmed];
  if (runes.length > MAX_NAME_RUNES) {
    throw new ProtoError(ERR.INVALID_NAME, '昵称长度需为 1-12 个字符');
  }
  return trimmed;
}

function emptySeat(): SeatState {
  return {
    kind: 'empty',
    name: '',
    tokenHash: '',
    botLevel: 'normal',
    connected: false,
    disconnectedAt: 0,
    takeover: false,
    connId: null,
    disconnectGen: 0,
  };
}

function botSeatName(seat: number): string {
  return `机器人${seat + 1}`;
}

function uniqueName(
  base: string,
  seats: readonly SeatState[],
  ignoreSeat: number,
): string {
  const used = new Set<string>();
  for (let i = 0; i < 4; i++) {
    if (i === ignoreSeat) continue;
    const st = seats[i]!;
    if (st.kind !== 'empty' && st.name) used.add(st.name);
  }
  if (!used.has(base)) return base;
  const baseRunes = [...base];
  for (let n = 2; ; n++) {
    const suffix = String(n);
    const maxBase = Math.max(1, MAX_NAME_RUNES - [...suffix].length);
    const cand = baseRunes.slice(0, maxBase).join('') + suffix;
    if (!used.has(cand)) return cand;
  }
}

function gameErrInfo(err: unknown): { code: string; message: string } {
  if (err instanceof GameError) {
    switch (err.code) {
      case 'TILE_NOT_IN_HAND':
        return { code: ERR.TILE_NOT_IN_HAND, message: '这张牌不在手牌中' };
      case 'CANNOT_WIN':
        return { code: ERR.CANNOT_WIN, message: '当前不能自摸' };
      case 'CANNOT_PENG':
        return { code: ERR.CANNOT_PENG, message: '当前不能碰这张牌' };
      case 'CANNOT_GANG':
        return { code: ERR.CANNOT_GANG, message: '当前不能杠这张牌' };
      case 'WALL_EMPTY':
        return { code: ERR.WALL_EMPTY, message: '牌墙已空，不能杠牌' };
      case 'INVALID_ACTION':
        return { code: ERR.INVALID_ACTION, message: '无效的操作' };
      case 'ROUND_OVER':
      case 'WRONG_PHASE':
      case 'NOT_YOUR_TURN':
      case 'NOT_ELIGIBLE':
        return { code: ERR.STALE_ACTION, message: '操作已过期' };
    }
  }
  return { code: ERR.INTERNAL_ERROR, message: '操作失败' };
}

function fallbackAction(hand: readonly number[], opts: readonly Option[]): Action {
  if (opts.some((o) => o.kind === 'self_draw')) return { kind: 'self_draw' };
  if (opts.some((o) => o.kind === 'pass')) return { kind: 'pass' };
  if (opts.some((o) => o.kind === 'discard')) {
    for (let t = 0; t < NUM_TILE_KINDS; t++) {
      if (hand[t]! > 0) return { kind: 'discard', tile: t };
    }
  }
  if (opts.length > 0) {
    const o = opts[0]!;
    return o.tile !== undefined ? { kind: o.kind, tile: o.tile } : { kind: o.kind };
  }
  return { kind: 'pass' };
}

export interface RoomEngineDeps {
  cfg?: Partial<RoomConfig>;
  store: RoomStore;
  transport: RoomTransport;
  now?: () => number;
  rng?: Rng;
}

export interface AdminRoomSummary {
  code: string;
  phase: RoomPhase;
  hostName: string;
  humanCount: number;
  connectedCount: number;
  botCount: number;
  roundNo: number;
}

export interface AdminRoomInspect {
  exists: true;
  code: string;
  phase: RoomPhase;
  version: number;
  hostSeat: number;
  createdAt: number;
  matchId: number;
  roundNo: number;
  dealerSeat: number;
  turnSeat: number;
  turnPhase: string;
  wallLeft: number;
  deadlineAt: number;
  timeoutMs: number;
  totals: number[];
  seats: SeatView[];
  players: PlayerView[];
  lastDiscard: { seat: number; tile: number } | null;
  lastEvent: ReturnType<typeof sanitizeEvent>;
  serverNow: number;
  nextTaskDueAt: number | null;
}

/**
 * Pure, synchronous, fully serializable room actor.
 * Designed to run inside a Cloudflare Durable Object with SQLite storage and Alarms,
 * as well as directly in Node Vitest unit tests.
 */
export class RoomEngine {
  readonly code: string;
  readonly cfg: RoomConfig;
  private readonly store: RoomStore;
  private transport: RoomTransport;
  private readonly nowFn: () => number;
  private readonly rng: Rng;

  version = 0;
  phase: RoomPhase = 'lobby';
  seats: [SeatState, SeatState, SeatState, SeatState] = [
    emptySeat(),
    emptySeat(),
    emptySeat(),
    emptySeat(),
  ];
  hostSeat = -1;
  createdAt: number;

  match: MatchState | null = null;
  game: GameState | null = null;
  dealer = -1;
  roundNo = 0;
  totals: [number, number, number, number] = [0, 0, 0, 0];
  roundResult: RoundResultView | null = null;
  settlement: SettlementView | null = null;
  lastEvent: GameEvent | null = null;

  roundSeq = 0;
  decisionSeq = 0;
  deadlineAt = 0;
  decisionTimeout = 0;
  pendingDealDelay = false;

  reqOrder: [string[], string[], string[], string[]] = [[], [], [], []];
  private reqSeen: [Set<string>, Set<string>, Set<string>, Set<string>] = [
    new Set(),
    new Set(),
    new Set(),
    new Set(),
  ];
  lastPhrase: [number, number, number, number] = [0, 0, 0, 0];
  noHumansSince = 0;
  cleanupGen = 0;
  tasks: ScheduledTask[] = [];
  destroyed = false;

  private bots: [BotAgent | null, BotAgent | null, BotAgent | null, BotAgent | null] = [
    null,
    null,
    null,
    null,
  ];
  private autoAgents: [BotAgent | null, BotAgent | null, BotAgent | null, BotAgent | null] = [
    null,
    null,
    null,
    null,
  ];

  constructor(code: string, deps: RoomEngineDeps) {
    this.code = code;
    this.cfg = normalizeRoomConfig(deps.cfg);
    this.store = deps.store;
    this.transport = deps.transport;
    this.nowFn = deps.now ?? (() => Date.now());
    const effectiveSeed =
      this.cfg.seed !== 0
        ? this.cfg.seed + code.length * 7919 + (code.charCodeAt(0) || 0) * 31
        : 0;
    this.rng = deps.rng ?? createRng(effectiveSeed);
    this.createdAt = this.nowFn();
  }

  setTransport(transport: RoomTransport): void {
    this.transport = transport;
  }

  private now(): number {
    return this.nowFn();
  }

  private isoTime(ms: number): string {
    return new Date(ms).toISOString();
  }

  private bump(): void {
    this.version++;
  }

  serialize(): SerializedRoomState {
    return {
      code: this.code,
      cfg: { ...this.cfg },
      version: this.version,
      phase: this.phase,
      seats: [
        { ...this.seats[0] },
        { ...this.seats[1] },
        { ...this.seats[2] },
        { ...this.seats[3] },
      ],
      hostSeat: this.hostSeat,
      createdAt: this.createdAt,
      match: this.match
        ? {
            id: this.match.id,
            startedAt: this.match.startedAt,
            rounds: this.match.rounds.map((r) => ({ ...r })),
          }
        : null,
      game: this.game ? this.game.serialize() : null,
      dealer: this.dealer,
      roundNo: this.roundNo,
      totals: [...this.totals] as [number, number, number, number],
      roundResult: this.roundResult ? { ...this.roundResult } : null,
      settlement: this.settlement ? { ...this.settlement } : null,
      lastEvent: this.lastEvent ? { ...this.lastEvent } : null,
      roundSeq: this.roundSeq,
      decisionSeq: this.decisionSeq,
      deadlineAt: this.deadlineAt,
      decisionTimeout: this.decisionTimeout,
      pendingDealDelay: this.pendingDealDelay,
      reqOrder: [
        this.reqOrder[0].slice(),
        this.reqOrder[1].slice(),
        this.reqOrder[2].slice(),
        this.reqOrder[3].slice(),
      ],
      lastPhrase: [...this.lastPhrase] as [number, number, number, number],
      noHumansSince: this.noHumansSince,
      cleanupGen: this.cleanupGen,
      tasks: this.tasks.map((t) => ({ ...t })),
    };
  }

  static deserialize(data: SerializedRoomState, deps: RoomEngineDeps): RoomEngine {
    const engine = new RoomEngine(data.code, { ...deps, cfg: data.cfg ?? deps.cfg });
    engine.version = data.version;
    engine.phase = data.phase;
    engine.seats = [
      { ...data.seats[0] },
      { ...data.seats[1] },
      { ...data.seats[2] },
      { ...data.seats[3] },
    ];
    engine.hostSeat = data.hostSeat;
    engine.createdAt = data.createdAt;
    engine.match = data.match
      ? {
          id: data.match.id,
          startedAt: data.match.startedAt,
          rounds: data.match.rounds.map((r) => ({ ...r })),
        }
      : null;
    engine.game = data.game ? GameState.deserialize(data.game) : null;
    engine.dealer = data.dealer;
    engine.roundNo = data.roundNo;
    engine.totals = [...data.totals] as [number, number, number, number];
    engine.roundResult = data.roundResult ? { ...data.roundResult } : null;
    engine.settlement = data.settlement ? { ...data.settlement } : null;
    engine.lastEvent = data.lastEvent ? { ...data.lastEvent } : null;
    engine.roundSeq = data.roundSeq;
    engine.decisionSeq = data.decisionSeq;
    engine.deadlineAt = data.deadlineAt;
    engine.decisionTimeout = data.decisionTimeout;
    engine.pendingDealDelay = data.pendingDealDelay;
    engine.reqOrder = [
      data.reqOrder[0].slice(),
      data.reqOrder[1].slice(),
      data.reqOrder[2].slice(),
      data.reqOrder[3].slice(),
    ];
    engine.reqSeen = [
      new Set(data.reqOrder[0]),
      new Set(data.reqOrder[1]),
      new Set(data.reqOrder[2]),
      new Set(data.reqOrder[3]),
    ];
    engine.lastPhrase = [...data.lastPhrase] as [number, number, number, number];
    engine.noHumansSince = data.noHumansSince;
    engine.cleanupGen = data.cleanupGen;
    engine.tasks = data.tasks.map((t) => ({ ...t }));
    return engine;
  }

  nextTaskDueAt(): number | null {
    if (this.destroyed || this.tasks.length === 0) return null;
    let min = this.tasks[0]!.dueAt;
    for (let i = 1; i < this.tasks.length; i++) {
      if (this.tasks[i]!.dueAt < min) min = this.tasks[i]!.dueAt;
    }
    return min;
  }

  private scheduleTask(task: ScheduledTask): void {
    this.tasks.push(task);
    this.pruneStaleTasks();
  }

  private pruneStaleTasks(): void {
    this.tasks = this.tasks.filter((t) => {
      switch (t.kind) {
        case 'decision_timeout':
        case 'bot_think':
          return t.seq === this.decisionSeq && this.phase === 'playing';
        case 'next_round':
          return t.seq === this.roundSeq && this.phase === 'round_end';
        case 'takeover': {
          const st = this.seats[t.seat];
          return (
            st !== undefined &&
            st.kind === 'human' &&
            !st.connected &&
            !st.takeover &&
            st.disconnectGen === t.gen
          );
        }
        case 'cleanup':
          return (
            t.gen === this.cleanupGen &&
            this.connectedHumanCount() === 0 &&
            this.noHumansSince > 0
          );
      }
    });
  }

  /**
   * Executes all tasks whose dueAt <= now (and any newly scheduled immediate
   * tasks with dueAt <= now, bounded to prevent infinite loops).
   */
  runDueTasks(nowMs: number = this.now()): void {
    let guard = 0;
    while (!this.destroyed && guard < 256) {
      guard++;
      let earliestIdx = -1;
      for (let i = 0; i < this.tasks.length; i++) {
        const t = this.tasks[i]!;
        if (t.dueAt <= nowMs) {
          if (earliestIdx < 0 || t.dueAt < this.tasks[earliestIdx]!.dueAt) {
            earliestIdx = i;
          }
        }
      }
      if (earliestIdx < 0) break;
      const [task] = this.tasks.splice(earliestIdx, 1);
      if (!task) break;
      this.executeTask(task);
    }
    this.pruneStaleTasks();
  }

  private executeTask(task: ScheduledTask): void {
    switch (task.kind) {
      case 'decision_timeout':
        this.onDecisionTimeout(task.seq);
        break;
      case 'bot_think':
        this.onBotThink(task.seat, task.seq);
        break;
      case 'next_round':
        if (this.phase === 'round_end' && this.roundSeq === task.seq && this.match && this.game) {
          this.startNextRound();
        }
        break;
      case 'takeover':
        this.onTakeover(task.seat, task.gen);
        break;
      case 'cleanup':
        if (
          this.cleanupGen === task.gen &&
          this.connectedHumanCount() === 0 &&
          this.noHumansSince > 0
        ) {
          this.terminate('房间长时间无人连接，已关闭');
        }
        break;
    }
  }

  // ---- Lifecycle & Seats ----

  createHost(name: string | undefined, token: string, tokenHash: string): { token: string; seat: number } {
    const clean = normalizeName(name);
    if (this.seats[0].kind !== 'empty') {
      throw new ProtoError(ERR.INTERNAL_ERROR, '房间座位异常');
    }
    this.seats[0] = {
      kind: 'human',
      name: uniqueName(clean, this.seats, 0),
      tokenHash,
      botLevel: 'normal',
      connected: false,
      disconnectedAt: 0,
      takeover: false,
      connId: null,
      disconnectGen: 0,
    };
    this.hostSeat = 0;
    this.totals[0] = 0;
    this.bump();
    this.scheduleCleanup();
    return { token, seat: 0 };
  }

  preview(): RoomPreview {
    if (this.destroyed) {
      return { exists: false, phase: '', locked: false, humanCount: 0 };
    }
    let humanCount = 0;
    for (let i = 0; i < 4; i++) {
      if (this.seats[i]!.kind === 'human') humanCount++;
    }
    const pv: RoomPreview = {
      exists: true,
      phase: this.phase,
      locked: this.phase !== 'lobby',
      humanCount,
    };
    if (this.hostSeat >= 0 && this.seats[this.hostSeat]!.name) {
      pv.hostName = this.seats[this.hostSeat]!.name;
    }
    return pv;
  }

  /**
   * Joins or reconnects a WebSocket to a seat.
   * Callers pre-compute token hashes asynchronously so this method stays 100% synchronous.
   */
  join(
    connId: string,
    msg: ClientMessage,
    incomingToken: { token: string; tokenHash: string } | null,
    fallbackToken: { token: string; tokenHash: string },
  ): { seat: number; token: string } {
    if (this.destroyed) {
      throw new ProtoError(ERR.ROOM_NOT_FOUND, '房间不存在或已关闭');
    }

    let seatIdx = incomingToken ? this.seatByToken(incomingToken.tokenHash) : -1;
    let tokenOut = incomingToken ? incomingToken.token : '';
    let tokenHashOut = incomingToken ? incomingToken.tokenHash : '';

    if (seatIdx < 0) {
      if (this.phase !== 'lobby') {
        if (this.phase === 'settled') {
          throw new ProtoError(ERR.ROOM_LOCKED, '本局已结算，等待房主再来一局');
        }
        throw new ProtoError(ERR.ROOM_LOCKED, '房间已开局，仅原座位可重连');
      }
      const clean = normalizeName(msg.name);
      let target = -1;
      for (let i = 0; i < 4; i++) {
        if (this.seats[i]!.kind === 'empty') {
          target = i;
          break;
        }
      }
      if (target < 0) {
        for (let i = 0; i < 4; i++) {
          if (this.seats[i]!.kind === 'bot') {
            target = i;
            break;
          }
        }
      }
      if (target < 0) {
        throw new ProtoError(ERR.ROOM_FULL, '房间已满（4 位真人）');
      }
      if (!tokenOut) {
        tokenOut = fallbackToken.token;
        tokenHashOut = fallbackToken.tokenHash;
      }
      this.seats[target] = {
        kind: 'human',
        name: uniqueName(clean, this.seats, target),
        tokenHash: tokenHashOut,
        botLevel: 'normal',
        connected: false,
        disconnectedAt: 0,
        takeover: false,
        connId: null,
        disconnectGen: 0,
      };
      this.bots[target] = null;
      this.autoAgents[target] = null;
      this.totals[target] = 0;
      this.reqOrder[target] = [];
      this.reqSeen[target] = new Set();
      this.lastPhrase[target] = 0;
      seatIdx = target;
    }

    const st = this.seats[seatIdx]!;
    if (st.connId && st.connId !== connId) {
      const oldConn = st.connId;
      const closed: ClosedMessage = {
        type: 'closed',
        code: 'REPLACED',
        message: '该身份已在其他窗口连接',
      };
      this.transport.send(oldConn, closed);
      this.transport.close(oldConn);
    }

    st.connId = connId;
    st.connected = true;
    st.disconnectedAt = 0;
    st.takeover = false;
    st.disconnectGen++;
    this.ensureHostOnline();
    this.onHumanConnected();
    this.pruneStaleTasks();

    this.bump();
    const welcome: WelcomeMessage = {
      type: 'welcome',
      version: this.version,
      token: tokenOut,
      seat: seatIdx,
      snapshot: this.snapshot(seatIdx),
    };
    if (!this.transport.send(connId, welcome)) {
      this.transport.close(connId);
    }
    this.broadcastState();
    return { seat: seatIdx, token: tokenOut };
  }

  disconnect(connId: string): void {
    const seatIdx = this.seatByConn(connId);
    if (seatIdx < 0) return;

    const st = this.seats[seatIdx]!;
    st.connId = null;
    st.connected = false;
    st.disconnectedAt = this.now();
    st.disconnectGen++;
    const gen = st.disconnectGen;
    st.takeover = false;

    this.ensureHostOnline();
    this.bump();
    this.afterConnectionLost();
    this.broadcastState();
    this.scheduleTask({
      kind: 'takeover',
      dueAt: this.now() + this.cfg.takeoverAfterMs,
      seat: seatIdx,
      gen,
    });
  }

  /** Reconciles persisted seat connections against live WebSockets after DO wake-up. */
  reconcileConnections(liveConnIds: ReadonlySet<string>): boolean {
    let changed = false;
    for (let i = 0; i < 4; i++) {
      const st = this.seats[i]!;
      if (st.kind === 'human' && st.connected && st.connId && !liveConnIds.has(st.connId)) {
        this.disconnect(st.connId);
        changed = true;
      }
    }
    return changed;
  }

  terminate(reason: string): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.decisionSeq++;
    this.roundSeq++;
    this.cleanupGen++;
    this.tasks = [];

    const conns: string[] = [];
    for (let i = 0; i < 4; i++) {
      const st = this.seats[i]!;
      st.disconnectGen++;
      if (st.connId) {
        conns.push(st.connId);
        st.connId = null;
        st.connected = false;
      }
      this.bots[i] = null;
      this.autoAgents[i] = null;
    }

    const msg: ClosedMessage = {
      type: 'closed',
      code: 'ROOM_CLOSED',
      message: reason,
    };
    for (const c of conns) {
      this.transport.send(c, msg);
      this.transport.close(c);
    }
  }

  // ---- Message routing ----

  handleMessage(connId: string, msg: ClientMessage): void {
    const seat = this.seatByConn(connId);
    if (seat < 0) return;

    switch (msg.type) {
      case 'action':
        this.handleActionRequest(seat, msg);
        break;
      case 'start':
        this.hostStart(seat, msg.requestId ?? '');
        break;
      case 'end_match':
        this.hostEndMatch(seat, msg.requestId ?? '');
        break;
      case 'again':
        this.hostAgain(seat, msg.requestId ?? '');
        break;
      case 'add_bot':
        this.hostAddBot(seat, msg);
        break;
      case 'remove_bot':
        this.hostRemoveBot(seat, msg);
        break;
      case 'set_bot_level':
        this.hostSetBotLevel(seat, msg);
        break;
      case 'phrase':
        this.handlePhrase(seat, msg);
        break;
      case 'leave':
        this.disconnect(connId);
        break;
      default:
        this.sendError(seat, msg.requestId ?? '', ERR.BAD_REQUEST, '未知的消息类型');
        break;
    }
  }

  // ---- Internal helpers ----

  private seatByToken(tokenHash: string): number {
    if (!tokenHash) return -1;
    for (let i = 0; i < 4; i++) {
      const st = this.seats[i]!;
      if (st.kind === 'human' && st.tokenHash === tokenHash) return i;
    }
    return -1;
  }

  private seatByConn(connId: string): number {
    for (let i = 0; i < 4; i++) {
      const st = this.seats[i]!;
      if (st.kind === 'human' && st.connId === connId) return i;
    }
    return -1;
  }

  private connectedHumanCount(): number {
    let n = 0;
    for (let i = 0; i < 4; i++) {
      if (this.seats[i]!.kind === 'human' && this.seats[i]!.connected) n++;
    }
    return n;
  }

  private ensureHostOnline(): void {
    if (this.hostSeat < 0) {
      for (let i = 0; i < 4; i++) {
        if (this.seats[i]!.kind === 'human' && this.seats[i]!.connected) {
          this.hostSeat = i;
          return;
        }
      }
      return;
    }
    const host = this.seats[this.hostSeat]!;
    if (host.kind === 'human' && host.connected) return;
    for (let k = 1; k <= 4; k++) {
      const idx = (this.hostSeat + k) % 4;
      const st = this.seats[idx]!;
      if (st.kind === 'human' && st.connected) {
        this.hostSeat = idx;
        return;
      }
    }
  }

  private scheduleCleanup(): void {
    this.cleanupGen++;
    if (this.connectedHumanCount() > 0) {
      this.noHumansSince = 0;
      this.pruneStaleTasks();
      return;
    }
    const now = this.now();
    if (this.noHumansSince === 0) this.noHumansSince = now;
    const elapsed = now - this.noHumansSince;
    const delay = Math.max(0, this.cfg.cleanupAfterMs - elapsed);
    this.scheduleTask({
      kind: 'cleanup',
      dueAt: now + delay,
      gen: this.cleanupGen,
    });
  }

  private onHumanConnected(): void {
    this.cleanupGen++;
    this.noHumansSince = 0;
    this.pruneStaleTasks();
  }

  private afterConnectionLost(): void {
    if (this.connectedHumanCount() > 0) {
      this.cleanupGen++;
      this.noHumansSince = 0;
      this.pruneStaleTasks();
      return;
    }
    this.noHumansSince = this.now();
    this.scheduleCleanup();
  }

  private onTakeover(seat: number, gen: number): void {
    const st = this.seats[seat];
    if (!st || st.kind !== 'human' || st.connected || st.disconnectGen !== gen || st.takeover) {
      return;
    }
    st.takeover = true;
    if (this.phase === 'playing' && this.game && this.game.phase !== 'ended') {
      const now = this.now();
      const pending = this.game.pendingSeats();
      const botCap = this.cfg.botTurnTimeoutMs;
      const maxDeadline = now + botCap;
      if (
        this.allPendingBotControlled(pending) &&
        (this.deadlineAt === 0 || this.deadlineAt > maxDeadline)
      ) {
        this.deadlineAt = maxDeadline;
        this.decisionTimeout = Math.min(this.decisionTimeout || botCap, botCap);
        this.tasks = this.tasks.filter(
          (t) => !(t.kind === 'decision_timeout' && t.seq === this.decisionSeq),
        );
        this.scheduleTask({ kind: 'decision_timeout', dueAt: maxDeadline, seq: this.decisionSeq });
      }
      for (const p of pending) {
        if (p !== seat) continue;
        this.scheduleTask({
          kind: 'bot_think',
          dueAt: now + Math.min(this.randomBotDelayMs(), botCap),
          seat,
          seq: this.decisionSeq,
        });
      }
    }
    this.bump();
    this.broadcastState();
  }

  private checkAndRemember(seat: number, requestId: string): boolean {
    if (!requestId) return false;
    const set = this.reqSeen[seat]!;
    if (set.has(requestId)) return true;
    set.add(requestId);
    const order = this.reqOrder[seat]!;
    order.push(requestId);
    if (order.length > 64) {
      const oldest = order.shift()!;
      set.delete(oldest);
    }
    return false;
  }

  private requireHost(seat: number, requestId: string): boolean {
    const st = this.seats[seat]!;
    if (this.hostSeat !== seat || st.kind !== 'human' || !st.connected) {
      this.sendError(seat, requestId, ERR.NOT_HOST, '只有房主可以执行此操作');
      return false;
    }
    return true;
  }

  private preflightHost(seat: number, requestId: string): boolean {
    if (!this.requireHost(seat, requestId)) return false;
    if (this.checkAndRemember(seat, requestId)) {
      this.sendStateAck(seat, requestId);
      return false;
    }
    return true;
  }

  // ---- Actions & Match Lifecycle ----

  private handleActionRequest(seat: number, msg: ClientMessage): void {
    const requestId = msg.requestId ?? '';
    if (this.checkAndRemember(seat, requestId)) {
      this.sendStateAck(seat, requestId);
      return;
    }
    if (this.phase !== 'playing' || !this.game || this.game.phase === 'ended') {
      this.sendStateAck(seat, requestId);
      return;
    }
    const act: Action = {
      kind: (msg.action ?? '') as ActionKind,
      tile: typeof msg.tile === 'number' ? msg.tile : -1,
    };
    try {
      this.game.apply(seat, act);
    } catch (err) {
      if (isStaleGameError(err)) {
        this.sendStateAck(seat, requestId);
        return;
      }
      const { code, message } = gameErrInfo(err);
      this.sendError(seat, requestId, code, message);
      return;
    }
    this.commitAfterApply();
    this.bump();
    this.broadcastState();
  }

  private commitAfterApply(): void {
    if (!this.game) return;
    this.lastEvent = this.game.lastEvent ? { ...this.game.lastEvent } : null;
    if (this.game.phase === 'ended') {
      this.handleRoundEnd();
    } else {
      this.setupDecision();
    }
  }

  private hostStart(seat: number, requestId: string): void {
    if (!this.preflightHost(seat, requestId)) return;
    if (this.phase !== 'lobby') {
      this.sendError(seat, requestId, ERR.BAD_REQUEST, '当前阶段无法开始牌局');
      return;
    }

    const effective = this.seats.map((s) => ({ ...s })) as [
      SeatState,
      SeatState,
      SeatState,
      SeatState,
    ];
    const filled: [boolean, boolean, boolean, boolean] = [false, false, false, false];
    for (let i = 0; i < 4; i++) {
      if (effective[i]!.kind === 'empty') {
        effective[i] = {
          kind: 'bot',
          name: uniqueName(botSeatName(i), effective, i),
          tokenHash: '',
          botLevel: 'normal',
          connected: true,
          disconnectedAt: 0,
          takeover: false,
          connId: null,
          disconnectGen: 0,
        };
        filled[i] = true;
      }
      if (effective[i]!.kind === 'bot' && !isValidBotLevel(effective[i]!.botLevel)) {
        effective[i]!.botLevel = 'normal';
      }
    }

    const startedAt = this.isoTime(this.now());
    const players = effective.map((st, idx) => ({
      seat: idx,
      name: st.name,
      isBot: st.kind === 'bot',
      botLevel: st.kind === 'bot' ? st.botLevel : '',
      tokenHash: st.tokenHash,
    })) as [
      { seat: number; name: string; isBot: boolean; botLevel: string; tokenHash: string },
      { seat: number; name: string; isBot: boolean; botLevel: string; tokenHash: string },
      { seat: number; name: string; isBot: boolean; botLevel: string; tokenHash: string },
      { seat: number; name: string; isBot: boolean; botLevel: string; tokenHash: string },
    ];

    let matchId: number;
    try {
      matchId = this.store.createMatch({
        roomCode: this.code,
        startedAt,
        players,
      });
    } catch {
      this.sendError(seat, requestId, ERR.INTERNAL_ERROR, '保存对局失败，请稍后重试');
      return;
    }

    for (let i = 0; i < 4; i++) {
      if (filled[i]) this.seats[i] = effective[i]!;
      if (this.seats[i]!.kind === 'bot' && !this.bots[i]) {
        this.bots[i] = this.newBotAgent(this.seats[i]!.botLevel);
      }
    }

    this.match = { id: matchId, startedAt, rounds: [] };
    this.totals = [0, 0, 0, 0];
    this.settlement = null;
    this.roundResult = null;
    this.lastEvent = null;
    this.roundSeq++;

    try {
      this.startRound(1, this.rng.intn(4));
    } catch {
      this.sendError(seat, requestId, ERR.INTERNAL_ERROR, '发牌失败');
      return;
    }

    this.bump();
    this.broadcastState();
  }

  private hostEndMatch(seat: number, requestId: string): void {
    if (!this.preflightHost(seat, requestId)) return;
    if (this.phase !== 'playing' && this.phase !== 'round_end') {
      this.sendError(seat, requestId, ERR.BAD_REQUEST, '当前没有进行中的牌局');
      return;
    }
    this.finalizeMatchSettlement(this.seats[seat]!.name || '房主');
  }

  adminForceEndMatch(operatorName: string): { ok: boolean; error?: string } {
    if (this.destroyed) {
      return { ok: false, error: '房间已关闭' };
    }
    if (this.phase !== 'playing' && this.phase !== 'round_end') {
      return { ok: false, error: '当前房间不在对局中' };
    }
    this.finalizeMatchSettlement(operatorName || '系统管理员');
    return { ok: true };
  }

  private finalizeMatchSettlement(endedBy: string): void {
    const nowMs = this.now();
    const endedAt = this.isoTime(nowMs);
    let carry: [number, number, number, number] = [0, 0, 0, 0];
    if (this.phase === 'playing' && this.game) {
      carry = [...this.game.scores] as [number, number, number, number];
      for (let i = 0; i < 4; i++) {
        this.totals[i]! += carry[i]!;
      }
    }

    this.roundSeq++;
    this.decisionSeq++;
    this.deadlineAt = 0;
    this.decisionTimeout = 0;
    this.pendingDealDelay = false;

    const matchId = this.match ? this.match.id : 0;
    const rounds = this.match ? this.match.rounds.map((r) => ({ ...r })) : [];

    if (matchId > 0) {
      try {
        this.store.endMatch(matchId, endedAt, endedBy, this.totals);
      } catch {
        // Keep settling even if persistence fails.
      }
    }

    this.settlement = this.buildSettlement(matchId, endedAt, endedBy, rounds, carry);
    this.phase = 'settled';
    this.game = null;
    this.roundResult = null;
    this.lastEvent = null;
    this.pruneStaleTasks();
    this.bump();
    this.broadcastState();
  }

  adminKickSeat(seat: number, reason: string): boolean {
    if (this.destroyed || seat < 0 || seat > 3) return false;
    const st = this.seats[seat];
    if (!st || st.kind !== 'human' || !st.connId) return false;
    const connId = st.connId;
    const msg: ClosedMessage = {
      type: 'closed',
      code: 'ADMIN_KICKED',
      message: reason || '已被管理员移出房间',
    };
    this.transport.send(connId, msg);
    this.transport.close(connId);
    this.disconnect(connId);
    return true;
  }

  adminBroadcastNotice(text: string): number {
    if (this.destroyed) return 0;
    const trimmed = text.trim();
    if (!trimmed) return 0;
    const msg: NoticeMessage = {
      type: 'notice',
      text: trimmed,
      at: this.now(),
    };
    let count = 0;
    for (let seat = 0; seat < 4; seat++) {
      const st = this.seats[seat]!;
      if (st.kind === 'human' && st.connId) count++;
    }
    this.broadcastRaw(msg);
    return count;
  }

  adminSummary(): AdminRoomSummary {
    let humanCount = 0;
    let connectedCount = 0;
    let botCount = 0;
    for (let i = 0; i < 4; i++) {
      const st = this.seats[i]!;
      if (st.kind === 'human') {
        humanCount++;
        if (st.connected) connectedCount++;
      } else if (st.kind === 'bot') {
        botCount++;
      }
    }
    return {
      code: this.code,
      phase: this.phase,
      hostName: this.hostSeat >= 0 ? this.seats[this.hostSeat]!.name : '',
      humanCount,
      connectedCount,
      botCount,
      roundNo: this.roundNo,
    };
  }

  /** Sanitized admin view: NEVER exposes hidden hands, drawnTile, wall, or tokenHash. */
  adminInspect(): AdminRoomInspect {
    const publicSnap = this.snapshot(0);
    return {
      exists: true,
      code: this.code,
      phase: this.phase,
      version: this.version,
      hostSeat: this.hostSeat,
      createdAt: this.createdAt,
      matchId: this.match ? this.match.id : 0,
      roundNo: this.roundNo,
      dealerSeat: publicSnap.dealerSeat,
      turnSeat: publicSnap.turnSeat,
      turnPhase: publicSnap.turnPhase,
      wallLeft: publicSnap.wallLeft,
      deadlineAt: this.deadlineAt,
      timeoutMs: this.decisionTimeout,
      totals: [...publicSnap.totals],
      seats: publicSnap.seats,
      players: publicSnap.players,
      lastDiscard: publicSnap.lastDiscard,
      lastEvent: publicSnap.lastEvent,
      serverNow: publicSnap.serverNow,
      nextTaskDueAt: this.nextTaskDueAt(),
    };
  }

  private hostAgain(seat: number, requestId: string): void {
    if (!this.preflightHost(seat, requestId)) return;
    if (this.phase !== 'settled') {
      this.sendError(seat, requestId, ERR.BAD_REQUEST, '当前无法再来一局');
      return;
    }

    this.totals = [0, 0, 0, 0];
    this.roundResult = null;
    this.settlement = null;
    this.match = null;
    this.game = null;
    this.dealer = -1;
    this.roundNo = 0;
    this.lastEvent = null;
    this.decisionSeq++;
    this.roundSeq++;
    this.deadlineAt = 0;
    this.decisionTimeout = 0;
    this.pendingDealDelay = false;
    this.phase = 'lobby';
    this.pruneStaleTasks();
    this.bump();
    this.broadcastState();
  }

  private parseTargetSeat(msg: ClientMessage): number | null {
    if (typeof msg.seat !== 'number' || !Number.isInteger(msg.seat)) return null;
    if (msg.seat < 0 || msg.seat > 3) return null;
    return msg.seat;
  }

  private hostAddBot(seat: number, msg: ClientMessage): void {
    const reqId = msg.requestId ?? '';
    if (!this.preflightHost(seat, reqId)) return;
    if (this.phase !== 'lobby') {
      this.sendError(seat, reqId, ERR.BAD_REQUEST, '只能在大厅调整机器人');
      return;
    }
    const target = this.parseTargetSeat(msg);
    if (target === null) {
      this.sendError(seat, reqId, ERR.BAD_REQUEST, '无效的座位');
      return;
    }
    if (this.seats[target]!.kind !== 'empty') {
      this.sendError(seat, reqId, ERR.BAD_REQUEST, '该座位不是空位');
      return;
    }
    let level: BotLevel = 'normal';
    if (msg.level) {
      const parsed = parseBotLevel(msg.level);
      if (!parsed) {
        this.sendError(seat, reqId, ERR.BAD_REQUEST, '未知的机器人难度');
        return;
      }
      level = parsed;
    }
    this.seats[target] = {
      kind: 'bot',
      name: uniqueName(botSeatName(target), this.seats, target),
      tokenHash: '',
      botLevel: level,
      connected: true,
      disconnectedAt: 0,
      takeover: false,
      connId: null,
      disconnectGen: 0,
    };
    this.bots[target] = this.newBotAgent(level);
    this.autoAgents[target] = null;
    this.totals[target] = 0;
    this.bump();
    this.broadcastState();
  }

  private hostRemoveBot(seat: number, msg: ClientMessage): void {
    const reqId = msg.requestId ?? '';
    if (!this.preflightHost(seat, reqId)) return;
    if (this.phase !== 'lobby') {
      this.sendError(seat, reqId, ERR.BAD_REQUEST, '只能在大厅调整机器人');
      return;
    }
    const target = this.parseTargetSeat(msg);
    if (target === null || this.seats[target]!.kind !== 'bot') {
      this.sendError(seat, reqId, ERR.BAD_REQUEST, '该座位没有机器人');
      return;
    }
    this.seats[target] = emptySeat();
    this.bots[target] = null;
    this.autoAgents[target] = null;
    this.totals[target] = 0;
    this.bump();
    this.broadcastState();
  }

  private hostSetBotLevel(seat: number, msg: ClientMessage): void {
    const reqId = msg.requestId ?? '';
    if (!this.preflightHost(seat, reqId)) return;
    if (this.phase !== 'lobby') {
      this.sendError(seat, reqId, ERR.BAD_REQUEST, '只能在大厅调整机器人');
      return;
    }
    const target = this.parseTargetSeat(msg);
    if (target === null || this.seats[target]!.kind !== 'bot') {
      this.sendError(seat, reqId, ERR.BAD_REQUEST, '该座位没有机器人');
      return;
    }
    const parsed = msg.level ? parseBotLevel(msg.level) : null;
    if (!parsed) {
      this.sendError(seat, reqId, ERR.BAD_REQUEST, '未知的机器人难度');
      return;
    }
    this.seats[target]!.botLevel = parsed;
    this.bots[target] = this.newBotAgent(parsed);
    this.autoAgents[target] = null;
    this.bump();
    this.broadcastState();
  }

  private handlePhrase(seat: number, msg: ClientMessage): void {
    const reqId = msg.requestId ?? '';
    const phrase = msg.id ? phraseById(msg.id) : undefined;
    if (!phrase) {
      this.sendError(seat, reqId, ERR.BAD_REQUEST, '未知的快捷短语');
      return;
    }
    const nowMs = this.now();
    const last = this.lastPhrase[seat]!;
    if (last > 0 && nowMs - last < this.cfg.phraseCooldownMs) {
      this.sendError(seat, reqId, ERR.PHRASE_COOLDOWN, '快捷短语发送太快，请稍后再试');
      return;
    }
    this.lastPhrase[seat] = nowMs;
    this.bump();
    const out: PhraseMessage = {
      type: 'phrase',
      version: this.version,
      seat,
      phraseId: phrase.id,
      text: phrase.text,
      emoji: phrase.emoji,
      at: nowMs,
    };
    this.broadcastRaw(out);
  }

  // ---- Round & Bot Scheduling ----

  private newBotAgent(level: BotLevel): BotAgent {
    return new BotAgent(level, this.rng.fork());
  }

  private isBotControlled(seat: number): boolean {
    if (seat < 0 || seat > 3) return false;
    const st = this.seats[seat]!;
    return st.kind === 'bot' || (st.kind === 'human' && st.takeover);
  }

  private allPendingBotControlled(pending: readonly number[]): boolean {
    return pending.length > 0 && pending.every((seat) => this.isBotControlled(seat));
  }

  private agentFor(seat: number): BotAgent {
    const st = this.seats[seat]!;
    if (st.kind === 'bot') {
      if (!this.bots[seat]) {
        this.bots[seat] = this.newBotAgent(isValidBotLevel(st.botLevel) ? st.botLevel : 'normal');
      }
      return this.bots[seat]!;
    }
    if (!this.autoAgents[seat]) {
      this.autoAgents[seat] = this.newBotAgent('normal');
    }
    return this.autoAgents[seat]!;
  }

  private randomBotDelayMs(): number {
    const min = this.cfg.botDelayMinMs;
    const max = this.cfg.botDelayMaxMs;
    if (max <= min) return min;
    return min + this.rng.intn(max - min + 1);
  }

  private startRound(roundNo: number, dealer: number): void {
    const wall = Wall.shuffled(this.rng);
    const { state } = GameState.newRound(wall, dealer, roundNo);
    this.game = state;
    this.dealer = dealer;
    this.roundNo = roundNo;
    this.phase = 'playing';
    this.roundResult = null;
    this.lastEvent = state.lastEvent ? { ...state.lastEvent } : null;
    this.pendingDealDelay = true;
    this.setupDecision();
  }

  private setupDecision(): void {
    this.decisionSeq++;
    const seq = this.decisionSeq;
    this.deadlineAt = 0;
    this.decisionTimeout = 0;
    if (this.phase !== 'playing' || !this.game || this.game.phase === 'ended') {
      this.pendingDealDelay = false;
      this.pruneStaleTasks();
      return;
    }
    const pending = this.game.pendingSeats();
    if (pending.length === 0) {
      this.pendingDealDelay = false;
      this.pruneStaleTasks();
      return;
    }

    const base =
      this.game.phase === 'responding' ? this.cfg.responseTimeoutMs : this.cfg.turnTimeoutMs;
    const lead = this.pendingDealDelay ? this.cfg.dealDelayMs : 0;
    this.pendingDealDelay = false;
    const botCap = this.cfg.botTurnTimeoutMs;
    const allBots = this.allPendingBotControlled(pending);
    const total = allBots ? Math.min(lead + base, botCap) : lead + base;
    const now = this.now();
    this.deadlineAt = now + total;
    this.decisionTimeout = total;

    this.scheduleTask({ kind: 'decision_timeout', dueAt: now + total, seq });
    for (const seat of pending) {
      if (!this.isBotControlled(seat)) continue;
      const delay = Math.min(lead + this.randomBotDelayMs(), botCap, total);
      this.scheduleTask({ kind: 'bot_think', dueAt: now + delay, seat, seq });
    }
  }

  private botView(seat: number): BotView {
    const g = this.game!;
    return {
      seat,
      hand: g.hands[seat]!.slice(),
      melds: g.melds[seat]!.map((m) => ({ ...m })),
      discards: [
        g.discards[0].slice(),
        g.discards[1].slice(),
        g.discards[2].slice(),
        g.discards[3].slice(),
      ],
      allMelds: [
        g.melds[0].map((m) => ({ ...m })),
        g.melds[1].map((m) => ({ ...m })),
        g.melds[2].map((m) => ({ ...m })),
        g.melds[3].map((m) => ({ ...m })),
      ],
      options: g.availableActions(seat),
      claimTile: g.lastDiscard?.tile,
      hasClaim: g.lastDiscard !== null,
    };
  }

  private isPendingSeat(seat: number): boolean {
    if (!this.game) return false;
    return this.game.pendingSeats().includes(seat);
  }

  private onBotThink(seat: number, seq: number): void {
    if (
      this.phase !== 'playing' ||
      !this.game ||
      this.game.phase === 'ended' ||
      this.decisionSeq !== seq
    ) {
      return;
    }
    if (!this.isBotControlled(seat) || !this.isPendingSeat(seat)) return;
    this.executeAutomatic(seat, this.agentFor(seat));
  }

  private executeAutomatic(seat: number, agent: BotAgent): void {
    if (!this.game || this.phase !== 'playing') return;
    const view = this.botView(seat);
    const act = agent.decide(view);
    try {
      this.game.apply(seat, act);
    } catch {
      const fb = fallbackAction(view.hand, view.options);
      try {
        this.game.apply(seat, fb);
      } catch {
        return;
      }
    }
    this.commitAfterApply();
    this.bump();
    this.broadcastState();
  }

  private onDecisionTimeout(seq: number): void {
    if (
      this.phase !== 'playing' ||
      !this.game ||
      this.game.phase === 'ended' ||
      this.decisionSeq !== seq
    ) {
      return;
    }
    if (this.game.phase === 'responding') {
      const pending = this.game.pendingSeats().slice();
      let changed = false;
      for (const seat of pending) {
        if (!this.isPendingSeat(seat)) continue;
        try {
          this.game.apply(seat, { kind: 'pass' });
          changed = true;
        } catch {
          // ignore
        }
      }
      if (changed) {
        this.commitAfterApply();
        this.bump();
        this.broadcastState();
      }
      return;
    }
    const seat = this.game.turn;
    const agent = this.isBotControlled(seat)
      ? this.agentFor(seat)
      : (this.autoAgents[seat] ??= this.newBotAgent('normal'));
    this.executeAutomatic(seat, agent);
  }

  private handleRoundEnd(): void {
    this.decisionSeq++;
    this.deadlineAt = 0;
    this.decisionTimeout = 0;
    this.pendingDealDelay = false;

    const res = this.game?.result;
    if (!res) return;

    const nowMs = this.now();
    for (let i = 0; i < 4; i++) {
      this.totals[i]! += res.scoreDeltas[i]!;
    }
    const endedAt = this.isoTime(nowMs);
    const view = newRoundResultView(res, this.totals, endedAt)!;
    this.roundResult = view;
    this.phase = 'round_end';

    if (this.match) {
      this.match.rounds.push(view);
      if (this.match.id > 0) {
        try {
          this.store.addRound({
            matchId: this.match.id,
            roundNo: res.roundNo,
            dealerSeat: res.dealerSeat,
            winnerSeat: res.winnerSeat,
            handType: res.handType,
            baseScore: res.fan,
            scoreDeltas: res.scoreDeltas,
            totals: this.totals,
            wallLeft: res.wallLeft,
            endedAt,
          });
        } catch {
          // Non-fatal persistence error; keep match running.
        }
      }
    }

    this.roundSeq++;
    this.scheduleTask({
      kind: 'next_round',
      dueAt: nowMs + this.cfg.resultDelayMs,
      seq: this.roundSeq,
    });
  }

  private startNextRound(): void {
    if (!this.roundResult) return;
    this.dealer = this.roundResult.isDraw
      ? this.roundResult.dealerSeat
      : this.roundResult.winnerSeat;
    const nextNo = this.match ? this.match.rounds.length + 1 : 1;
    this.startRound(nextNo, this.dealer);
    this.bump();
    this.broadcastState();
  }

  private liveTotals(): [number, number, number, number] {
    const t: [number, number, number, number] = [...this.totals];
    if (this.phase === 'playing' && this.game) {
      for (let i = 0; i < 4; i++) {
        t[i]! += this.game.scores[i]!;
      }
    }
    return t;
  }

  private buildSettlement(
    matchId: number,
    endedAt: string,
    endedBy: string,
    rounds: RoundResultView[],
    carryover: [number, number, number, number],
  ): SettlementView {
    const entries: RankingEntry[] = [];
    for (let i = 0; i < 4; i++) {
      const st = this.seats[i]!;
      const entry: RankingEntry = {
        rank: 0,
        seat: i,
        name: st.name,
        isBot: st.kind === 'bot',
        score: this.totals[i]!,
      };
      if (st.kind === 'bot') entry.botLevel = st.botLevel;
      entries.push(entry);
    }
    entries.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.seat - b.seat));
    entries.forEach((e, idx) => {
      e.rank = idx + 1;
    });
    return {
      matchId,
      endedAt,
      endedBy,
      ranking: entries,
      rounds,
      carryover,
    };
  }

  // ---- Snapshot projection (security boundary) ----

  snapshot(seat: number): Snapshot {
    const nowMs = this.now();
    const active = this.phase === 'playing' || this.phase === 'round_end';

    const seatViews = [0, 1, 2, 3].map((i): SeatView => {
      const st = this.seats[i]!;
      const sv: SeatView = {
        seat: i,
        kind: st.kind,
        connected: false,
        takeover: false,
        isHost: i === this.hostSeat,
      };
      if (st.kind === 'human') {
        sv.name = st.name;
        sv.connected = st.connected;
        sv.takeover = st.takeover && active;
        if (active && !st.connected && !st.takeover && st.disconnectedAt > 0) {
          sv.takeoverAt = st.disconnectedAt + this.cfg.takeoverAfterMs;
        }
      } else if (st.kind === 'bot') {
        sv.name = st.name;
        sv.connected = true;
        sv.botLevel = st.botLevel;
      }
      return sv;
    }) as [SeatView, SeatView, SeatView, SeatView];

    const playerViews = [0, 1, 2, 3].map(
      (i): PlayerView => ({
        seat: i,
        handCount: 0,
        melds: [],
        discards: [],
      }),
    ) as [PlayerView, PlayerView, PlayerView, PlayerView];

    const snap: Snapshot = {
      code: this.code,
      phase: this.phase,
      version: this.version,
      hostSeat: this.hostSeat,
      seats: seatViews,
      matchId: this.match ? this.match.id : 0,
      roundNo: this.roundNo,
      dealerSeat: -1,
      totals: this.liveTotals(),
      players: playerViews,
      self: {
        seat,
        hand: [],
        drawnTile: null,
        melds: [],
        options: [],
        deadlineAt: 0,
        timeoutMs: 0,
      },
      turnSeat: -1,
      turnPhase: '',
      wallLeft: 0,
      lastDiscard: null,
      roundResult: null,
      settlement: null,
      lastEvent: null,
      serverNow: nowMs,
    };

    if (active && this.game) {
      const g = this.game;
      snap.dealerSeat = g.dealer;
      snap.wallLeft = g.wall.remaining();
      if (this.phase === 'playing') {
        snap.turnSeat = g.turn;
        snap.turnPhase = g.turnPhase();
      }
      for (let i = 0; i < 4; i++) {
        const p = snap.players[i]!;
        p.handCount = g.handCount(i);
        p.melds = meldViews(g.melds[i]!);
        p.discards = g.discards[i]!.slice();
      }
      snap.self.hand = g.handTiles(seat);
      snap.self.melds = meldViews(g.melds[seat]!);

      if (this.phase === 'playing') {
        // Security boundary: only reveal drawnTile to the seat whose turn it actually is.
        if (seat === g.turn && g.hasDrawn && g.drawnTile >= 0) {
          snap.self.drawnTile = g.drawnTile;
        }
        const opts = g.availableActions(seat);
        if (opts.length > 0) {
          snap.self.options = opts;
          snap.self.deadlineAt = this.deadlineAt;
          snap.self.timeoutMs = this.decisionTimeout;
        }
        if (g.lastDiscard) {
          snap.lastDiscard = { seat: g.lastDiscard.seat, tile: g.lastDiscard.tile };
        }
        snap.lastEvent = sanitizeEvent(this.lastEvent);
      } else {
        snap.roundResult = this.roundResult;
        snap.lastEvent = sanitizeEvent(this.lastEvent);
      }
    }

    if (this.phase === 'settled') {
      snap.settlement = this.settlement;
    }
    return snap;
  }

  // ---- Message delivery ----

  private sendError(seat: number, requestId: string, code: string, message: string): void {
    const connId = this.seats[seat]?.connId;
    if (!connId) return;
    const msg: ErrorMessage = {
      type: 'error',
      code,
      message,
      version: this.version,
    };
    if (requestId) msg.requestId = requestId;
    if (!this.transport.send(connId, msg)) {
      this.transport.close(connId);
    }
  }

  private sendStateAck(seat: number, requestId: string): void {
    const connId = this.seats[seat]?.connId;
    if (!connId) return;
    const msg: StateMessage = {
      type: 'state',
      version: this.version,
      snapshot: this.snapshot(seat),
    };
    if (requestId) msg.requestId = requestId;
    if (!this.transport.send(connId, msg)) {
      this.transport.close(connId);
    }
  }

  private broadcastState(): void {
    for (let seat = 0; seat < 4; seat++) {
      const st = this.seats[seat]!;
      if (st.kind !== 'human' || !st.connId) continue;
      const msg: StateMessage = {
        type: 'state',
        version: this.version,
        snapshot: this.snapshot(seat),
      };
      if (!this.transport.send(st.connId, msg)) {
        this.transport.close(st.connId);
      }
    }
  }

  private broadcastRaw(msg: ServerMessage): void {
    for (let seat = 0; seat < 4; seat++) {
      const st = this.seats[seat]!;
      if (st.kind !== 'human' || !st.connId) continue;
      if (!this.transport.send(st.connId, msg)) {
        this.transport.close(st.connId);
      }
    }
  }
}
