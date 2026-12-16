import type { HistoryPlayer, MatchHistory, RoundResultView } from '../protocol/protocol';
import { handInfo } from '../rules/win';

export interface PlayerSeed {
  seat: number;
  name: string;
  isBot: boolean;
  botLevel: string;
  tokenHash: string;
}

export interface MatchStart {
  roomCode: string;
  startedAt: string;
  players: [PlayerSeed, PlayerSeed, PlayerSeed, PlayerSeed];
}

export interface RoundRecord {
  matchId: number;
  roundNo: number;
  dealerSeat: number;
  winnerSeat: number; // -1 for draw
  handType: string;
  baseScore: number;
  scoreDeltas: [number, number, number, number];
  totals: [number, number, number, number];
  wallLeft: number;
  endedAt: string;
}

export interface LatestMatchSummary {
  id: number;
  roomCode: string;
  startedAt: string;
  endedAt?: string;
  endedBy?: string;
  status: 'in_progress' | 'finished';
  roundCount: number;
  players: HistoryPlayer[];
  finalScores: [number, number, number, number];
}

export interface RoomStore {
  createMatch(start: MatchStart): number;
  addRound(rec: RoundRecord): void;
  endMatch(
    matchId: number,
    endedAt: string,
    endedBy: string,
    finalScores: [number, number, number, number],
  ): void;
  historyByRoom(roomCode: string, tokenHash: string): MatchHistory[];
  latestMatchSummary(roomCode: string): LatestMatchSummary | null;
  loadRoomStateJson(): string | null;
  saveRoomStateJson(json: string): void;
  deleteRoomStateJson(): void;
}

/**
 * Durable Object SQLite-backed persistence. All operations are synchronous and
 * atomic inside a Durable Object turn (no awaits between writes).
 */
export class DurableSqlRoomStore implements RoomStore {
  private readonly sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.sql = sql;
    this.initSchema();
  }

  private initSchema(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS room_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        state_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS matches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room_code TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        ended_by TEXT,
        status TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_matches_room_code ON matches(room_code, id DESC);

      CREATE TABLE IF NOT EXISTS match_players (
        match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        seat INTEGER NOT NULL,
        name TEXT NOT NULL,
        is_bot INTEGER NOT NULL DEFAULT 0,
        bot_level TEXT NOT NULL DEFAULT '',
        token_hash TEXT NOT NULL DEFAULT '',
        final_score INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (match_id, seat)
      );
      CREATE INDEX IF NOT EXISTS idx_match_players_token ON match_players(token_hash);

      CREATE TABLE IF NOT EXISTS rounds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        round_no INTEGER NOT NULL,
        dealer_seat INTEGER NOT NULL,
        winner_seat INTEGER,
        hand_type TEXT NOT NULL DEFAULT '',
        base_score INTEGER NOT NULL DEFAULT 0,
        score_deltas TEXT NOT NULL,
        wall_left INTEGER NOT NULL,
        ended_at TEXT NOT NULL,
        UNIQUE(match_id, round_no)
      );
      CREATE INDEX IF NOT EXISTS idx_rounds_match ON rounds(match_id, round_no);
    `);
  }

  loadRoomStateJson(): string | null {
    const rows = this.sql
      .exec<{ state_json: string }>('SELECT state_json FROM room_state WHERE id = 1')
      .toArray();
    return rows.length > 0 ? rows[0]!.state_json : null;
  }

  saveRoomStateJson(json: string): void {
    this.sql.exec(
      'INSERT INTO room_state(id, state_json) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET state_json = excluded.state_json',
      json,
    );
  }

  deleteRoomStateJson(): void {
    this.sql.exec('DELETE FROM room_state WHERE id = 1');
  }

  createMatch(start: MatchStart): number {
    const res = this.sql
      .exec<{ id: number }>(
        `INSERT INTO matches(room_code, started_at, status) VALUES(?, ?, 'in_progress') RETURNING id`,
        start.roomCode,
        start.startedAt,
      )
      .one();
    const matchId = Number(res.id);
    for (const p of start.players) {
      if (p.seat < 0 || p.seat > 3) {
        throw new Error(`store: invalid seat ${p.seat}`);
      }
      this.sql.exec(
        `INSERT INTO match_players(match_id, seat, name, is_bot, bot_level, token_hash, final_score)
         VALUES(?, ?, ?, ?, ?, ?, 0)`,
        matchId,
        p.seat,
        p.name,
        p.isBot ? 1 : 0,
        p.botLevel,
        p.tokenHash,
      );
    }
    return matchId;
  }

  addRound(rec: RoundRecord): void {
    const winner = rec.winnerSeat >= 0 ? rec.winnerSeat : null;
    this.sql.exec(
      `INSERT INTO rounds(match_id, round_no, dealer_seat, winner_seat, hand_type, base_score, score_deltas, wall_left, ended_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      rec.matchId,
      rec.roundNo,
      rec.dealerSeat,
      winner,
      rec.handType,
      rec.baseScore,
      JSON.stringify(rec.scoreDeltas),
      rec.wallLeft,
      rec.endedAt,
    );
    for (let seat = 0; seat < 4; seat++) {
      this.sql.exec(
        `UPDATE match_players SET final_score = ? WHERE match_id = ? AND seat = ?`,
        rec.totals[seat]!,
        rec.matchId,
        seat,
      );
    }
  }

  endMatch(
    matchId: number,
    endedAt: string,
    endedBy: string,
    finalScores: [number, number, number, number],
  ): void {
    this.sql.exec(
      `UPDATE matches SET ended_at = ?, ended_by = ?, status = 'finished' WHERE id = ?`,
      endedAt,
      endedBy,
      matchId,
    );
    for (let seat = 0; seat < 4; seat++) {
      this.sql.exec(
        `UPDATE match_players SET final_score = ? WHERE match_id = ? AND seat = ?`,
        finalScores[seat]!,
        matchId,
        seat,
      );
    }
  }

  historyByRoom(roomCode: string, tokenHash: string): MatchHistory[] {
    const matchRows = this.sql
      .exec<{
        id: number;
        room_code: string;
        started_at: string;
        ended_at: string;
        ended_by: string;
        status: string;
      }>(
        `SELECT id, room_code, started_at, COALESCE(ended_at, '') AS ended_at,
                COALESCE(ended_by, '') AS ended_by, status
         FROM matches WHERE room_code = ? ORDER BY id DESC`,
        roomCode,
      )
      .toArray();

    const out: MatchHistory[] = [];
    for (const m of matchRows) {
      const matchId = Number(m.id);
      const finalScores: [number, number, number, number] = [0, 0, 0, 0];
      let mySeat: number | null = null;
      const players: HistoryPlayer[] = [];

      const playerRows = this.sql
        .exec<{
          seat: number;
          name: string;
          is_bot: number;
          bot_level: string;
          token_hash: string;
          final_score: number;
        }>(
          `SELECT seat, name, is_bot, bot_level, token_hash, final_score
           FROM match_players WHERE match_id = ? ORDER BY seat`,
          matchId,
        )
        .toArray();

      for (const pr of playerRows) {
        const seat = Number(pr.seat);
        const isBot = Number(pr.is_bot) !== 0;
        const finalScore = Number(pr.final_score);
        const isMe = Boolean(tokenHash && !isBot && pr.token_hash === tokenHash);
        if (isMe && mySeat === null) mySeat = seat;
        if (seat >= 0 && seat < 4) finalScores[seat] = finalScore;
        const hp: HistoryPlayer = {
          seat,
          name: pr.name,
          isBot,
          finalScore,
          isMe,
        };
        if (pr.bot_level) hp.botLevel = pr.bot_level;
        players.push(hp);
      }

      const roundRows = this.sql
        .exec<{
          round_no: number;
          dealer_seat: number;
          winner_seat: number | null;
          hand_type: string;
          base_score: number;
          score_deltas: string;
          wall_left: number;
          ended_at: string;
        }>(
          `SELECT round_no, dealer_seat, winner_seat, hand_type, base_score,
                  score_deltas, wall_left, ended_at
           FROM rounds WHERE match_id = ? ORDER BY round_no`,
          matchId,
        )
        .toArray();

      const rounds: RoundResultView[] = [];
      const running: [number, number, number, number] = [0, 0, 0, 0];
      for (const rr of roundRows) {
        const deltas = JSON.parse(rr.score_deltas) as [number, number, number, number];
        const isDraw = rr.winner_seat === null || rr.winner_seat === undefined;
        const winnerSeat = isDraw ? -1 : Number(rr.winner_seat);
        for (let s = 0; s < 4; s++) {
          running[s]! += deltas[s]!;
        }
        const info = rr.hand_type ? handInfo(rr.hand_type) : undefined;
        rounds.push({
          roundNo: Number(rr.round_no),
          dealerSeat: Number(rr.dealer_seat),
          winnerSeat,
          isDraw,
          handType: rr.hand_type,
          handName: info ? info.name : '',
          fan: Number(rr.base_score),
          scoreDeltas: deltas,
          totals: [...running] as [number, number, number, number],
          wallLeft: Number(rr.wall_left),
          endedAt: rr.ended_at,
        });
      }

      const carryover: [number, number, number, number] = [
        finalScores[0] - running[0],
        finalScores[1] - running[1],
        finalScores[2] - running[2],
        finalScores[3] - running[3],
      ];

      const item: MatchHistory = {
        id: matchId,
        roomCode: m.room_code,
        startedAt: m.started_at,
        status: m.status === 'finished' ? 'finished' : 'in_progress',
        mySeat,
        players,
        rounds,
        finalScores,
        carryover,
      };
      if (m.ended_at) item.endedAt = m.ended_at;
      if (m.ended_by) item.endedBy = m.ended_by;
      out.push(item);
    }

    return out;
  }

  latestMatchSummary(roomCode: string): LatestMatchSummary | null {
    const matchRows = this.sql
      .exec<{
        id: number;
        room_code: string;
        started_at: string;
        ended_at: string;
        ended_by: string;
        status: string;
      }>(
        `SELECT id, room_code, started_at, COALESCE(ended_at, '') AS ended_at,
                COALESCE(ended_by, '') AS ended_by, status
         FROM matches WHERE room_code = ? ORDER BY id DESC LIMIT 1`,
        roomCode,
      )
      .toArray();
    if (matchRows.length === 0) return null;

    const m = matchRows[0]!;
    const matchId = Number(m.id);
    const countRow = this.sql
      .exec<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM rounds WHERE match_id = ?', matchId)
      .one();

    const finalScores: [number, number, number, number] = [0, 0, 0, 0];
    const players: HistoryPlayer[] = [];
    const playerRows = this.sql
      .exec<{
        seat: number;
        name: string;
        is_bot: number;
        bot_level: string;
        final_score: number;
      }>(
        `SELECT seat, name, is_bot, bot_level, final_score
         FROM match_players WHERE match_id = ? ORDER BY seat`,
        matchId,
      )
      .toArray();

    for (const pr of playerRows) {
      const seat = Number(pr.seat);
      const finalScore = Number(pr.final_score);
      if (seat >= 0 && seat < 4) finalScores[seat] = finalScore;
      const hp: HistoryPlayer = {
        seat,
        name: pr.name,
        isBot: Number(pr.is_bot) !== 0,
        finalScore,
        isMe: false,
      };
      if (pr.bot_level) hp.botLevel = pr.bot_level;
      players.push(hp);
    }

    const summary: LatestMatchSummary = {
      id: matchId,
      roomCode: m.room_code,
      startedAt: m.started_at,
      status: m.status === 'finished' ? 'finished' : 'in_progress',
      roundCount: Number(countRow.cnt) || 0,
      players,
      finalScores,
    };
    if (m.ended_at) summary.endedAt = m.ended_at;
    if (m.ended_by) summary.endedBy = m.ended_by;
    return summary;
  }
}

/** In-memory RoomStore implementation for fast unit tests. */
export class MemoryRoomStore implements RoomStore {
  private roomJson: string | null = null;
  private nextMatchId = 1;
  private matches: Array<{
    id: number;
    roomCode: string;
    startedAt: string;
    endedAt: string;
    endedBy: string;
    status: 'in_progress' | 'finished';
    players: Array<PlayerSeed & { finalScore: number }>;
    rounds: RoundRecord[];
  }> = [];

  loadRoomStateJson(): string | null {
    return this.roomJson;
  }

  saveRoomStateJson(json: string): void {
    this.roomJson = json;
  }

  deleteRoomStateJson(): void {
    this.roomJson = null;
  }

  createMatch(start: MatchStart): number {
    const id = this.nextMatchId++;
    this.matches.push({
      id,
      roomCode: start.roomCode,
      startedAt: start.startedAt,
      endedAt: '',
      endedBy: '',
      status: 'in_progress',
      players: start.players.map((p) => ({ ...p, finalScore: 0 })),
      rounds: [],
    });
    return id;
  }

  addRound(rec: RoundRecord): void {
    const m = this.matches.find((x) => x.id === rec.matchId);
    if (!m) return;
    m.rounds.push({
      ...rec,
      scoreDeltas: [...rec.scoreDeltas] as [number, number, number, number],
      totals: [...rec.totals] as [number, number, number, number],
    });
    for (let s = 0; s < 4; s++) {
      const p = m.players.find((x) => x.seat === s);
      if (p) p.finalScore = rec.totals[s]!;
    }
  }

  endMatch(
    matchId: number,
    endedAt: string,
    endedBy: string,
    finalScores: [number, number, number, number],
  ): void {
    const m = this.matches.find((x) => x.id === matchId);
    if (!m) return;
    m.endedAt = endedAt;
    m.endedBy = endedBy;
    m.status = 'finished';
    for (let s = 0; s < 4; s++) {
      const p = m.players.find((x) => x.seat === s);
      if (p) p.finalScore = finalScores[s]!;
    }
  }

  historyByRoom(roomCode: string, tokenHash: string): MatchHistory[] {
    const list = this.matches.filter((m) => m.roomCode === roomCode).sort((a, b) => b.id - a.id);
    return list.map((m) => {
      const finalScores: [number, number, number, number] = [0, 0, 0, 0];
      let mySeat: number | null = null;
      const players: HistoryPlayer[] = m.players
        .slice()
        .sort((a, b) => a.seat - b.seat)
        .map((p) => {
          const isMe = Boolean(tokenHash && !p.isBot && p.tokenHash === tokenHash);
          if (isMe && mySeat === null) mySeat = p.seat;
          finalScores[p.seat] = p.finalScore;
          const hp: HistoryPlayer = {
            seat: p.seat,
            name: p.name,
            isBot: p.isBot,
            finalScore: p.finalScore,
            isMe,
          };
          if (p.botLevel) hp.botLevel = p.botLevel;
          return hp;
        });

      const running: [number, number, number, number] = [0, 0, 0, 0];
      const rounds: RoundResultView[] = m.rounds
        .slice()
        .sort((a, b) => a.roundNo - b.roundNo)
        .map((r) => {
          for (let s = 0; s < 4; s++) running[s]! += r.scoreDeltas[s]!;
          const info = r.handType ? handInfo(r.handType) : undefined;
          return {
            roundNo: r.roundNo,
            dealerSeat: r.dealerSeat,
            winnerSeat: r.winnerSeat,
            isDraw: r.winnerSeat < 0,
            handType: r.handType,
            handName: info ? info.name : '',
            fan: r.baseScore,
            scoreDeltas: [...r.scoreDeltas] as [number, number, number, number],
            totals: [...running] as [number, number, number, number],
            wallLeft: r.wallLeft,
            endedAt: r.endedAt,
          };
        });

      const carryover: [number, number, number, number] = [
        finalScores[0] - running[0],
        finalScores[1] - running[1],
        finalScores[2] - running[2],
        finalScores[3] - running[3],
      ];

      const item: MatchHistory = {
        id: m.id,
        roomCode: m.roomCode,
        startedAt: m.startedAt,
        status: m.status,
        mySeat,
        players,
        rounds,
        finalScores,
        carryover,
      };
      if (m.endedAt) item.endedAt = m.endedAt;
      if (m.endedBy) item.endedBy = m.endedBy;
      return item;
    });
  }

  latestMatchSummary(roomCode: string): LatestMatchSummary | null {
    const list = this.matches.filter((m) => m.roomCode === roomCode).sort((a, b) => b.id - a.id);
    const m = list[0];
    if (!m) return null;
    const finalScores: [number, number, number, number] = [0, 0, 0, 0];
    const players: HistoryPlayer[] = m.players
      .slice()
      .sort((a, b) => a.seat - b.seat)
      .map((p) => {
        finalScores[p.seat] = p.finalScore;
        const hp: HistoryPlayer = {
          seat: p.seat,
          name: p.name,
          isBot: p.isBot,
          finalScore: p.finalScore,
          isMe: false,
        };
        if (p.botLevel) hp.botLevel = p.botLevel;
        return hp;
      });
    const summary: LatestMatchSummary = {
      id: m.id,
      roomCode: m.roomCode,
      startedAt: m.startedAt,
      status: m.status,
      roundCount: m.rounds.length,
      players,
      finalScores,
    };
    if (m.endedAt) summary.endedAt = m.endedAt;
    if (m.endedBy) summary.endedBy = m.endedBy;
    return summary;
  }
}
