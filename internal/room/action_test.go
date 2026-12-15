package room

import (
	"errors"
	"testing"
	"time"

	"mahjong/internal/core"
	"mahjong/internal/game"
	"mahjong/internal/protocol"
	"mahjong/internal/store"
	"mahjong/internal/testutil"
)

// rigMatch starts a real host-only room (so seats, bots and a persisted match
// exist) and swaps in a deterministic round. Returns the host client, room and
// the rigged game state.
func rigMatch(t *testing.T, mutate func(*Config), hands [4][]core.Tile, dealerDraw core.Tile, front, back []core.Tile) (*Manager, *store.SQLite, *Room, *testClient, string, *game.State) {
	t.Helper()
	cfgMutate := frozenGameConfig()
	if mutate != nil {
		prev := cfgMutate
		cfgMutate = func(c *Config) {
			prev(c)
			mutate(c)
		}
	}
	m, st := newEnv(t, cfgMutate)
	_, host, hostToken, r := setupLobby(t, m)
	hostStartMatch(t, r, host, "rig-start")
	host.waitSnapshot("playing before rig", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhasePlaying })
	wall := testutil.RigWall(t, hands, dealerDraw, front, back)
	g, _, err := game.NewRound(wall, 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	prevVersion := host.snapshot().Version
	replaceGame(t, r, g)
	host.waitSnapshot("rigged game at seat 0", func(s protocol.Snapshot) bool {
		return s.Version > prevVersion && s.Phase == protocol.PhasePlaying && s.TurnSeat == 0 && len(s.Self.Options) > 0 && s.Self.DeadlineAt > 0
	})
	return m, st, r, host, hostToken, g
}

func TestActionIdempotencyAndStaleReturnsSnapshotWithoutError(t *testing.T) {
	hands := pengRigHands(t)
	_, _, r, host, _, _ := rigMatch(t, nil, hands, testutil.Tile("5p"), nil, nil)
	base := host.snapshot()
	v0 := base.Version
	tile5p := int(testutil.Tile("5p"))
	sendMsg(r, host, actionMsg("req-a1", "discard", intPtr(tile5p)))
	first := host.waitSnapshot("discard accepted", func(s protocol.Snapshot) bool {
		return s.Version > v0 && s.TurnPhase == string(game.PhaseResponding) && s.LastDiscard != nil && s.LastDiscard.Tile == tile5p
	})
	v1 := first.Version
	if len(first.Snapshot.Players[0].Discards) != 1 || first.Snapshot.Players[0].Discards[0] != tile5p {
		t.Fatalf("river after discard = %v", first.Snapshot.Players[0].Discards)
	}
	errCount := host.errorCount()

	// Duplicate requestId -> current snapshot ack, not an error, no version bump.
	sendMsg(r, host, actionMsg("req-a1", "pass", nil))
	host.waitFor("duplicate ack", 2*time.Second, func() bool {
		host.mu.Lock()
		defer host.mu.Unlock()
		for _, st := range host.states {
			if st.RequestID == "req-a1" {
				return true
			}
		}
		return false
	})
	if got := host.snapshot(); got.Version != v1 || got.TurnPhase != string(game.PhaseResponding) {
		t.Fatalf("duplicate changed state: version=%d phase=%s, want version=%d responding", got.Version, got.TurnPhase, v1)
	}

	// A new action that is stale for the current phase (host is not a
	// responder) returns the current snapshot as ack without an error.
	sendMsg(r, host, actionMsg("req-a2", "discard", intPtr(tile5p)))
	host.waitFor("stale ack", 2*time.Second, func() bool {
		host.mu.Lock()
		defer host.mu.Unlock()
		for _, st := range host.states {
			if st.RequestID == "req-a2" {
				return true
			}
		}
		return false
	})
	if got := host.snapshot(); got.Version != v1 || got.TurnPhase != string(game.PhaseResponding) {
		t.Fatalf("stale action mutated state: version=%d phase=%s", got.Version, got.TurnPhase)
	}
	if host.errorCount() != errCount {
		t.Fatalf("duplicate/stale actions must not produce errors: %+v", host.errorsSnapshot())
	}
	// Only one accepted version bump happened; ack states reuse version v1.
	host.mu.Lock()
	seenAck := 0
	for _, st := range host.states {
		if st.RequestID == "req-a1" || st.RequestID == "req-a2" {
			seenAck++
			if st.Version != v1 {
				t.Errorf("ack version = %d, want %d", st.Version, v1)
			}
		}
	}
	host.mu.Unlock()
	if seenAck != 2 {
		t.Fatalf("ack states = %d, want 2", seenAck)
	}
}

func TestIllegalActionsReturnErrorWithoutMutation(t *testing.T) {
	hands := pengRigHands(t)
	_, _, r, host, _, _ := rigMatch(t, nil, hands, testutil.Tile("5p"), nil, nil)
	base := host.snapshot()
	v0 := base.Version
	handCount := len(base.Self.Hand)

	sendMsg(r, host, actionMsg("bad-tile", "discard", intPtr(int(testutil.Tile("7m")))))
	sendMsg(r, host, actionMsg("bad-kong", "angang", intPtr(0))) // only three 1m in hand
	sendMsg(r, host, actionMsg("bad-kind", "chi", nil))
	sendMsg(r, host, actionMsg("bad-missing-tile", "discard", nil))
	for _, id := range []string{"bad-tile", "bad-kong", "bad-kind", "bad-missing-tile"} {
		id := id
		host.waitError(id, func(e protocol.ErrorMessage) bool { return e.RequestID == id })
	}
	errs := host.errorsSnapshot()
	wantCodes := map[string]string{
		"bad-tile":         protocol.ErrTileNotInHand,
		"bad-kong":         protocol.ErrCannotGang,
		"bad-kind":         protocol.ErrInvalidAction,
		"bad-missing-tile": protocol.ErrTileNotInHand,
	}
	for _, e := range errs {
		if want, ok := wantCodes[e.RequestID]; ok && e.Code != want {
			t.Errorf("error %s code = %s, want %s", e.RequestID, e.Code, want)
		}
		if len(e.Message) == 0 {
			t.Errorf("error %s has empty message", e.RequestID)
		}
	}
	// State is unchanged: version, turn, hand size, no discard.
	got := host.snapshot()
	if got.Version != v0 || got.TurnSeat != 0 || got.TurnPhase != "acting" || len(got.Self.Hand) != handCount || len(got.Players[0].Discards) != 0 {
		t.Fatalf("illegal actions mutated state: %+v", got)
	}
	// Errors carry no snapshot and therefore no hand tiles.
	for _, e := range errs {
		if e.Version != v0 {
			t.Errorf("error version = %d, want %d", e.Version, v0)
		}
	}
	// A subsequent valid action still works.
	sendMsg(r, host, actionMsg("good", "discard", intPtr(int(testutil.Tile("5p")))))
	host.waitSnapshot("valid action after errors", func(s protocol.Snapshot) bool {
		return s.Version == v0+1 && s.TurnPhase == string(game.PhaseResponding)
	})
}

func TestTimeoutAutoSelfDraw(t *testing.T) {
	hands := [4][]core.Tile{
		testutil.Tiles(t, "123m 456m 789s 123p 5p"),
		testutil.Tiles(t, "234m 567m 345s 678s 2p"),
		testutil.Tiles(t, "234m 678m 456s 789s 3p"),
		testutil.Tiles(t, "345m 789m 567s 123s 4p"),
	}
	_, st, _, host, _, _ := rigMatch(t, func(c *Config) {
		c.TurnTimeout = 30 * time.Millisecond
	}, hands, testutil.Tile("5p"), nil, nil)
	start := host.snapshot()
	if start.TurnSeat != 0 {
		t.Fatal("rig setup should put host on turn")
	}
	hasSelfDraw := false
	for _, o := range start.Self.Options {
		if o.Kind == game.ActionSelfDraw {
			hasSelfDraw = true
		}
	}
	if !hasSelfDraw {
		t.Fatalf("rig setup should offer self_draw: %+v", start.Self.Options)
	}
	// Idle: the turn timeout fires, sees self-draw available and wins.
	end := host.waitSnapshot("auto self draw", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhaseRoundEnd && s.RoundResult != nil
	})
	rr := end.Snapshot.RoundResult
	if rr.WinnerSeat != 0 || rr.HandName != "平胡" || rr.Fan != 1 || rr.IsDraw {
		t.Fatalf("round result = %+v", rr)
	}
	if rr.ScoreDeltas != [4]int{3, -1, -1, -1} || rr.Totals != [4]int{3, -1, -1, -1} {
		t.Fatalf("deltas/totals = %v / %v", rr.ScoreDeltas, rr.Totals)
	}
	if len(end.Snapshot.Self.Options) != 0 || end.Snapshot.Self.DeadlineAt != 0 {
		t.Fatal("no options/deadline should be offered after round end")
	}
	// Persisted round row exists already (the actor writes before broadcast).
	matches, err := st.HistoryByRoom(t.Context(), end.Snapshot.Code, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(matches) != 1 || len(matches[0].Rounds) != 1 {
		t.Fatalf("history = %+v", matches)
	}
	if matches[0].Rounds[0].WinnerSeat != 0 || matches[0].Rounds[0].Fan != 1 {
		t.Fatalf("persisted round = %+v", matches[0].Rounds[0])
	}
}

func TestTimeoutAutoDiscard(t *testing.T) {
	hands := pengRigHands(t) // host draw is 5p; swap opening draw so the hand is not a pair setup
	// Host hand 123m 456m 789s 11m 9p 8p + 9p draw: non-winning, normal
	// heuristic discards the isolated 8p.
	_, _, _, host, _, _ := rigMatch(t, func(c *Config) {
		c.TurnTimeout = 35 * time.Millisecond
	}, hands, testutil.Tile("9p"), nil, nil)
	start := host.snapshot()
	if len(start.Self.Hand) != 14 || start.TurnSeat != 0 {
		t.Fatalf("start hand=%d turn=%d", len(start.Self.Hand), start.TurnSeat)
	}
	// Idle past TurnTimeout: the normal policy discards 9s (the least useful
	// tile by its heuristic). Seat 1 holds 789s + 9s and can peng, so the
	// game enters responding; the host no longer has options either way.
	after := host.waitSnapshot("auto discard", func(s protocol.Snapshot) bool {
		return s.Version > start.Version && len(s.Players[0].Discards) == 1 && len(s.Self.Options) == 0
	})
	if got := after.Snapshot.Players[0]; got.HandCount != 13 {
		t.Fatalf("host hand after auto discard = %d, want 13", got.HandCount)
	}
	if got := after.Snapshot.Players[0].Discards; got[0] != int(testutil.Tile("9s")) {
		t.Fatalf("normal policy discard = %v, want 9s", got)
	}
	if after.Snapshot.TurnPhase != string(game.PhaseResponding) || after.Snapshot.LastDiscard == nil || after.Snapshot.LastDiscard.Seat != 0 {
		t.Fatalf("expected responding to host's auto discard: phase=%s last=%+v", after.Snapshot.TurnPhase, after.Snapshot.LastDiscard)
	}
	if after.Snapshot.Self.DeadlineAt != 0 {
		t.Fatal("host should have no deadline while waiting for seat 1")
	}
}

func TestResponseTimeoutAutoPass(t *testing.T) {
	hands := pengRigHands(t)
	_, _, r, host, _, _ := rigMatch(t, func(c *Config) {
		c.ResponseTimeout = 35 * time.Millisecond
	}, hands, testutil.Tile("5p"), nil, nil)
	tile5p := int(testutil.Tile("5p"))
	sendMsg(r, host, actionMsg("discard-5p", "discard", intPtr(tile5p)))
	responding := host.waitSnapshot("seat 1 can peng", func(s protocol.Snapshot) bool {
		return s.TurnPhase == string(game.PhaseResponding) && s.LastDiscard != nil && s.LastDiscard.Tile == tile5p
	})
	_ = responding
	// Seat 1 is a frozen robot. Idle past ResponseTimeout: it auto-passes,
	// the discard stays in host's river, and seat 1 (the next player after
	// seat 0) draws; no peng happens.
	after := host.waitSnapshot("auto pass", func(s protocol.Snapshot) bool {
		return s.TurnPhase == string(game.PhaseActing) && s.TurnSeat == 1 && s.LastDiscard == nil
	})
	if after.Snapshot.LastDiscard != nil {
		t.Fatalf("last discard should be cleared after pass: %+v", after.Snapshot.LastDiscard)
	}
	if len(after.Snapshot.Players[1].Melds) != 0 {
		t.Fatal("seat 1 must not have penged on a timeout")
	}
	if got := after.Snapshot.Players[0].Discards; len(got) != 1 || got[0] != tile5p {
		t.Fatalf("discard should remain in river after pass: %v", got)
	}
	if after.Snapshot.Players[1].HandCount != 14 || after.Snapshot.Players[2].HandCount != 13 {
		t.Fatalf("hand counts after pass: seat1=%d seat2=%d", after.Snapshot.Players[1].HandCount, after.Snapshot.Players[2].HandCount)
	}
}

func TestHostEndMidRoundKeepsKongPointsWithoutRoundRecord(t *testing.T) {
	// Host (dealer) holds four 1m; an gang 1m pays 6 from the other seats
	// immediately: [6,-2,-2,-2]. Ending the match right afterwards keeps
	// those kong points but writes no round row for the unfinished round.
	hands := [4][]core.Tile{
		testutil.Tiles(t, "1111m 234m 567m 88s 9s"),
		testutil.Tiles(t, "345m 678m 345s 678s 2p"),
		testutil.Tiles(t, "456m 789m 456s 789s 3p"),
		testutil.Tiles(t, "345m 678m 234s 567s 4p"),
	}
	m, st, r, host, _, _ := rigMatch(t, nil, hands, testutil.Tile("9p"), nil, []core.Tile{testutil.Tile("5p")})
	start := host.snapshot()
	if start.Totals != ([4]int{}) || len(start.Players[0].Melds) != 0 {
		t.Fatalf("unexpected initial totals/melds: %v / %+v", start.Totals, start.Players[0].Melds)
	}
	tile1m := int(testutil.Tile("1m"))
	sendMsg(r, host, actionMsg("angang-1m", "angang", intPtr(tile1m)))
	afterKong := host.waitSnapshot("angang applied", func(s protocol.Snapshot) bool {
		return s.Version > start.Version && len(s.Players[0].Melds) == 1
	})
	if afterKong.Snapshot.Players[0].Melds[0].Kind != "an_gang" || afterKong.Snapshot.Players[0].Melds[0].Tile != tile1m {
		t.Fatalf("meld = %+v", afterKong.Snapshot.Players[0].Melds)
	}
	// Live totals include the kong payment immediately.
	if afterKong.Snapshot.Totals != ([4]int{6, -2, -2, -2}) {
		t.Fatalf("live totals after angang = %v, want [6 -2 -2 -2]", afterKong.Snapshot.Totals)
	}
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientEndMatch, RequestID: "end-now"})
	settled := host.waitSnapshot("settled mid-round", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhaseSettled && s.Settlement != nil
	})
	sv := settled.Snapshot.Settlement
	if len(sv.Rounds) != 0 {
		t.Fatalf("unfinished round must not be recorded in rounds: %+v", sv.Rounds)
	}
	if sv.Carryover != ([4]int{6, -2, -2, -2}) || sv.Ranking[0].Seat != 0 || sv.Ranking[0].Score != 6 {
		t.Fatalf("settlement carryover/ranking = %v / %+v", sv.Carryover, sv.Ranking)
	}
	if settled.Snapshot.Totals != ([4]int{6, -2, -2, -2}) {
		t.Fatalf("settled totals = %v", settled.Snapshot.Totals)
	}
	if sv.EndedBy != "房主" || sv.MatchID <= 0 {
		t.Fatalf("settlement metadata = %+v", sv)
	}
	// Persisted history: finished match, no rounds, final scores include kongs,
	// carryover explains the difference.
	all, err := st.HistoryByRoom(t.Context(), settled.Snapshot.Code, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 1 {
		t.Fatalf("matches = %d, want 1", len(all))
	}
	mh := all[0]
	if mh.Status != "finished" || mh.EndedBy != "房主" || len(mh.Rounds) != 0 {
		t.Fatalf("history match = %+v", mh)
	}
	if mh.FinalScores != ([4]int{6, -2, -2, -2}) || mh.Carryover != ([4]int{6, -2, -2, -2}) {
		t.Fatalf("history final=%v carryover=%v", mh.FinalScores, mh.Carryover)
	}
	// King points are not a "round": standings reflect cumulative totals.
	_ = m
}

func TestErrorHelpers(t *testing.T) {
	if !errors.Is(game.ErrRoundOver, game.ErrRoundOver) {
		t.Fatal("sanity")
	}
	cases := []struct {
		err  error
		code string
	}{
		{game.ErrTileNotInHand, protocol.ErrTileNotInHand},
		{game.ErrCannotWin, protocol.ErrCannotWin},
		{game.ErrCannotPeng, protocol.ErrCannotPeng},
		{game.ErrCannotGang, protocol.ErrCannotGang},
		{game.ErrWallEmpty, protocol.ErrWallEmpty},
		{game.ErrInvalidAction, protocol.ErrInvalidAction},
		{game.ErrNotYourTurn, protocol.ErrStaleAction},
		{game.ErrWrongPhase, protocol.ErrStaleAction},
		{game.ErrNotEligible, protocol.ErrStaleAction},
		{game.ErrRoundOver, protocol.ErrStaleAction},
	}
	for _, tc := range cases {
		if code, msg := gameErrInfo(tc.err); code != tc.code || msg == "" {
			t.Errorf("gameErrInfo(%v) = %s,%q; want %s", tc.err, code, msg, tc.code)
		}
	}
	for _, e := range []error{game.ErrNotYourTurn, game.ErrWrongPhase, game.ErrNotEligible, game.ErrRoundOver} {
		if !isStaleError(e) {
			t.Errorf("%v should be stale", e)
		}
	}
	if isStaleError(game.ErrCannotGang) {
		t.Error("cannot gang is not a stale action")
	}
}
