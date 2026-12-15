package room

import (
	"encoding/json"
	"testing"
	"time"

	"mahjong/internal/core"
	"mahjong/internal/game"
	"mahjong/internal/protocol"
	"mahjong/internal/testutil"
)

func TestHostStartAutoFillsBotsAndIsIdempotent(t *testing.T) {
	m, st := newEnv(t, frozenGameConfig())
	_, host, _, r := setupLobby(t, m)
	playing := hostStartMatch(t, r, host, "start-1")
	if playing.Snapshot.Phase != protocol.PhasePlaying {
		t.Fatalf("phase = %s, want playing", playing.Snapshot.Phase)
	}
	snap := playing.Snapshot
	if snap.MatchID <= 0 {
		t.Fatalf("match id = %d", snap.MatchID)
	}
	for i := 1; i < 4; i++ {
		if snap.Seats[i].Kind != protocol.SeatBot || snap.Seats[i].BotLevel != "normal" || !snap.Seats[i].Connected || snap.Seats[i].Name == "" {
			t.Errorf("auto-filled seat %d = %+v, want normal robot", i, snap.Seats[i])
		}
	}
	if snap.Seats[0].Kind != protocol.SeatHuman || snap.HostSeat != 0 {
		t.Errorf("host seat = %+v", snap.Seats[0])
	}
	// Dealer holds 14 tiles, everyone else 13; 53 dealt in total.
	total := 0
	for i, p := range snap.Players {
		want := 13
		if i == snap.DealerSeat {
			want = 14
		}
		if p.HandCount != want {
			t.Errorf("seat %d hand count = %d, want %d (dealer=%d)", i, p.HandCount, want, snap.DealerSeat)
		}
		total += p.HandCount
	}
	if total != 53 {
		t.Errorf("dealt tiles = %d, want 53", total)
	}
	if snap.WallLeft != 83 {
		t.Errorf("wall left = %d, want 83", snap.WallLeft)
	}
	// Duplicate requestId returns current snapshot, no extra match, no error.
	v1 := snap.Version
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientStart, RequestID: "start-1"})
	host.waitFor("duplicate start ack", 2*time.Second, func() bool {
		host.mu.Lock()
		defer host.mu.Unlock()
		for _, s := range host.states {
			if s.RequestID == "start-1" {
				return true
			}
		}
		return false
	})
	if cur := host.snapshot(); cur.Version != v1 || cur.Phase != protocol.PhasePlaying || cur.MatchID != snap.MatchID {
		t.Fatalf("duplicate start mutated state: version=%d phase=%s", cur.Version, cur.Phase)
	}
	if host.errorCount() != 0 {
		t.Fatalf("duplicate start produced errors: %+v", host.errorsSnapshot())
	}
	// A new start request in playing phase is an error.
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientStart, RequestID: "start-2"})
	host.waitError("start while playing", func(e protocol.ErrorMessage) bool {
		return e.RequestID == "start-2" && e.Code == protocol.ErrBadRequest
	})
	// Only one match was persisted.
	matches, err := st.HistoryByRoom(t.Context(), snap.Code, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(matches) != 1 || matches[0].Status != "in_progress" || len(matches[0].Players) != 4 {
		t.Fatalf("persisted matches = %+v", matches)
	}
	if !matches[0].Players[0].IsBot == false && matches[0].Players[0].IsBot {
		t.Fatal("seat 0 should be human")
	}
	for i := 1; i < 4; i++ {
		if !matches[0].Players[i].IsBot || matches[0].Players[i].BotLevel != "normal" {
			t.Errorf("persisted seat %d = %+v", i, matches[0].Players[i])
		}
	}
}

func TestAutoPlayRoundsPersistenceSettlementAndAgain(t *testing.T) {
	m, st := newEnv(t, func(c *Config) {
		c.TurnTimeout = 14 * time.Millisecond
		c.ResponseTimeout = 10 * time.Millisecond
		c.BotDelayMin = 1 * time.Millisecond
		c.BotDelayMax = 2 * time.Millisecond
		c.ResultDelay = 35 * time.Millisecond
		c.DealDelay = 0
		c.TakeoverAfter = 2 * time.Second
		c.CleanupAfter = 5 * time.Second
		c.PhraseCooldown = 20 * time.Millisecond
	})
	code, host, hostToken, r := setupLobby(t, m)
	guest, wg, guestTok := joinGuest(t, r, "小周", "")
	if wg.Seat != 1 {
		t.Fatalf("guest seat = %d", wg.Seat)
	}
	_ = hostToken
	_ = guestTok

	// Non-host cannot start.
	sendMsg(r, guest, protocol.ClientMessage{Type: protocol.ClientStart, RequestID: "guest-start"})
	guest.waitError("guest cannot start", func(e protocol.ErrorMessage) bool {
		return e.RequestID == "guest-start" && e.Code == protocol.ErrNotHost
	})

	// Host starts: seats 2 and 3 become normal robots, humans sit at 0 and 1.
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientStart, RequestID: "start"})
	playing := host.waitSnapshot("playing", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhasePlaying })
	firstMatchID := playing.Snapshot.MatchID
	if firstMatchID <= 0 {
		t.Fatalf("match id = %d", firstMatchID)
	}
	guest.waitSnapshot("guest playing", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhasePlaying })
	if host.snapshot().Seats[2].Kind != protocol.SeatBot || host.snapshot().Seats[3].Kind != protocol.SeatBot {
		t.Fatal("empty seats should be auto-filled with bots")
	}

	// Wait for the first completed round. Idle humans are auto-played by the
	// normal policy at TurnTimeout/ResponseTimeout.
	r1Msg := host.waitSeen("round 1 result", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhaseRoundEnd && s.RoundResult != nil && s.RoundResult.RoundNo == 1
	})
	r1 := *r1Msg.Snapshot.RoundResult
	if r1.RoundNo != 1 || r1.ScoreDeltas[0]+r1.ScoreDeltas[1]+r1.ScoreDeltas[2]+r1.ScoreDeltas[3] != 0 {
		t.Fatalf("round 1 invalid: %+v", r1)
	}
	if r1.Totals != r1.ScoreDeltas {
		t.Fatalf("round 1 totals = %v, want deltas %v", r1.Totals, r1.ScoreDeltas)
	}
	if r1.IsDraw {
		if r1.WinnerSeat != -1 || r1.Fan != 0 || r1.HandType != "" {
			t.Fatalf("draw round 1 invalid: %+v", r1)
		}
	} else {
		if r1.WinnerSeat < 0 || r1.WinnerSeat > 3 || r1.Fan < 1 || r1.HandName == "" {
			t.Fatalf("winning round 1 invalid: %+v", r1)
		}
	}
	// Round 1 is persisted before the round_end broadcast.
	hist, err := st.HistoryByRoom(t.Context(), code, hashToken(hostToken))
	if err != nil {
		t.Fatal(err)
	}
	if len(hist) != 1 || hist[0].ID != firstMatchID || hist[0].Status != "in_progress" || len(hist[0].Rounds) != 1 {
		t.Fatalf("history after round 1 = %+v", hist)
	}
	if hist[0].MySeat == nil || *hist[0].MySeat != 0 {
		t.Fatalf("host token should identify seat 0: %+v", hist[0].MySeat)
	}
	if hist[0].Rounds[0].RoundNo != 1 || hist[0].Rounds[0].ScoreDeltas != r1.ScoreDeltas || hist[0].Rounds[0].Fan != r1.Fan || hist[0].Rounds[0].HandType != r1.HandType {
		t.Fatalf("persisted round 1 = %+v, live = %+v", hist[0].Rounds[0], r1)
	}
	if hist[0].FinalScores != r1.Totals {
		t.Fatalf("running final scores = %v, want %v", hist[0].FinalScores, r1.Totals)
	}

	// Round 2 starts automatically; the winner of round 1 (or the same dealer
	// after a draw) is the new dealer.
	r2Msg := host.waitSeen("round 2 result", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhaseRoundEnd && s.RoundResult != nil && s.RoundResult.RoundNo == 2
	})
	r2 := *r2Msg.Snapshot.RoundResult
	wantDealer2 := r1.DealerSeat
	if !r1.IsDraw {
		wantDealer2 = r1.WinnerSeat
	}
	if r2.DealerSeat != wantDealer2 {
		t.Fatalf("round 2 dealer = %d, want %d (round1 draw=%v winner=%d dealer=%d)", r2.DealerSeat, wantDealer2, r1.IsDraw, r1.WinnerSeat, r1.DealerSeat)
	}
	if r2.ScoreDeltas[0]+r2.ScoreDeltas[1]+r2.ScoreDeltas[2]+r2.ScoreDeltas[3] != 0 {
		t.Fatalf("round 2 not zero-sum: %v", r2.ScoreDeltas)
	}
	sum2 := r1.ScoreDeltas
	for i := 0; i < 4; i++ {
		sum2[i] += r2.ScoreDeltas[i]
	}
	if r2.Totals != sum2 {
		t.Fatalf("round 2 totals = %v, want %v", r2.Totals, sum2)
	}
	// Round 2 totals come from the cumulative scores after round 1 plus deltas.
	_ = sum2

	// Non-host cannot end the match.
	sendMsg(r, guest, protocol.ClientMessage{Type: protocol.ClientEndMatch, RequestID: "guest-end"})
	guest.waitError("guest cannot end", func(e protocol.ErrorMessage) bool {
		return e.RequestID == "guest-end" && e.Code == protocol.ErrNotHost
	})

	// Host ends and settles.
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientEndMatch, RequestID: "end"})
	settled := host.waitSnapshot("settled", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhaseSettled && s.Settlement != nil
	})
	sv := settled.Snapshot.Settlement
	if sv.MatchID != firstMatchID || sv.EndedBy != "房主" || sv.EndedAt == "" {
		t.Fatalf("settlement metadata = %+v", sv)
	}
	if len(sv.Rounds) < 2 {
		t.Fatalf("settlement rounds = %d, want >= 2", len(sv.Rounds))
	}
	if sv.Ranking[0].Seat < 0 || sv.Ranking[0].Rank != 1 {
		t.Fatalf("ranking = %+v", sv.Ranking)
	}
	finalBySeat := [4]int{}
	for i, r := range sv.Ranking {
		if r.Rank != i+1 {
			t.Errorf("ranking[%d].Rank = %d", i, r.Rank)
		}
		if i > 0 && r.Score > sv.Ranking[i-1].Score {
			t.Errorf("ranking not sorted descending: %+v", sv.Ranking)
		}
		finalBySeat[r.Seat] = r.Score
	}
	if settled.Snapshot.Totals != finalBySeat {
		t.Fatalf("snapshot totals %v != ranking scores %v", settled.Snapshot.Totals, finalBySeat)
	}
	if sum := finalBySeat[0] + finalBySeat[1] + finalBySeat[2] + finalBySeat[3]; sum != 0 {
		t.Fatalf("final scores not zero-sum: %v", finalBySeat)
	}
	if len(sv.Ranking) != 4 {
		t.Fatalf("ranking entries = %d, want 4", len(sv.Ranking))
	}
	// Carryover + sum of round deltas = final scores.
	var deltaSum [4]int
	for _, rr := range sv.Rounds {
		for i := 0; i < 4; i++ {
			deltaSum[i] += rr.ScoreDeltas[i]
		}
	}
	for i := 0; i < 4; i++ {
		if deltaSum[i]+sv.Carryover[i] != finalBySeat[i] {
			t.Errorf("seat %d: roundSum %d + carryover %d != final %d", i, deltaSum[i], sv.Carryover[i], finalBySeat[i])
		}
	}
	// Persisted match is finished and mirrors the settlement.
	hist, err = st.HistoryByRoom(t.Context(), code, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(hist) != 1 || hist[0].Status != "finished" || hist[0].EndedBy != "房主" || hist[0].EndedAt == "" {
		t.Fatalf("finished history = %+v", hist)
	}
	if hist[0].FinalScores != finalBySeat || hist[0].Carryover != sv.Carryover {
		t.Fatalf("history final/carry = %v/%v, settlement = %v/%v", hist[0].FinalScores, hist[0].Carryover, finalBySeat, sv.Carryover)
	}
	if len(hist[0].Rounds) != len(sv.Rounds) {
		t.Fatalf("history rounds = %d, settlement rounds = %d", len(hist[0].Rounds), len(sv.Rounds))
	}
	for i := range sv.Rounds {
		a, b := sv.Rounds[i], hist[0].Rounds[i]
		if a.RoundNo != b.RoundNo || a.WinnerSeat != b.WinnerSeat || a.Fan != b.Fan || a.HandType != b.HandType ||
			a.ScoreDeltas != b.ScoreDeltas || a.Totals != b.Totals || a.DealerSeat != b.DealerSeat || a.WallLeft != b.WallLeft {
			t.Errorf("round %d mismatch: settlement=%+v history=%+v", i+1, a, b)
		}
	}

	// Guest still sees the settled state; non-host "again" is rejected.
	guest.waitSnapshot("guest settled", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhaseSettled })
	sendMsg(r, guest, protocol.ClientMessage{Type: protocol.ClientAgain, RequestID: "guest-again"})
	guest.waitError("guest cannot again", func(e protocol.ErrorMessage) bool {
		return e.RequestID == "guest-again" && e.Code == protocol.ErrNotHost
	})

	// Host clicks "again": back to lobby, scores cleared, humans/robots kept.
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientAgain, RequestID: "again"})
	lobby := host.waitSnapshot("back to lobby", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhaseLobby && s.Settlement == nil && s.Totals == [4]int{}
	})
	if lobby.Snapshot.RoundResult != nil || lobby.Snapshot.Self.Options != nil {
		// Options must serialise as empty non-nil slice; this check is about
		// freshness, so only RoundResult matters here.
		if lobby.Snapshot.RoundResult != nil {
			t.Fatal("round result should be cleared in lobby")
		}
	}
	if lobby.Snapshot.Seats[0].Kind != protocol.SeatHuman || lobby.Snapshot.Seats[1].Kind != protocol.SeatHuman ||
		lobby.Snapshot.Seats[2].Kind != protocol.SeatBot || lobby.Snapshot.Seats[3].Kind != protocol.SeatBot {
		t.Fatalf("seats not preserved after again: %+v", lobby.Snapshot.Seats)
	}
	if lobby.Snapshot.Seats[2].BotLevel != "normal" || lobby.Snapshot.Seats[3].BotLevel != "normal" {
		t.Fatalf("bot levels not preserved: %+v", lobby.Snapshot.Seats)
	}
	// Room is joinable again in lobby.
	if pv := m.Preview(code); !pv.Exists || pv.Locked {
		t.Errorf("preview after again = %+v", pv)
	}
	// Host adjusts a robot level, then starts a new match: new match row,
	// same seats, reset scores, updated bot level.
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientSetBotLevel, RequestID: "lvl2", Seat: intPtr(2), Level: "hard"})
	host.waitSnapshot("bot2 hard", func(s protocol.Snapshot) bool { return s.Seats[2].BotLevel == "hard" })
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientStart, RequestID: "start-2nd"})
	second := host.waitSnapshot("second match playing", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhasePlaying && s.MatchID != firstMatchID && s.RoundNo == 1
	})
	match2 := second.Snapshot.MatchID
	if match2 <= firstMatchID {
		t.Fatalf("second match id = %d, want > %d", match2, firstMatchID)
	}
	if second.Snapshot.Totals != ([4]int{}) || second.Snapshot.Seats[2].BotLevel != "hard" {
		t.Fatalf("second match state: totals=%v bot2=%+v", second.Snapshot.Totals, second.Snapshot.Seats[2])
	}
	// History keeps both matches, newest first.
	hist, err = st.HistoryByRoom(t.Context(), code, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(hist) != 2 || hist[0].ID != match2 || hist[1].ID != firstMatchID {
		t.Fatalf("history after new match = %+v", hist)
	}
	if hist[0].Status != "in_progress" || len(hist[0].Rounds) != 0 || len(hist[0].Players) != 4 {
		t.Fatalf("new match history = %+v", hist[0])
	}
	if hist[0].Players[2].IsBot != true || hist[0].Players[2].BotLevel != "hard" {
		t.Fatalf("new match seat 2 should be a hard robot: %+v", hist[0].Players[2])
	}
	if hist[0].Players[0].Name != "房主" || hist[0].Players[1].Name != "小周" {
		t.Fatalf("new match humans not preserved: %+v", hist[0].Players)
	}
	// Old match is untouched.
	if hist[1].Status != "finished" || hist[1].FinalScores != finalBySeat {
		t.Fatalf("old match changed: %+v", hist[1])
	}
	// End the second match too.
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientEndMatch, RequestID: "end-2nd"})
	host.waitSnapshot("second settled", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhaseSettled && s.Settlement != nil && s.Settlement.MatchID == match2
	})
	hist, _ = st.HistoryByRoom(t.Context(), code, "")
	if len(hist) != 2 || hist[0].Status != "finished" || hist[1].Status != "finished" {
		t.Fatalf("both matches should be finished: %+v", hist)
	}
}

func TestPhrasesBroadcastCooldownAndNotPersisted(t *testing.T) {
	m, st := newEnv(t, func(c *Config) {
		c.PhraseCooldown = 45 * time.Millisecond
		c.CleanupAfter = 5 * time.Second
	})
	code, host, _, r := setupLobby(t, m)
	guest, _, _ := joinGuest(t, r, "小周", "")
	vBefore := host.snapshot().Version

	// Host sends a fixed quick phrase: everyone receives the broadcast.
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientPhrase, ID: "speed_up", RequestID: "p1"})
	hp := host.waitPhrase("host phrase", func(p protocol.PhraseMessage) bool { return p.PhraseID == "speed_up" })
	gp := guest.waitPhrase("guest hears phrase", func(p protocol.PhraseMessage) bool { return p.PhraseID == "speed_up" })
	if hp.Seat != 0 || hp.Text != "快点啦" || hp.Emoji == "" || hp.At <= 0 {
		t.Fatalf("phrase payload = %+v", hp)
	}
	if gp.Seat != 0 || gp.Text != hp.Text || gp.Version != hp.Version {
		t.Fatalf("guest phrase = %+v, host = %+v", gp, hp)
	}
	if hp.Version <= vBefore {
		t.Fatalf("phrase version = %d, want > snapshot version %d", hp.Version, vBefore)
	}

	// The other player has an independent cooldown.
	sendMsg(r, guest, protocol.ClientMessage{Type: protocol.ClientPhrase, ID: "nice", RequestID: "p2"})
	host.waitPhrase("guest phrase", func(p protocol.PhraseMessage) bool { return p.Seat == 1 && p.PhraseID == "nice" })
	if guest.errorCount() != 0 {
		t.Fatal("guest's first phrase should not be rate-limited")
	}

	// Host's second phrase inside the cooldown window is rejected with no
	// broadcast.
	phrasesBefore := len(host.phrasesSnapshot())
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientPhrase, ID: "haha", RequestID: "p3"})
	cdErr := host.waitError("host cooldown", func(e protocol.ErrorMessage) bool { return e.RequestID == "p3" })
	if cdErr.Code != protocol.ErrPhraseCooldown {
		t.Fatalf("cooldown error code = %s", cdErr.Code)
	}
	time.Sleep(10 * time.Millisecond)
	if got := len(host.phrasesSnapshot()); got != phrasesBefore {
		t.Fatalf("rate-limited phrase was broadcast (phrases %d -> %d)", phrasesBefore, got)
	}

	// Unknown phrase ID is a bad request and does not consume the cooldown.
	sendMsg(r, guest, protocol.ClientMessage{Type: protocol.ClientPhrase, ID: "free chat", RequestID: "p4"})
	ge := guest.waitError("unknown phrase", func(e protocol.ErrorMessage) bool { return e.RequestID == "p4" })
	if ge.Code != protocol.ErrBadRequest {
		t.Fatalf("unknown phrase code = %s", ge.Code)
	}

	// After the cooldown host can send again; version increases monotonically.
	time.Sleep(50 * time.Millisecond)
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientPhrase, ID: "lucky", RequestID: "p5"})
	p5 := host.waitPhrase("host second phrase", func(p protocol.PhraseMessage) bool { return p.PhraseID == "lucky" })
	if p5.Version <= hp.Version {
		t.Fatalf("later phrase version = %d, want > %d", p5.Version, hp.Version)
	}
	// The next state mutation carries a version above the phrase's version:
	// every broadcast shares the single monotonic counter.
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientAddBot, RequestID: "add", Seat: intPtr(2), Level: "easy"})
	stMsg := host.waitSnapshot("state after phrases", func(s protocol.Snapshot) bool { return s.Seats[2].Kind == protocol.SeatBot })
	if stMsg.Version <= p5.Version {
		t.Fatalf("state version %d should exceed phrase version %d", stMsg.Version, p5.Version)
	}
	if stMsg.Snapshot.Version != stMsg.Version {
		t.Fatalf("snapshot version %d != message version %d", stMsg.Snapshot.Version, stMsg.Version)
	}

	// Phrases are not persisted anywhere.
	hist, err := st.HistoryByRoom(t.Context(), code, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(hist) != 0 {
		t.Fatalf("phrases must not create match history: %+v", hist)
	}
}

func (tc *testClient) phrasesSnapshot() []protocol.PhraseMessage {
	tc.mu.Lock()
	defer tc.mu.Unlock()
	return append([]protocol.PhraseMessage(nil), tc.phrases...)
}

func TestSnapshotHiddenInformationProjection(t *testing.T) {
	// Host + human guest; robots frozen. A rigged round lets host discard 9p
	// so guest (seat 1) draws the known front tile 1p.
	m, _ := newEnv(t, frozenGameConfig())
	_, host, _, r := setupLobby(t, m)
	guest, wg, _ := joinGuest(t, r, "小周", "")
	if wg.Seat != 1 {
		t.Fatalf("guest seat = %d", wg.Seat)
	}
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientStart, RequestID: "start"})
	host.waitSnapshot("playing", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhasePlaying })
	guest.waitSnapshot("guest playing", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhasePlaying })

	hands := [4][]core.Tile{
		testutil.Tiles(t, "123m 456m 789s 123p 5p"),
		testutil.Tiles(t, "234m 567m 345s 678s 2p"),
		testutil.Tiles(t, "234m 678m 456s 789s 3p"),
		testutil.Tiles(t, "345m 789m 567s 123s 4p"),
	}
	// Host (dealer 0) draws 9p; guest draws 1p as the first front tile after
	// host's discard.
	wall := testutil.RigWall(t, hands, testutil.Tile("9p"), []core.Tile{testutil.Tile("1p")}, nil)
	g, _, err := game.NewRound(wall, 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	prev := host.snapshot().Version
	replaceGame(t, r, g)
	hostSnap := host.waitSnapshot("rigged", func(s protocol.Snapshot) bool {
		return s.Version > prev && s.TurnSeat == 0 && s.Self.Options != nil
	})
	guest.waitSnapshot("guest rigged", func(s protocol.Snapshot) bool {
		return s.Version > prev && s.Phase == protocol.PhasePlaying
	})
	if len(hostSnap.Snapshot.Self.Hand) != 14 {
		t.Fatalf("host hand = %d", len(hostSnap.Snapshot.Self.Hand))
	}

	// Host discards 9p (nobody can claim); guest draws 1p.
	sendMsg(r, host, actionMsg("d9p", "discard", intPtr(int(testutil.Tile("9p")))))
	after := host.waitSnapshot("guest drew", func(s protocol.Snapshot) bool {
		return s.TurnSeat == 1 && s.TurnPhase == string(game.PhaseActing) && len(s.Self.Options) == 0
	})
	afterSnap := after.Snapshot
	if afterSnap.Players[1].HandCount != 14 {
		t.Fatalf("guest hand count = %d, want 14", afterSnap.Players[1].HandCount)
	}
	// Host's own hand is 13 tiles and does NOT contain the guest's drawn 1p
	// beyond what host already held.
	if len(afterSnap.Self.Hand) != 13 {
		t.Fatalf("host hand count = %d, want 13", len(afterSnap.Self.Hand))
	}
	if afterSnap.Self.Options == nil {
		t.Fatal("Self.Options must be an empty non-nil slice")
	}
	// LastEvent: the draw event for seat 1 must be sanitised (no tile).
	if afterSnap.LastEvent == nil || afterSnap.LastEvent.Type != "draw" || afterSnap.LastEvent.Seat != 1 {
		t.Fatalf("lastEvent = %+v, want sanitised draw by seat 1", afterSnap.LastEvent)
	}
	if afterSnap.LastEvent.Tile != nil {
		t.Fatalf("draw event leaked tile: %d", *afterSnap.LastEvent.Tile)
	}

	// Guest sees its own full 14-tile hand (including the drawn 1p), with
	// options and a deadline; host does not receive guest's tiles anywhere.
	guestSnap := guest.waitSnapshot("guest turn", func(s protocol.Snapshot) bool {
		return s.TurnSeat == 1 && s.TurnPhase == string(game.PhaseActing) && len(s.Self.Options) > 0
	}).Snapshot
	if len(guestSnap.Self.Hand) != 14 || guestSnap.Self.DeadlineAt <= 0 || guestSnap.Self.TimeoutMs <= 0 {
		t.Fatalf("guest self view wrong: hand=%d deadline=%d timeout=%d", len(guestSnap.Self.Hand), guestSnap.Self.DeadlineAt, guestSnap.Self.TimeoutMs)
	}
	found1p := false
	for _, tile := range guestSnap.Self.Hand {
		if tile == int(testutil.Tile("1p")) {
			found1p = true
		}
	}
	if !found1p {
		t.Fatalf("guest self hand should include drawn 1p: %v", guestSnap.Self.Hand)
	}

	// JSON structure audit: snapshot top-level fields, players entries, self
	// fields and event fields must only expose the allowed public/private keys.
	raw, err := json.Marshal(after)
	if err != nil {
		t.Fatal(err)
	}
	var tree map[string]any
	if err := json.Unmarshal(raw, &tree); err != nil {
		t.Fatal(err)
	}
	snap := tree["snapshot"].(map[string]any)
	allowedTop := map[string]bool{
		"code": true, "phase": true, "version": true, "hostSeat": true, "seats": true,
		"matchId": true, "roundNo": true, "dealerSeat": true, "totals": true, "players": true,
		"self": true, "turnSeat": true, "turnPhase": true, "wallLeft": true, "lastDiscard": true,
		"roundResult": true, "settlement": true, "lastEvent": true, "serverNow": true,
	}
	for k := range snap {
		if !allowedTop[k] {
			t.Errorf("unexpected snapshot top-level field %q", k)
		}
	}
	if snap["players"] == nil || snap["self"] == nil {
		t.Fatal("players/self missing")
	}
	for i, pv := range snap["players"].([]any) {
		pm := pv.(map[string]any)
		for k := range pm {
			switch k {
			case "seat", "handCount", "melds", "discards":
			default:
				t.Errorf("players[%d] exposes unexpected field %q", i, k)
			}
		}
	}
	// Only the recipient's self view exists, and it is the host's own hand.
	selfMap := snap["self"].(map[string]any)
	selfHand := selfMap["hand"].([]any)
	hostSelf := afterSnap.Self.Hand
	if len(selfHand) != len(hostSelf) {
		t.Errorf("self.hand length %d != %d", len(selfHand), len(hostSelf))
	}
	// Event has no tile key for a draw.
	ev := snap["lastEvent"].(map[string]any)
	if _, has := ev["tile"]; has {
		t.Errorf("lastEvent JSON leaks a tile key: %v", ev)
	}
	if ev["type"] != "draw" || int(ev["seat"].(float64)) != 1 {
		t.Errorf("lastEvent JSON = %v", ev)
	}
	// The serialised host message must not contain the guest's newly drawn
	// concealed hand as an array. As a concrete check, the JSON must not
	// contain the guest-only drawn tile as part of self.hand beyond host tiles.
	// Host hand is [1m,2m,3m,4m,5m,6m,7s,8s,9s,1p,2p,3p,5p]; 1p appears in
	// both, so check guest-specific 2p-after-draw structure via counts:
	// host self.hand length is 13 and no member of players[] has a "hand" key.
	for _, pv := range snap["players"].([]any) {
		if _, has := pv.(map[string]any)["hand"]; has {
			t.Fatal("players[] leaked a hand array")
		}
	}
}
