// Wire types mirroring internal/protocol. Keep field names exactly in sync
// with the Go JSON tags.

export type Tile = number; // 0..33

export type ActionKind =
  | 'discard'
  | 'self_draw'
  | 'angang'
  | 'bugang'
  | 'peng'
  | 'minggang'
  | 'pass';

export type BotLevel = 'easy' | 'normal' | 'hard';

export type RoomPhase = 'lobby' | 'playing' | 'round_end' | 'settled';

export interface Option {
  kind: ActionKind;
  tile?: number;
}

export interface MeldView {
  kind: 'peng' | 'ming_gang' | 'an_gang' | 'bu_gang';
  tile: number;
  from: number;
}

export interface SeatView {
  seat: number;
  kind: 'empty' | 'human' | 'bot';
  name?: string;
  connected: boolean;
  takeover: boolean;
  botLevel?: BotLevel | string;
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
  winnerSeat: number; // -1 = draw (荒庄)
  isDraw: boolean;
  handType: string;
  handName: string;
  fan: number;
  scoreDeltas: number[];
  totals: number[];
  wallLeft: number;
  winningHand?: number[];
  winningMelds?: MeldView[];
  endedAt?: string;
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
  carryover: number[];
}

export interface EventView {
  type: string;
  seat: number;
  tile?: number;
}

export interface Snapshot {
  code: string;
  phase: RoomPhase;
  version: number;
  hostSeat: number;
  seats: SeatView[];
  matchId: number;
  roundNo: number;
  dealerSeat: number;
  totals: number[];
  players: PlayerView[];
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

// ---- client -> server ----

export type ClientMessage =
  | { type: 'join'; code: string; token?: string; name?: string }
  | { type: 'action'; requestId?: string; action: ActionKind; tile?: number }
  | { type: 'start' | 'end_match' | 'again'; requestId?: string }
  | { type: 'add_bot'; requestId?: string; seat: number; level?: BotLevel }
  | { type: 'remove_bot' | 'set_bot_level'; requestId?: string; seat: number; level?: BotLevel }
  | { type: 'phrase'; requestId?: string; id: string }
  | { type: 'leave' };

// ---- server -> client ----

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
  turnstileEnabled?: boolean;
  maintenanceMode: boolean;
  maintenanceMessage: string;
  turnstileSiteKey?: string;
}

export interface PhraseView {
  id: string;
  text: string;
  emoji: string;
}

// ---- HTTP API ----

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
  finalScores: number[];
  carryover: number[];
}

export interface HistoryResponse {
  room: string;
  matches: MatchHistory[];
}

export interface ApiError {
  code: string;
  message: string;
}

export type HandPhase = 'acting' | 'responding';
