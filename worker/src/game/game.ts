import {
  COPIES_PER_KIND,
  NUM_TILE_KINDS,
  type Tile,
  emptyCounts,
  expandCounts,
  isValidTile,
} from '../core/tile';
import { type SerializedWall, Wall } from '../core/wall';
import { type Meld } from '../rules/meld';
import { type HandType, evaluateWin, isWinningHand } from '../rules/win';

export type GamePhase = 'acting' | 'responding' | 'ended';

export type ActionKind =
  | 'discard'
  | 'self_draw'
  | 'angang'
  | 'bugang'
  | 'peng'
  | 'minggang'
  | 'pass';

export interface Action {
  kind: ActionKind;
  tile?: Tile;
}

export interface Option {
  kind: ActionKind;
  tile?: Tile;
}

export interface Discard {
  seat: number;
  tile: Tile;
}

export interface GameEvent {
  type: string;
  seat: number;
  tile?: Tile;
}

export interface RoundResult {
  roundNo: number;
  dealerSeat: number;
  winnerSeat: number; // -1 for draw (荒庄)
  handType: HandType | '';
  handName: string;
  fan: number;
  scoreDeltas: [number, number, number, number];
  wallLeft: number;
  winningHand?: Tile[];
  winningMelds?: Meld[];
}

export type GameErrorCode =
  | 'ROUND_OVER'
  | 'WRONG_PHASE'
  | 'NOT_YOUR_TURN'
  | 'NOT_ELIGIBLE'
  | 'INVALID_ACTION'
  | 'TILE_NOT_IN_HAND'
  | 'CANNOT_WIN'
  | 'CANNOT_PENG'
  | 'CANNOT_GANG'
  | 'WALL_EMPTY';

export class GameError extends Error {
  readonly code: GameErrorCode;

  constructor(code: GameErrorCode, message: string) {
    super(message);
    this.name = 'GameError';
    this.code = code;
  }
}

export function isStaleGameError(err: unknown): boolean {
  if (!(err instanceof GameError)) return false;
  return (
    err.code === 'ROUND_OVER' ||
    err.code === 'WRONG_PHASE' ||
    err.code === 'NOT_YOUR_TURN' ||
    err.code === 'NOT_ELIGIBLE'
  );
}

interface ClaimFlags {
  peng: boolean;
  gang: boolean;
}

export interface SerializedGameState {
  roundNo: number;
  dealer: number;
  turn: number;
  phase: GamePhase;
  wall: SerializedWall;
  hands: [number[], number[], number[], number[]];
  melds: [Meld[], Meld[], Meld[], Meld[]];
  discards: [Tile[], Tile[], Tile[], Tile[]];
  drawnTile: number;
  hasDrawn: boolean;
  lastDiscard: Discard | null;
  scores: [number, number, number, number];
  result: RoundResult | null;
  lastEvent: GameEvent | null;
  claims: [ClaimFlags, ClaimFlags, ClaimFlags, ClaimFlags];
  responded: [boolean, boolean, boolean, boolean];
}

export class GameState {
  roundNo: number;
  dealer: number;
  turn: number;
  phase: GamePhase;
  wall: Wall;
  hands: [number[], number[], number[], number[]];
  melds: [Meld[], Meld[], Meld[], Meld[]];
  discards: [Tile[], Tile[], Tile[], Tile[]];
  drawnTile: number; // -1 if none
  hasDrawn: boolean;
  lastDiscard: Discard | null;
  scores: [number, number, number, number];
  result: RoundResult | null;
  lastEvent: GameEvent | null;
  private claims: [ClaimFlags, ClaimFlags, ClaimFlags, ClaimFlags];
  private responded: [boolean, boolean, boolean, boolean];

  private constructor(init: {
    roundNo: number;
    dealer: number;
    turn: number;
    phase: GamePhase;
    wall: Wall;
    hands: [number[], number[], number[], number[]];
    melds: [Meld[], Meld[], Meld[], Meld[]];
    discards: [Tile[], Tile[], Tile[], Tile[]];
    drawnTile: number;
    hasDrawn: boolean;
    lastDiscard: Discard | null;
    scores: [number, number, number, number];
    result: RoundResult | null;
    lastEvent: GameEvent | null;
    claims: [ClaimFlags, ClaimFlags, ClaimFlags, ClaimFlags];
    responded: [boolean, boolean, boolean, boolean];
  }) {
    this.roundNo = init.roundNo;
    this.dealer = init.dealer;
    this.turn = init.turn;
    this.phase = init.phase;
    this.wall = init.wall;
    this.hands = init.hands;
    this.melds = init.melds;
    this.discards = init.discards;
    this.drawnTile = init.drawnTile;
    this.hasDrawn = init.hasDrawn;
    this.lastDiscard = init.lastDiscard;
    this.scores = init.scores;
    this.result = init.result;
    this.lastEvent = init.lastEvent;
    this.claims = init.claims;
    this.responded = init.responded;
  }

  static newRound(wall: Wall, dealer: number, roundNo: number): { state: GameState; events: GameEvent[] } {
    if (dealer < 0 || dealer > 3) {
      throw new Error('game: dealer must be 0..3');
    }
    if (roundNo < 1) {
      throw new Error('game: round number must be >= 1');
    }
    if (wall.remaining() < 53) {
      throw new Error('game: wall needs at least 53 tiles');
    }

    const hands: [number[], number[], number[], number[]] = [
      emptyCounts(),
      emptyCounts(),
      emptyCounts(),
      emptyCounts(),
    ];

    for (let round = 0; round < 13; round++) {
      for (let seat = 0; seat < 4; seat++) {
        const t = wall.drawFront();
        if (t === null) throw new Error('game: wall exhausted while dealing');
        hands[seat]![t]!++;
      }
    }
    const opening = wall.drawFront();
    if (opening === null) throw new Error('game: wall exhausted on dealer draw');
    hands[dealer]![opening]!++;

    const events: GameEvent[] = [
      { type: 'round_start', seat: dealer },
      { type: 'draw', seat: dealer, tile: opening },
    ];

    const state = new GameState({
      roundNo,
      dealer,
      turn: dealer,
      phase: 'acting',
      wall,
      hands,
      melds: [[], [], [], []],
      discards: [[], [], [], []],
      drawnTile: opening,
      hasDrawn: true,
      lastDiscard: null,
      scores: [0, 0, 0, 0],
      result: null,
      lastEvent: events[events.length - 1]!,
      claims: [
        { peng: false, gang: false },
        { peng: false, gang: false },
        { peng: false, gang: false },
        { peng: false, gang: false },
      ],
      responded: [false, false, false, false],
    });

    return { state, events };
  }

  serialize(): SerializedGameState {
    return {
      roundNo: this.roundNo,
      dealer: this.dealer,
      turn: this.turn,
      phase: this.phase,
      wall: this.wall.serialize(),
      hands: [
        this.hands[0].slice(),
        this.hands[1].slice(),
        this.hands[2].slice(),
        this.hands[3].slice(),
      ],
      melds: [
        this.melds[0].map((m) => ({ ...m })),
        this.melds[1].map((m) => ({ ...m })),
        this.melds[2].map((m) => ({ ...m })),
        this.melds[3].map((m) => ({ ...m })),
      ],
      discards: [
        this.discards[0].slice(),
        this.discards[1].slice(),
        this.discards[2].slice(),
        this.discards[3].slice(),
      ],
      drawnTile: this.drawnTile,
      hasDrawn: this.hasDrawn,
      lastDiscard: this.lastDiscard ? { ...this.lastDiscard } : null,
      scores: [...this.scores] as [number, number, number, number],
      result: this.result
        ? {
            ...this.result,
            scoreDeltas: [...this.result.scoreDeltas] as [number, number, number, number],
            winningHand: this.result.winningHand?.slice(),
            winningMelds: this.result.winningMelds?.map((m) => ({ ...m })),
          }
        : null,
      lastEvent: this.lastEvent ? { ...this.lastEvent } : null,
      claims: [
        { ...this.claims[0] },
        { ...this.claims[1] },
        { ...this.claims[2] },
        { ...this.claims[3] },
      ],
      responded: [...this.responded] as [boolean, boolean, boolean, boolean],
    };
  }

  static deserialize(data: SerializedGameState): GameState {
    return new GameState({
      roundNo: data.roundNo,
      dealer: data.dealer,
      turn: data.turn,
      phase: data.phase,
      wall: Wall.deserialize(data.wall),
      hands: [
        data.hands[0].slice(),
        data.hands[1].slice(),
        data.hands[2].slice(),
        data.hands[3].slice(),
      ],
      melds: [
        data.melds[0].map((m) => ({ ...m })),
        data.melds[1].map((m) => ({ ...m })),
        data.melds[2].map((m) => ({ ...m })),
        data.melds[3].map((m) => ({ ...m })),
      ],
      discards: [
        data.discards[0].slice(),
        data.discards[1].slice(),
        data.discards[2].slice(),
        data.discards[3].slice(),
      ],
      drawnTile: data.drawnTile,
      hasDrawn: data.hasDrawn,
      lastDiscard: data.lastDiscard ? { ...data.lastDiscard } : null,
      scores: [...data.scores] as [number, number, number, number],
      result: data.result
        ? {
            ...data.result,
            scoreDeltas: [...data.result.scoreDeltas] as [number, number, number, number],
            winningHand: data.result.winningHand?.slice(),
            winningMelds: data.result.winningMelds?.map((m) => ({ ...m })),
          }
        : null,
      lastEvent: data.lastEvent ? { ...data.lastEvent } : null,
      claims: [
        { ...data.claims[0] },
        { ...data.claims[1] },
        { ...data.claims[2] },
        { ...data.claims[3] },
      ],
      responded: [...data.responded] as [boolean, boolean, boolean, boolean],
    });
  }

  availableActions(seat: number): Option[] {
    if (seat < 0 || seat > 3 || this.phase === 'ended') return [];
    if (this.phase === 'acting') {
      if (seat !== this.turn) return [];
      const opts: Option[] = [];
      if (this.hasDrawn) {
        if (isWinningHand(this.hands[seat]!, this.melds[seat]!)) {
          opts.push({ kind: 'self_draw' });
        }
        if (this.wall.remaining() > 0) {
          for (let t = 0; t < NUM_TILE_KINDS; t++) {
            if (this.hands[seat]![t] === COPIES_PER_KIND) {
              opts.push({ kind: 'angang', tile: t });
            }
          }
          for (const m of this.melds[seat]!) {
            if (m.kind === 'peng' && this.hands[seat]![m.tile]! > 0) {
              opts.push({ kind: 'bugang', tile: m.tile });
            }
          }
        }
      }
      opts.push({ kind: 'discard' });
      return opts;
    }

    if (this.phase === 'responding') {
      if (!this.isPendingResponder(seat) || !this.lastDiscard) return [];
      const tile = this.lastDiscard.tile;
      const opts: Option[] = [];
      if (this.claims[seat]!.peng) {
        opts.push({ kind: 'peng' });
      }
      if (this.claims[seat]!.gang && this.wall.remaining() > 0) {
        opts.push({ kind: 'minggang', tile });
      }
      opts.push({ kind: 'pass' });
      return opts;
    }

    return [];
  }

  private isPendingResponder(seat: number): boolean {
    if (
      this.phase !== 'responding' ||
      seat < 0 ||
      seat > 3 ||
      !this.lastDiscard ||
      seat === this.lastDiscard.seat
    ) {
      return false;
    }
    if (this.responded[seat]) return false;
    return this.claims[seat]!.peng || this.claims[seat]!.gang;
  }

  pendingSeats(): number[] {
    if (this.phase === 'ended') return [];
    if (this.phase === 'acting') return [this.turn];
    const out: number[] = [];
    for (let seat = 0; seat < 4; seat++) {
      if (this.isPendingResponder(seat)) out.push(seat);
    }
    return out;
  }

  handCount(seat: number): number {
    let n = 0;
    const h = this.hands[seat]!;
    for (let t = 0; t < NUM_TILE_KINDS; t++) {
      n += h[t]!;
    }
    return n;
  }

  handTiles(seat: number): Tile[] {
    return expandCounts(this.hands[seat]!);
  }

  turnPhase(): 'acting' | 'responding' | '' {
    return this.phase === 'ended' ? '' : this.phase;
  }

  apply(seat: number, action: Action): GameEvent[] {
    if (seat < 0 || seat > 3) {
      throw new GameError('INVALID_ACTION', 'invalid seat');
    }
    if (this.phase === 'ended') {
      throw new GameError('ROUND_OVER', 'round is over');
    }
    switch (action.kind) {
      case 'discard':
        return this.applyDiscard(seat, action.tile ?? -1);
      case 'self_draw':
        return this.applySelfDraw(seat);
      case 'angang':
        return this.applyAnGang(seat, action.tile ?? -1);
      case 'bugang':
        return this.applyBuGang(seat, action.tile ?? -1);
      case 'peng':
        return this.applyPeng(seat);
      case 'minggang':
        return this.applyMingGang(seat);
      case 'pass':
        return this.applyPass(seat);
      default:
        throw new GameError('INVALID_ACTION', 'invalid action');
    }
  }

  private setLastEvent(events: GameEvent[]): GameEvent[] {
    if (events.length > 0) {
      this.lastEvent = { ...events[events.length - 1]! };
    }
    return events;
  }

  private applyDiscard(seat: number, tile: Tile): GameEvent[] {
    if (this.phase !== 'acting') {
      throw new GameError('WRONG_PHASE', 'action is not allowed in this phase');
    }
    if (seat !== this.turn) {
      throw new GameError('NOT_YOUR_TURN', 'not your turn');
    }
    if (!isValidTile(tile) || this.hands[seat]![tile] === 0) {
      throw new GameError('TILE_NOT_IN_HAND', 'tile is not in hand');
    }

    this.hands[seat]![tile]!--;
    this.discards[seat]!.push(tile);
    this.drawnTile = -1;
    this.hasDrawn = false;
    this.lastDiscard = { seat, tile };
    const ev: GameEvent[] = [{ type: 'discard', seat, tile }];

    if (this.wall.remaining() === 0) {
      return this.endDraw([...ev, { type: 'draw_round', seat: -1 }]);
    }

    let any = false;
    for (let p = 0; p < 4; p++) {
      this.claims[p] = { peng: false, gang: false };
      this.responded[p] = false;
      if (p === seat) continue;
      const cnt = this.hands[p]![tile]!;
      if (cnt >= 2) {
        this.claims[p]!.peng = true;
        any = true;
      }
      if (cnt >= 3 && this.wall.remaining() > 0) {
        this.claims[p]!.gang = true;
        any = true;
      }
    }
    if (any) {
      this.phase = 'responding';
      return this.setLastEvent(ev);
    }

    this.lastDiscard = null;
    const drawEvents = this.drawFor((seat + 1) % 4);
    return this.setLastEvent([...ev, ...drawEvents]);
  }

  private applySelfDraw(seat: number): GameEvent[] {
    if (this.phase !== 'acting') {
      throw new GameError('WRONG_PHASE', 'action is not allowed in this phase');
    }
    if (seat !== this.turn) {
      throw new GameError('NOT_YOUR_TURN', 'not your turn');
    }
    if (!this.hasDrawn) {
      throw new GameError('CANNOT_WIN', 'hand is not a winning hand');
    }
    const res = evaluateWin(this.hands[seat]!, this.melds[seat]!);
    if (!res) {
      throw new GameError('CANNOT_WIN', 'hand is not a winning hand');
    }

    for (let p = 0; p < 4; p++) {
      if (p === seat) {
        this.scores[p]! += 3 * res.fan;
      } else {
        this.scores[p]! -= res.fan;
      }
    }

    this.result = {
      roundNo: this.roundNo,
      dealerSeat: this.dealer,
      winnerSeat: seat,
      handType: res.type,
      handName: res.name,
      fan: res.fan,
      scoreDeltas: [...this.scores] as [number, number, number, number],
      wallLeft: this.wall.remaining(),
      winningHand: this.handTiles(seat),
      winningMelds: this.melds[seat]!.map((m) => ({ ...m })),
    };
    this.phase = 'ended';
    this.lastDiscard = null;
    this.clearClaims();
    this.drawnTile = -1;
    this.hasDrawn = false;
    return this.setLastEvent([{ type: 'self_draw', seat }]);
  }

  private applyAnGang(seat: number, tile: Tile): GameEvent[] {
    if (this.phase !== 'acting') {
      throw new GameError('WRONG_PHASE', 'action is not allowed in this phase');
    }
    if (seat !== this.turn) {
      throw new GameError('NOT_YOUR_TURN', 'not your turn');
    }
    if (!this.hasDrawn) {
      throw new GameError('WRONG_PHASE', 'action is not allowed in this phase');
    }
    if (!isValidTile(tile) || this.hands[seat]![tile] !== COPIES_PER_KIND) {
      throw new GameError('CANNOT_GANG', 'cannot kong this tile');
    }
    if (this.wall.remaining() === 0) {
      throw new GameError('WALL_EMPTY', 'wall is empty');
    }
    const replacement = this.wall.drawBack();
    if (replacement === null) {
      throw new GameError('WALL_EMPTY', 'wall is empty');
    }

    this.hands[seat]![tile]! -= 4;
    this.melds[seat]!.push({ kind: 'an_gang', tile, from: -1 });
    for (let p = 0; p < 4; p++) {
      if (p === seat) this.scores[p]! += 6;
      else this.scores[p]! -= 2;
    }
    this.hands[seat]![replacement]!++;
    this.drawnTile = replacement;
    this.hasDrawn = true;
    return this.setLastEvent([{ type: 'angang', seat, tile }]);
  }

  private applyBuGang(seat: number, tile: Tile): GameEvent[] {
    if (this.phase !== 'acting') {
      throw new GameError('WRONG_PHASE', 'action is not allowed in this phase');
    }
    if (seat !== this.turn) {
      throw new GameError('NOT_YOUR_TURN', 'not your turn');
    }
    if (!this.hasDrawn) {
      throw new GameError('WRONG_PHASE', 'action is not allowed in this phase');
    }
    if (!isValidTile(tile) || this.hands[seat]![tile] === 0) {
      throw new GameError('CANNOT_GANG', 'cannot kong this tile');
    }
    const meldIdx = this.melds[seat]!.findIndex((m) => m.kind === 'peng' && m.tile === tile);
    if (meldIdx < 0) {
      throw new GameError('CANNOT_GANG', 'cannot kong this tile');
    }
    if (this.wall.remaining() === 0) {
      throw new GameError('WALL_EMPTY', 'wall is empty');
    }
    const replacement = this.wall.drawBack();
    if (replacement === null) {
      throw new GameError('WALL_EMPTY', 'wall is empty');
    }

    this.hands[seat]![tile]!--;
    this.melds[seat]![meldIdx]!.kind = 'bu_gang';
    for (let p = 0; p < 4; p++) {
      if (p === seat) this.scores[p]! += 3;
      else this.scores[p]! -= 1;
    }
    this.hands[seat]![replacement]!++;
    this.drawnTile = replacement;
    this.hasDrawn = true;
    return this.setLastEvent([{ type: 'bugang', seat, tile }]);
  }

  private applyPeng(seat: number): GameEvent[] {
    if (this.phase !== 'responding') {
      throw new GameError('WRONG_PHASE', 'action is not allowed in this phase');
    }
    if (!this.isPendingResponder(seat) || !this.claims[seat]!.peng || !this.lastDiscard) {
      throw new GameError('NOT_ELIGIBLE', 'not eligible to respond');
    }
    const discarder = this.lastDiscard.seat;
    const tile = this.lastDiscard.tile;
    if (this.hands[seat]![tile]! < 2) {
      throw new GameError('CANNOT_PENG', 'cannot peng this tile');
    }

    this.hands[seat]![tile]! -= 2;
    this.popLastDiscard(discarder, tile);
    this.melds[seat]!.push({ kind: 'peng', tile, from: discarder });
    this.turn = seat;
    this.phase = 'acting';
    this.hasDrawn = false;
    this.drawnTile = -1;
    this.lastDiscard = null;
    this.clearClaims();
    return this.setLastEvent([{ type: 'peng', seat, tile }]);
  }

  private applyMingGang(seat: number): GameEvent[] {
    if (this.phase !== 'responding') {
      throw new GameError('WRONG_PHASE', 'action is not allowed in this phase');
    }
    if (!this.isPendingResponder(seat) || !this.claims[seat]!.gang || !this.lastDiscard) {
      throw new GameError('NOT_ELIGIBLE', 'not eligible to respond');
    }
    if (this.wall.remaining() === 0) {
      throw new GameError('WALL_EMPTY', 'wall is empty');
    }
    const discarder = this.lastDiscard.seat;
    const tile = this.lastDiscard.tile;
    if (this.hands[seat]![tile]! < 3) {
      throw new GameError('CANNOT_GANG', 'cannot kong this tile');
    }
    const replacement = this.wall.drawBack();
    if (replacement === null) {
      throw new GameError('WALL_EMPTY', 'wall is empty');
    }

    this.hands[seat]![tile]! -= 3;
    this.popLastDiscard(discarder, tile);
    this.melds[seat]!.push({ kind: 'ming_gang', tile, from: discarder });
    this.scores[seat]! += 1;
    this.scores[discarder]! -= 1;
    this.hands[seat]![replacement]!++;
    this.turn = seat;
    this.phase = 'acting';
    this.hasDrawn = true;
    this.drawnTile = replacement;
    this.lastDiscard = null;
    this.clearClaims();
    return this.setLastEvent([{ type: 'minggang', seat, tile }]);
  }

  private applyPass(seat: number): GameEvent[] {
    if (this.phase !== 'responding') {
      throw new GameError('WRONG_PHASE', 'action is not allowed in this phase');
    }
    if (!this.isPendingResponder(seat) || !this.lastDiscard) {
      throw new GameError('NOT_ELIGIBLE', 'not eligible to respond');
    }
    this.responded[seat] = true;
    if (this.pendingSeats().length > 0) {
      return [];
    }
    const discarder = this.lastDiscard.seat;
    this.clearClaims();
    this.lastDiscard = null;
    return this.drawFor((discarder + 1) % 4);
  }

  private clearClaims(): void {
    for (let i = 0; i < 4; i++) {
      this.claims[i] = { peng: false, gang: false };
      this.responded[i] = false;
    }
  }

  private popLastDiscard(discarder: number, tile: Tile): void {
    const river = this.discards[discarder]!;
    if (river.length > 0 && river[river.length - 1] === tile) {
      river.pop();
    }
  }

  private drawFor(seat: number): GameEvent[] {
    const t = this.wall.drawFront();
    if (t === null) {
      return this.endDraw([{ type: 'draw_round', seat: -1 }]);
    }
    this.hands[seat]![t]!++;
    this.turn = seat;
    this.phase = 'acting';
    this.drawnTile = t;
    this.hasDrawn = true;
    const ev: GameEvent[] = [{ type: 'draw', seat, tile: t }];
    this.lastEvent = { ...ev[0]! };
    return ev;
  }

  private endDraw(events: GameEvent[]): GameEvent[] {
    this.result = {
      roundNo: this.roundNo,
      dealerSeat: this.dealer,
      winnerSeat: -1,
      handType: '',
      handName: '',
      fan: 0,
      scoreDeltas: [...this.scores] as [number, number, number, number],
      wallLeft: this.wall.remaining(),
    };
    this.phase = 'ended';
    this.lastDiscard = null;
    this.drawnTile = -1;
    this.hasDrawn = false;
    this.clearClaims();
    const out = events.length > 0 ? events : [{ type: 'draw_round', seat: -1 }];
    this.lastEvent = { ...out[out.length - 1]! };
    return out;
  }
}
