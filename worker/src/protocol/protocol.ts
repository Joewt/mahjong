import type { GameEvent, Option, RoundResult } from '../game/game';
import type { Meld } from '../rules/meld';

export type RoomPhase = 'lobby' | 'playing' | 'round_end' | 'settled';
export type SeatKind = 'empty' | 'human' | 'bot';
export type BotLevel = 'easy' | 'normal' | 'hard';

export const ERR = {
  ROOM_NOT_FOUND: 'ROOM_NOT_FOUND',
  ROOM_LOCKED: 'ROOM_LOCKED',
  ROOM_FULL: 'ROOM_FULL',
  INVALID_NAME: 'INVALID_NAME',
  NAME_REQUIRED: 'NAME_REQUIRED',
  NOT_HOST: 'NOT_HOST',
  BAD_REQUEST: 'BAD_REQUEST',
  INVALID_ACTION: 'INVALID_ACTION',
  STALE_ACTION: 'STALE_ACTION',
  NOT_YOUR_TURN: 'NOT_YOUR_TURN',
  TILE_NOT_IN_HAND: 'TILE_NOT_IN_HAND',
  CANNOT_WIN: 'CANNOT_WIN',
  CANNOT_PENG: 'CANNOT_PENG',
  CANNOT_GANG: 'CANNOT_GANG',
  WALL_EMPTY: 'WALL_EMPTY',
  PHRASE_COOLDOWN: 'PHRASE_COOLDOWN',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export interface PhraseView {
  id: string;
  text: string;
  emoji: string;
}

export const PHRASES: readonly PhraseView[] = [
  { id: 'speed_up', text: '快点啦', emoji: '⚡' },
  { id: 'nice', text: '打得好', emoji: '👍' },
  { id: 'haha', text: '哈哈哈', emoji: '😂' },
  { id: 'sorry', text: '不好意思', emoji: '🙏' },
  { id: 'think', text: '让我想想', emoji: '🤔' },
  { id: 'lucky', text: '好运来', emoji: '🍀' },
];

export function phraseById(id: string): PhraseView | undefined {
  return PHRASES.find((p) => p.id === id);
}

export interface MeldView {
  kind: 'peng' | 'ming_gang' | 'an_gang' | 'bu_gang';
  tile: number;
  from: number;
}

export function meldViews(melds: readonly Meld[]): MeldView[] {
  return melds.map((m) => ({ kind: m.kind, tile: m.tile, from: m.from }));
}

export interface SeatView {
  seat: number;
  kind: SeatKind;
  name?: string;
  connected: boolean;
  takeover: boolean;
  botLevel?: string;
  isHost: boolean;
  takeoverAt?: number;
}

export interface PlayerView {
  seat: number;
  handCount: number;
  melds: MeldView[];
  discards: number[];
}

export interface SelfView {
  seat: number;
  hand: number[];
  drawnTile: number | null;
  melds: MeldView[];
  options: Option[];
  deadlineAt: number;
  timeoutMs: number;
}

export interface DiscardView {
  seat: number;
  tile: number;
}

export interface RoundResultView {
  roundNo: number;
  dealerSeat: number;
  winnerSeat: number;
  isDraw: boolean;
  handType: string;
  handName: string;
  fan: number;
  scoreDeltas: [number, number, number, number];
  totals: [number, number, number, number];
  wallLeft: number;
  winningHand?: number[];
  winningMelds?: MeldView[];
  endedAt?: string;
}

export function newRoundResultView(
  res: RoundResult | null,
  totals: [number, number, number, number],
  endedAt: string,
): RoundResultView | null {
  if (!res) return null;
  const isDraw = res.winnerSeat < 0;
  const v: RoundResultView = {
    roundNo: res.roundNo,
    dealerSeat: res.dealerSeat,
    winnerSeat: res.winnerSeat,
    isDraw,
    handType: res.handType,
    handName: res.handName,
    fan: res.fan,
    scoreDeltas: [...res.scoreDeltas] as [number, number, number, number],
    totals: [...totals] as [number, number, number, number],
    wallLeft: res.wallLeft,
    endedAt,
  };
  if (!isDraw) {
    v.winningHand = res.winningHand ? res.winningHand.slice() : [];
    v.winningMelds = res.winningMelds ? meldViews(res.winningMelds) : [];
  }
  return v;
}

export interface RankingEntry {
  rank: number;
  seat: number;
  name: string;
  isBot: boolean;
  botLevel?: string;
  score: number;
}

export interface SettlementView {
  matchId: number;
  endedAt: string;
  endedBy: string;
  ranking: RankingEntry[];
  rounds: RoundResultView[];
  carryover: [number, number, number, number];
}

export interface EventView {
  type: string;
  seat: number;
  tile?: number;
}

export function sanitizeEvent(ev: GameEvent | null): EventView | null {
  if (!ev) return null;
  const out: EventView = { type: ev.type, seat: ev.seat };
  if (
    ev.tile !== undefined &&
    ev.type !== 'draw' &&
    ev.type !== 'round_start' &&
    ev.type !== 'self_draw'
  ) {
    out.tile = ev.tile;
  }
  return out;
}

export interface Snapshot {
  code: string;
  phase: RoomPhase;
  version: number;
  hostSeat: number;
  seats: [SeatView, SeatView, SeatView, SeatView];
  matchId: number;
  roundNo: number;
  dealerSeat: number;
  totals: [number, number, number, number];
  players: [PlayerView, PlayerView, PlayerView, PlayerView];
  self: SelfView;
  turnSeat: number;
  turnPhase: 'acting' | 'responding' | '';
  wallLeft: number;
  lastDiscard: DiscardView | null;
  roundResult: RoundResultView | null;
  settlement: SettlementView | null;
  lastEvent: EventView | null;
  serverNow: number;
}

export interface ClientMessage {
  type: string;
  requestId?: string;
  code?: string;
  name?: string;
  token?: string;
  action?: string;
  tile?: number;
  seat?: number;
  level?: string;
  id?: string;
}

export interface WelcomeMessage {
  type: 'welcome';
  version: number;
  token: string;
  seat: number;
  snapshot: Snapshot;
}

export interface StateMessage {
  type: 'state';
  version: number;
  snapshot: Snapshot;
  requestId?: string;
}

export interface ErrorMessage {
  type: 'error';
  code: string;
  message: string;
  requestId?: string;
  version: number;
}

export interface PhraseMessage {
  type: 'phrase';
  version: number;
  seat: number;
  phraseId: string;
  text: string;
  emoji: string;
  at: number;
}

export interface ClosedMessage {
  type: 'closed';
  code: string;
  message: string;
}

export interface NoticeMessage {
  type: 'notice';
  text: string;
  at: number;
}

export type ServerMessage =
  | WelcomeMessage
  | StateMessage
  | ErrorMessage
  | PhraseMessage
  | ClosedMessage
  | NoticeMessage;

export interface PublicConfigResponse {
  announcement: string;
  announcementEnabled: boolean;
  turnstileEnabled: boolean;
  maintenanceMode: boolean;
  maintenanceMessage: string;
  turnstileSiteKey?: string;
}

export interface CreateRoomRequest {
  name?: string;
  token?: string;
  turnstileToken?: string;
}

export interface CreateRoomResponse {
  code: string;
  token: string;
  seat: number;
}

export interface RoomPreview {
  exists: boolean;
  phase: RoomPhase | '';
  locked: boolean;
  humanCount: number;
  hostName?: string;
}

export interface HistoryPlayer {
  seat: number;
  name: string;
  isBot: boolean;
  botLevel?: string;
  finalScore: number;
  isMe: boolean;
}

export interface MatchHistory {
  id: number;
  roomCode: string;
  startedAt: string;
  endedAt?: string;
  endedBy?: string;
  status: 'in_progress' | 'finished';
  mySeat: number | null;
  players: HistoryPlayer[];
  rounds: RoundResultView[];
  finalScores: [number, number, number, number];
  carryover: [number, number, number, number];
}

export interface HistoryResponse {
  room: string;
  matches: MatchHistory[];
}
