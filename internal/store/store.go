// Package store persists completed rounds and finished matches in SQLite
// using the pure-Go modernc.org/sqlite driver (WAL, single writer).
package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"mahjong/internal/protocol"
	"mahjong/internal/rules"

	_ "modernc.org/sqlite"
)

// PlayerSeed is one seat committed when a match starts.
type PlayerSeed struct {
	Seat      int
	Name      string
	IsBot     bool
	BotLevel  string
	TokenHash string
}

// MatchStart describes a newly started match.
type MatchStart struct {
	RoomCode  string
	StartedAt time.Time
	Players   [4]PlayerSeed
}

// RoundRecord is one completed round to persist.
type RoundRecord struct {
	MatchID     int64
	RoundNo     int
	DealerSeat  int
	WinnerSeat  int // -1 for a draw, stored as NULL
	HandType    string
	BaseScore   int
	ScoreDeltas [4]int
	Totals      [4]int // cumulative match totals after this round
	WallLeft    int
	EndedAt     time.Time
}

// Store is the persistence boundary used by rooms and the HTTP API.
type Store interface {
	CreateMatch(ctx context.Context, start MatchStart) (int64, error)
	AddRound(ctx context.Context, rec RoundRecord) error
	EndMatch(ctx context.Context, matchID int64, endedAt time.Time, endedBy string, finalScores [4]int) error
	HistoryByRoom(ctx context.Context, roomCode, tokenHash string) ([]protocol.MatchHistory, error)
	Close() error
}

// SQLite is a Store backed by a single-connection SQLite database.
type SQLite struct {
	db *sql.DB
}

var _ Store = (*SQLite)(nil)

// Open opens (creating if needed) the SQLite database at path, enables WAL
// and foreign keys, and applies migrations. Use ":memory:" for an ephemeral
// database.
func Open(path string) (*SQLite, error) {
	if path == "" {
		return nil, errors.New("store: empty database path")
	}
	dsn := path
	if path != ":memory:" {
		if dir := filepath.Dir(path); dir != "." && dir != "" {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return nil, fmt.Errorf("store: create data dir: %w", err)
			}
		}
		dsn = "file:" + path
	}
	sep := "?"
	if containsQuestion(dsn) {
		sep = "&"
	}
	dsn += sep + "_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)&_pragma=synchronous(NORMAL)"

	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("store: open: %w", err)
	}
	// A single connection serialises all writes and is plenty for one room
	// server; WAL still lets readers proceed independently if more are added.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	s := &SQLite{db: db}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("store: ping: %w", err)
	}
	if err := s.migrate(ctx); err != nil {
		_ = db.Close()
		return nil, err
	}
	return s, nil
}

func containsQuestion(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] == '?' {
			return true
		}
	}
	return false
}

// Close closes the database.
func (s *SQLite) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}

// DB exposes the underlying handle for diagnostics/tests.
func (s *SQLite) DB() *sql.DB { return s.db }

// migrations are applied in order inside transactions and recorded in
// schema_migrations.
var migrations = []string{
	`CREATE TABLE matches (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		room_code TEXT NOT NULL,
		started_at TEXT NOT NULL,
		ended_at TEXT,
		ended_by TEXT,
		status TEXT NOT NULL
	);
	CREATE INDEX idx_matches_room_code ON matches(room_code, id DESC);

	CREATE TABLE match_players (
		match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
		seat INTEGER NOT NULL,
		name TEXT NOT NULL,
		is_bot INTEGER NOT NULL DEFAULT 0,
		bot_level TEXT NOT NULL DEFAULT '',
		token_hash TEXT NOT NULL DEFAULT '',
		final_score INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (match_id, seat)
	);
	CREATE INDEX idx_match_players_token ON match_players(token_hash);

	CREATE TABLE rounds (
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
	CREATE INDEX idx_rounds_match ON rounds(match_id, round_no);`,
}

func (s *SQLite) migrate(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (
		version INTEGER PRIMARY KEY,
		applied_at TEXT NOT NULL
	)`); err != nil {
		return fmt.Errorf("store: create migrations table: %w", err)
	}
	applied := map[int]bool{}
	rows, err := s.db.QueryContext(ctx, `SELECT version FROM schema_migrations`)
	if err != nil {
		return fmt.Errorf("store: read migrations: %w", err)
	}
	for rows.Next() {
		var v int
		if err := rows.Scan(&v); err != nil {
			rows.Close()
			return err
		}
		applied[v] = true
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	for i, stmt := range migrations {
		version := i + 1
		if applied[version] {
			continue
		}
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return fmt.Errorf("store: begin migration %d: %w", version, err)
		}
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("store: migration %d: %w", version, err)
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO schema_migrations(version, applied_at) VALUES(?, ?)`, version, time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("store: record migration %d: %w", version, err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("store: commit migration %d: %w", version, err)
		}
	}
	return nil
}

func formatTime(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339Nano)
}

// CreateMatch inserts the match and its four players, returning the new ID.
func (s *SQLite) CreateMatch(ctx context.Context, start MatchStart) (int64, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("store: create match: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx,
		`INSERT INTO matches(room_code, started_at, status) VALUES(?, ?, 'in_progress')`,
		start.RoomCode, formatTime(start.StartedAt))
	if err != nil {
		return 0, fmt.Errorf("store: insert match: %w", err)
	}
	matchID, err := res.LastInsertId()
	if err != nil {
		return 0, err
	}
	for _, p := range start.Players {
		if p.Seat < 0 || p.Seat > 3 {
			return 0, fmt.Errorf("store: invalid seat %d", p.Seat)
		}
		_, err := tx.ExecContext(ctx,
			`INSERT INTO match_players(match_id, seat, name, is_bot, bot_level, token_hash, final_score) VALUES(?, ?, ?, ?, ?, ?, 0)`,
			matchID, p.Seat, p.Name, boolInt(p.IsBot), p.BotLevel, p.TokenHash)
		if err != nil {
			return 0, fmt.Errorf("store: insert match player seat %d: %w", p.Seat, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("store: commit match: %w", err)
	}
	return matchID, nil
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// AddRound inserts a completed round and updates every player's running
// cumulative score in the same transaction.
func (s *SQLite) AddRound(ctx context.Context, rec RoundRecord) error {
	deltas, err := json.Marshal(rec.ScoreDeltas)
	if err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("store: add round: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var winner any
	if rec.WinnerSeat >= 0 {
		winner = rec.WinnerSeat
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO rounds(match_id, round_no, dealer_seat, winner_seat, hand_type, base_score, score_deltas, wall_left, ended_at)
		 VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.MatchID, rec.RoundNo, rec.DealerSeat, winner, rec.HandType, rec.BaseScore, string(deltas), rec.WallLeft, formatTime(rec.EndedAt)); err != nil {
		return fmt.Errorf("store: insert round: %w", err)
	}
	for seat := 0; seat < 4; seat++ {
		if _, err := tx.ExecContext(ctx, `UPDATE match_players SET final_score = ? WHERE match_id = ? AND seat = ?`, rec.Totals[seat], rec.MatchID, seat); err != nil {
			return fmt.Errorf("store: update running score: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("store: commit round: %w", err)
	}
	return nil
}

// EndMatch marks the match finished and writes final scores and who ended it.
func (s *SQLite) EndMatch(ctx context.Context, matchID int64, endedAt time.Time, endedBy string, finalScores [4]int) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("store: end match: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx,
		`UPDATE matches SET ended_at = ?, ended_by = ?, status = 'finished' WHERE id = ?`,
		formatTime(endedAt), endedBy, matchID); err != nil {
		return fmt.Errorf("store: finish match: %w", err)
	}
	for seat := 0; seat < 4; seat++ {
		if _, err := tx.ExecContext(ctx, `UPDATE match_players SET final_score = ? WHERE match_id = ? AND seat = ?`, finalScores[seat], matchID, seat); err != nil {
			return fmt.Errorf("store: update final score: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("store: commit end match: %w", err)
	}
	return nil
}

// HistoryByRoom returns all matches for a room code, newest first, with
// players and completed rounds. tokenHash, when non-empty, marks the matching
// human seat as "me"; hashes are never returned to callers.
func (s *SQLite) HistoryByRoom(ctx context.Context, roomCode, tokenHash string) ([]protocol.MatchHistory, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT id, room_code, started_at, COALESCE(ended_at,''), COALESCE(ended_by,''), status
		 FROM matches WHERE room_code = ? ORDER BY id DESC`, roomCode)
	if err != nil {
		return nil, fmt.Errorf("store: query matches: %w", err)
	}
	defer rows.Close()

	type matchRow struct {
		id                     int64
		code, started, endedAt string
		endedBy, status        string
	}
	var list []matchRow
	for rows.Next() {
		var m matchRow
		if err := rows.Scan(&m.id, &m.code, &m.started, &m.endedAt, &m.endedBy, &m.status); err != nil {
			return nil, err
		}
		list = append(list, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	out := make([]protocol.MatchHistory, 0, len(list))
	for _, m := range list {
		h := protocol.MatchHistory{
			ID:        m.id,
			RoomCode:  m.code,
			StartedAt: m.started,
			EndedAt:   m.endedAt,
			EndedBy:   m.endedBy,
			Status:    m.status,
			Players:   []protocol.HistoryPlayer{},
			Rounds:    []protocol.RoundResultView{},
		}
		prows, err := s.db.QueryContext(ctx,
			`SELECT seat, name, is_bot, bot_level, token_hash, final_score FROM match_players WHERE match_id = ? ORDER BY seat`, m.id)
		if err != nil {
			return nil, fmt.Errorf("store: query players: %w", err)
		}
		for prows.Next() {
			var (
				p          protocol.HistoryPlayer
				isBot      int
				hash       string
				finalScore int
			)
			if err := prows.Scan(&p.Seat, &p.Name, &isBot, &p.BotLevel, &hash, &finalScore); err != nil {
				prows.Close()
				return nil, err
			}
			p.IsBot = isBot != 0
			p.FinalScore = finalScore
			if tokenHash != "" && !p.IsBot && hash == tokenHash {
				p.IsMe = true
				if h.MySeat == nil {
					seat := p.Seat
					h.MySeat = &seat
				}
			}
			if p.Seat >= 0 && p.Seat < 4 {
				h.FinalScores[p.Seat] = finalScore
			}
			h.Players = append(h.Players, p)
		}
		if err := prows.Err(); err != nil {
			prows.Close()
			return nil, err
		}
		prows.Close()

		rrows, err := s.db.QueryContext(ctx,
			`SELECT round_no, dealer_seat, winner_seat, hand_type, base_score, score_deltas, wall_left, ended_at
			 FROM rounds WHERE match_id = ? ORDER BY round_no`, m.id)
		if err != nil {
			return nil, fmt.Errorf("store: query rounds: %w", err)
		}
		var running [4]int
		for rrows.Next() {
			var (
				r          protocol.RoundResultView
				winner     sql.NullInt64
				deltasJSON string
			)
			if err := rrows.Scan(&r.RoundNo, &r.DealerSeat, &winner, &r.HandType, &r.Fan, &deltasJSON, &r.WallLeft, &r.EndedAt); err != nil {
				rrows.Close()
				return nil, err
			}
			if winner.Valid {
				r.WinnerSeat = int(winner.Int64)
				r.IsDraw = false
			} else {
				r.WinnerSeat = -1
				r.IsDraw = true
			}
			if err := json.Unmarshal([]byte(deltasJSON), &r.ScoreDeltas); err != nil {
				rrows.Close()
				return nil, fmt.Errorf("store: decode score deltas: %w", err)
			}
			if r.HandType != "" {
				info := rules.Info(rules.HandType(r.HandType))
				r.HandName = info.Name
			}
			for seat := 0; seat < 4; seat++ {
				running[seat] += r.ScoreDeltas[seat]
			}
			r.Totals = running
			h.Rounds = append(h.Rounds, r)
		}
		if err := rrows.Err(); err != nil {
			rrows.Close()
			return nil, err
		}
		rrows.Close()
		for seat := 0; seat < 4; seat++ {
			h.Carryover[seat] = h.FinalScores[seat] - running[seat]
		}
		out = append(out, h)
	}
	return out, nil
}
