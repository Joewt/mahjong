package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"path/filepath"
	"testing"
	"time"

	"mahjong/internal/protocol"
)

func hashToken(tok string) string {
	h := sha256.Sum256([]byte(tok))
	return hex.EncodeToString(h[:])
}

func testStart(room string, at time.Time, token string) MatchStart {
	return MatchStart{
		RoomCode:  room,
		StartedAt: at,
		Players: [4]PlayerSeed{
			{Seat: 0, Name: "小明", TokenHash: hashToken(token)},
			{Seat: 1, Name: "机器人·普通", IsBot: true, BotLevel: "normal"},
			{Seat: 2, Name: "小红", TokenHash: hashToken("other-token")},
			{Seat: 3, Name: "机器人·高手", IsBot: true, BotLevel: "hard"},
		},
	}
}

func TestOpenMigrateAndWAL(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(filepath.Join(dir, "mahjong.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	var journal string
	if err := s.DB().QueryRow(`PRAGMA journal_mode`).Scan(&journal); err != nil {
		t.Fatal(err)
	}
	if journal != "wal" {
		t.Fatalf("journal_mode = %q, want wal", journal)
	}
	var fk int
	if err := s.DB().QueryRow(`PRAGMA foreign_keys`).Scan(&fk); err != nil {
		t.Fatal(err)
	}
	if fk != 1 {
		t.Fatalf("foreign_keys = %d, want 1", fk)
	}
	var versions int
	if err := s.DB().QueryRow(`SELECT COUNT(*) FROM schema_migrations`).Scan(&versions); err != nil {
		t.Fatal(err)
	}
	if versions != len(migrations) {
		t.Fatalf("migrations recorded = %d, want %d", versions, len(migrations))
	}
	for _, table := range []string{"matches", "match_players", "rounds"} {
		var name string
		if err := s.DB().QueryRow(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, table).Scan(&name); err != nil {
			t.Errorf("table %s missing: %v", table, err)
		}
	}
}

func TestOpenReusesExistingDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "reuse.db")
	s1, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	id, err := s1.CreateMatch(context.Background(), testStart("ABC234", time.Now(), "tok"))
	if err != nil {
		t.Fatal(err)
	}
	if err := s1.Close(); err != nil {
		t.Fatal(err)
	}
	s2, err := Open(path)
	if err != nil {
		t.Fatalf("reopen migrated database: %v", err)
	}
	defer s2.Close()
	matches, err := s2.HistoryByRoom(context.Background(), "ABC234", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(matches) != 1 || matches[0].ID != id {
		t.Fatalf("matches after reopen = %+v", matches)
	}
}

func TestMatchRoundHistoryLifecycle(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "lifecycle.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ctx := context.Background()
	t0 := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	id, err := s.CreateMatch(ctx, testStart("ABC234", t0, "tok-A"))
	if err != nil {
		t.Fatal(err)
	}
	if id <= 0 {
		t.Fatalf("match id = %d", id)
	}

	// Round 1: seat 0 self-draws 清一色 2 fan plus an immediate concealed kong
	// from earlier (deltas include kongs; the engine guarantees zero-sum).
	r1 := RoundRecord{
		MatchID: id, RoundNo: 1, DealerSeat: 0, WinnerSeat: 0,
		HandType: "qing_yi_se", BaseScore: 2,
		ScoreDeltas: [4]int{8, -4, 0, -4}, Totals: [4]int{8, -4, 0, -4},
		WallLeft: 31, EndedAt: t0.Add(time.Minute),
	}
	if err := s.AddRound(ctx, r1); err != nil {
		t.Fatal(err)
	}
	// Running scores must already be updated in match_players.
	var running int
	if err := s.DB().QueryRow(`SELECT final_score FROM match_players WHERE match_id=? AND seat=0`, id).Scan(&running); err != nil {
		t.Fatal(err)
	}
	if running != 8 {
		t.Fatalf("running score = %d, want 8", running)
	}
	// Duplicate round number rejected by UNIQUE(match_id, round_no).
	if err := s.AddRound(ctx, r1); err == nil {
		t.Fatal("duplicate round number should fail")
	}

	// Round 2: exhaustive draw (winner_seat NULL), dealer stays seat 0.
	r2 := RoundRecord{
		MatchID: id, RoundNo: 2, DealerSeat: 0, WinnerSeat: -1,
		HandType: "", BaseScore: 0,
		ScoreDeltas: [4]int{2, -2, 0, 0}, Totals: [4]int{10, -6, 0, -4},
		WallLeft: 0, EndedAt: t0.Add(2 * time.Minute),
	}
	if err := s.AddRound(ctx, r2); err != nil {
		t.Fatal(err)
	}
	// Round 3: seat 2 wins 大七对 4.
	r3 := RoundRecord{
		MatchID: id, RoundNo: 3, DealerSeat: 0, WinnerSeat: 2,
		HandType: "da_qi_dui", BaseScore: 4,
		ScoreDeltas: [4]int{-4, -4, 12, -4}, Totals: [4]int{6, -10, 12, -8},
		WallLeft: 40, EndedAt: t0.Add(3 * time.Minute),
	}
	if err := s.AddRound(ctx, r3); err != nil {
		t.Fatal(err)
	}

	// Before finishing, history shows an in-progress match with completed rounds.
	pre, err := s.HistoryByRoom(ctx, "ABC234", hashToken("tok-A"))
	if err != nil {
		t.Fatal(err)
	}
	if len(pre) != 1 || pre[0].Status != "in_progress" || pre[0].EndedAt != "" || len(pre[0].Rounds) != 3 {
		t.Fatalf("pre-finish history = %+v", pre)
	}
	if pre[0].MySeat == nil || *pre[0].MySeat != 0 {
		t.Fatalf("mySeat = %v, want 0", pre[0].MySeat)
	}

	final := [4]int{9, -12, 14, -11} // includes unfinished-round kong points not in rounds
	if err := s.EndMatch(ctx, id, t0.Add(4*time.Minute), "小明", final); err != nil {
		t.Fatal(err)
	}
	post, err := s.HistoryByRoom(ctx, "ABC234", hashToken("tok-A"))
	if err != nil {
		t.Fatal(err)
	}
	if len(post) != 1 {
		t.Fatalf("matches = %d", len(post))
	}
	m := post[0]
	if m.Status != "finished" || m.EndedBy != "小明" || m.EndedAt == "" {
		t.Fatalf("finish metadata = %+v", m)
	}
	if m.FinalScores != final {
		t.Fatalf("final scores = %v, want %v", m.FinalScores, final)
	}
	if len(m.Players) != 4 {
		t.Fatalf("players = %d", len(m.Players))
	}
	for i, p := range m.Players {
		if p.Seat != i {
			t.Errorf("player[%d].Seat = %d", i, p.Seat)
		}
		if i == 0 {
			if !p.IsMe || p.IsBot || p.Name != "小明" || p.FinalScore != final[0] {
				t.Errorf("seat 0 = %+v", p)
			}
		} else if i == 2 {
			if p.IsMe || p.IsBot || p.FinalScore != final[2] {
				t.Errorf("seat 2 = %+v", p)
			}
		} else if !p.IsBot || p.BotLevel == "" {
			t.Errorf("seat %d should be a bot: %+v", i, p)
		}
	}
	if len(m.Rounds) != 3 {
		t.Fatalf("rounds = %d", len(m.Rounds))
	}
	if m.Rounds[0].WinnerSeat != 0 || m.Rounds[0].IsDraw || m.Rounds[0].HandName != "清一色" || m.Rounds[0].Fan != 2 {
		t.Errorf("round 1 = %+v", m.Rounds[0])
	}
	if m.Rounds[0].Totals != ([4]int{8, -4, 0, -4}) {
		t.Errorf("round 1 totals = %v", m.Rounds[0].Totals)
	}
	if !m.Rounds[1].IsDraw || m.Rounds[1].WinnerSeat != -1 || m.Rounds[1].HandName != "" {
		t.Errorf("round 2 draw = %+v", m.Rounds[1])
	}
	if m.Rounds[2].HandName != "大七对" || m.Rounds[2].Fan != 4 || m.Rounds[2].DealerSeat != 0 || m.Rounds[2].Totals != ([4]int{6, -10, 12, -8}) {
		t.Errorf("round 3 = %+v", m.Rounds[2])
	}

	// A token that did not play in this match must not be marked as "me".
	other, err := s.HistoryByRoom(ctx, "ABC234", hashToken("stranger"))
	if err != nil {
		t.Fatal(err)
	}
	if other[0].MySeat != nil {
		t.Errorf("stranger mySeat = %v, want nil", other[0].MySeat)
	}
	for _, p := range other[0].Players {
		if p.IsMe {
			t.Errorf("stranger marked as me: %+v", p)
		}
	}
	// Without a token, nobody is "me".
	anon, err := s.HistoryByRoom(ctx, "ABC234", "")
	if err != nil {
		t.Fatal(err)
	}
	if anon[0].MySeat != nil {
		t.Errorf("anonymous mySeat = %v", anon[0].MySeat)
	}
	// Unknown room returns an empty, non-nil list.
	none, err := s.HistoryByRoom(ctx, "ZZZZZZ", "")
	if err != nil {
		t.Fatal(err)
	}
	if none == nil || len(none) != 0 {
		t.Fatalf("unknown room = %#v", none)
	}
}

func TestHistoryOrdersMatchesNewestFirstAndFiltersByRoom(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "order.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ctx := context.Background()
	t0 := time.Now()
	idA, _ := s.CreateMatch(ctx, testStart("ROOM22", t0, "t"))
	idB, _ := s.CreateMatch(ctx, testStart("OTHER2", t0, "t"))
	idC, _ := s.CreateMatch(ctx, testStart("ROOM22", t0.Add(time.Minute), "t"))
	got, err := s.HistoryByRoom(ctx, "ROOM22", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].ID != idC || got[1].ID != idA {
		t.Fatalf("order = %+v, want [%d, %d]", got, idC, idA)
	}
	_ = idB
}

func TestEmptyHistoryResponseShape(t *testing.T) {
	// Compile-time sanity that protocol history types remain JSON-friendly.
	var resp protocol.HistoryResponse
	resp.Matches = []protocol.MatchHistory{}
	if resp.Matches == nil {
		t.Fatal("non-nil slice expected")
	}
}
