package game

import (
	"errors"
	"math/rand"
	"testing"

	"mahjong/internal/core"
	"mahjong/internal/rules"
)

func baseHands(t *testing.T) [4][]core.Tile {
	t.Helper()
	return [4][]core.Tile{
		tiles(t, "123m 456m 789s 123p 5p"),
		tiles(t, "234m 567m 345s 678s 2p"),
		tiles(t, "234m 678m 456s 789s 3p"),
		tiles(t, "345m 789m 567s 123s 4p"),
	}
}

func TestNewRoundDealsAndDealerCanSelfDraw(t *testing.T) {
	hands := baseHands(t)
	// Dealer (seat 0) receives a second 5p and completes 平胡.
	wall := rigWall(t, hands, tileFromCode("5p"), nil, nil)
	st, events, err := NewRound(wall, 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) < 2 || events[0].Type != "round_start" {
		t.Fatalf("unexpected opening events: %+v", events)
	}
	if st.Phase != PhaseActing || st.Turn != 0 || !st.HasDrawn || st.DrawnTile != int(tileFromCode("5p")) {
		t.Fatalf("unexpected initial state: phase=%s turn=%d drawn=%d", st.Phase, st.Turn, st.DrawnTile)
	}
	if st.Wall.Remaining() != 83 {
		t.Fatalf("wall remaining = %d, want 83", st.Wall.Remaining())
	}
	if got := st.HandCount(0); got != 14 {
		t.Fatalf("dealer hand count = %d, want 14", got)
	}
	for seat := 1; seat < 4; seat++ {
		if got := st.HandCount(seat); got != 13 {
			t.Fatalf("seat %d hand count = %d, want 13", seat, got)
		}
	}
	if len(st.HandTiles(0)) != 14 {
		t.Fatal("HandTiles should return 14 tiles for dealer")
	}
	opts := st.AvailableActions(0)
	if !hasOption(opts, ActionSelfDraw, -1) || !hasOption(opts, ActionDiscard, -1) {
		t.Fatalf("dealer options = %+v, want self_draw and discard", opts)
	}
	if len(st.AvailableActions(1)) != 0 {
		t.Fatal("non-dealer must have no options during dealer turn")
	}

	if _, err := st.Apply(1, Action{Kind: ActionSelfDraw}); !errors.Is(err, ErrNotYourTurn) {
		t.Fatalf("wrong seat self_draw err = %v", err)
	}
	ev, err := st.Apply(0, Action{Kind: ActionSelfDraw})
	if err != nil {
		t.Fatal(err)
	}
	if len(ev) != 1 || ev[0].Type != "self_draw" || ev[0].Seat != 0 {
		t.Fatalf("self_draw events = %+v", ev)
	}
	res := st.Result
	if res == nil || res.WinnerSeat != 0 || res.HandType != rules.HandPingHu || res.Fan != 1 || res.HandName != "平胡" {
		t.Fatalf("result = %+v", res)
	}
	if res.ScoreDeltas != [4]int{3, -1, -1, -1} {
		t.Fatalf("score deltas = %v, want [3 -1 -1 -1]", res.ScoreDeltas)
	}
	if st.Phase != PhaseEnded || len(res.WinningHand) != 14 || len(st.AvailableActions(0)) != 0 {
		t.Fatalf("ended state invalid: phase=%s hand=%d opts=%v", st.Phase, len(res.WinningHand), st.AvailableActions(0))
	}
	if _, err := st.Apply(0, Action{Kind: ActionDiscard, Tile: 0}); !errors.Is(err, ErrRoundOver) {
		t.Fatalf("action after end err = %v, want ErrRoundOver", err)
	}
}

func TestSelfDrawBigHandDoesNotDoubleAndPaysFan(t *testing.T) {
	hands := [4][]core.Tile{
		tiles(t, "111m 222m 333m 444m 5m"),
		tiles(t, "123s 456s 789s 234p 6p"),
		tiles(t, "234s 567s 345p 678p 7p"),
		tiles(t, "345s 678s 456p 789p 8p"),
	}
	wall := rigWall(t, hands, tileFromCode("5m"), nil, nil)
	st, _, err := NewRound(wall, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Apply(0, Action{Kind: ActionSelfDraw}); err != nil {
		t.Fatal(err)
	}
	res := st.Result
	if res.HandType != rules.HandQingYiSePengPengHu || res.Fan != 4 {
		t.Fatalf("result = %+v, want 清一色碰碰胡 4", res)
	}
	// Each of the three opponents pays 4; no extra self-draw doubling.
	if res.ScoreDeltas != [4]int{12, -4, -4, -4} {
		t.Fatalf("score deltas = %v, want [12 -4 -4 -4]", res.ScoreDeltas)
	}
}

func TestDealerMayDiscardInsteadOfWinningAndTurnAdvances(t *testing.T) {
	hands := baseHands(t)
	wall := rigWall(t, hands, tileFromCode("5p"), nil, nil)
	st, _, err := NewRound(wall, 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Apply(0, Action{Kind: ActionDiscard, Tile: tileFromCode("5p")}); err != nil {
		t.Fatal(err)
	}
	if st.Phase != PhaseActing || st.Turn != 1 || len(st.PendingSeats()) != 1 || st.PendingSeats()[0] != 1 {
		t.Fatalf("after discard: phase=%s turn=%d pending=%v", st.Phase, st.Turn, st.PendingSeats())
	}
	if len(st.Discards[0]) != 1 || st.Discards[0][0] != tileFromCode("5p") {
		t.Fatalf("discard river = %v", st.Discards[0])
	}
	if st.HandCount(1) != 14 || st.DrawnTile < 0 || !st.HasDrawn {
		t.Fatalf("seat 1 should have drawn: count=%d drawn=%d hasDrawn=%v", st.HandCount(1), st.DrawnTile, st.HasDrawn)
	}
}

func TestPengFlow(t *testing.T) {
	hands := [4][]core.Tile{
		tiles(t, "123m 456m 789s 11m 9p 8p"), // 13; opening draw 5p discarded
		tiles(t, "55p 123m 456m 789s E 9s"),
		tiles(t, "234m 567m 345s 678s 2p"),
		tiles(t, "345m 678m 456s 789s 3p"),
	}
	wall := rigWall(t, hands, tileFromCode("5p"), nil, nil)
	st, _, err := NewRound(wall, 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	discard5p := Action{Kind: ActionDiscard, Tile: tileFromCode("5p")}
	if _, err := st.Apply(0, discard5p); err != nil {
		t.Fatal(err)
	}
	if st.Phase != PhaseResponding || st.LastDiscard == nil || st.LastDiscard.Seat != 0 || st.LastDiscard.Tile != tileFromCode("5p") {
		t.Fatalf("expected responding to 5p, phase=%s last=%+v", st.Phase, st.LastDiscard)
	}
	if got := st.PendingSeats(); len(got) != 1 || got[0] != 1 {
		t.Fatalf("pending = %v, want [1]", got)
	}
	if len(st.AvailableActions(0)) != 0 {
		t.Fatal("discarder must not respond to own discard")
	}
	opts := st.AvailableActions(1)
	if !hasOption(opts, ActionPeng, -1) || !hasOption(opts, ActionPass, -1) || hasOption(opts, ActionMingGang, -1) {
		t.Fatalf("seat 1 response options = %+v", opts)
	}
	wallBefore := st.Wall.Remaining()
	if _, err := st.Apply(2, Action{Kind: ActionPass}); !errors.Is(err, ErrNotEligible) {
		t.Fatalf("non-eligible pass err = %v", err)
	}
	if _, err := st.Apply(0, Action{Kind: ActionPeng}); !errors.Is(err, ErrNotEligible) {
		t.Fatalf("discarder peng err = %v", err)
	}
	if _, err := st.Apply(1, Action{Kind: ActionPeng}); err != nil {
		t.Fatal(err)
	}
	if st.Phase != PhaseActing || st.Turn != 1 || st.HasDrawn || st.DrawnTile != -1 {
		t.Fatalf("after peng: phase=%s turn=%d hasDrawn=%v drawn=%d", st.Phase, st.Turn, st.HasDrawn, st.DrawnTile)
	}
	if len(st.Melds[1]) != 1 || st.Melds[1][0] != (rules.Meld{Kind: rules.MeldPeng, Tile: tileFromCode("5p"), From: 0}) {
		t.Fatalf("meld = %+v", st.Melds[1])
	}
	if st.HandCount(1) != 11 {
		t.Fatalf("hand count after peng = %d, want 11", st.HandCount(1))
	}
	if len(st.Discards[0]) != 0 {
		t.Fatalf("claimed tile should be removed from river: %v", st.Discards[0])
	}
	if st.Wall.Remaining() != wallBefore {
		t.Fatal("peng must not draw from the wall")
	}
	// After a peng there was no draw, so only a discard is offered, even if
	// the tiles happen to form a winning shape.
	opts = st.AvailableActions(1)
	if len(opts) != 1 || opts[0].Kind != ActionDiscard {
		t.Fatalf("post-peng options = %+v, want only discard", opts)
	}
	if _, err := st.Apply(1, Action{Kind: ActionSelfDraw}); !errors.Is(err, ErrWrongPhase) && !errors.Is(err, ErrCannotWin) {
		t.Fatalf("self_draw after peng err = %v", err)
	}
	if _, err := st.Apply(1, Action{Kind: ActionDiscard, Tile: tileFromCode("E")}); err != nil {
		t.Fatal(err)
	}
	if st.Phase != PhaseActing || st.Turn != 2 {
		t.Fatalf("next player should draw: phase=%s turn=%d", st.Phase, st.Turn)
	}
}

func TestPengCannotWinWithoutDraw(t *testing.T) {
	// Seat 1 holds 55p and, after penging 5p, has four sets and a pair. It
	// must still discard because self-draw requires a draw.
	st := &State{
		RoundNo:   1,
		Dealer:    0,
		Turn:      1,
		Phase:     PhaseActing,
		Wall:      wallWithBack(t),
		HasDrawn:  false,
		DrawnTile: -1,
	}
	st.Hands[1] = counts(t, "123m 456m 789s 55s")
	st.Melds[1] = []rules.Meld{meld(rules.MeldPeng, "5p", 0)}
	if rules.IsWinningHand(st.Hands[1], st.Melds[1]) {
		// 123m 456m 789s 55s + peng 5p is four sets (3 concealed + peng) and
		// pair 55s = a winning shape.
		if _, err := st.Apply(1, Action{Kind: ActionSelfDraw}); !errors.Is(err, ErrCannotWin) {
			t.Fatalf("self_draw without draw err = %v, want ErrCannotWin", err)
		}
	} else {
		t.Fatal("test setup should be a winning shape")
	}
	opts := st.AvailableActions(1)
	if len(opts) != 1 || opts[0].Kind != ActionDiscard {
		t.Fatalf("options = %+v, want only discard", opts)
	}
	// Once a real draw happens (HasDrawn true with the same shape), self-draw
	// becomes legal.
	st.HasDrawn = true
	if !hasOption(st.AvailableActions(1), ActionSelfDraw, -1) {
		t.Fatal("self_draw should be offered after a draw")
	}
}

func TestMingGangFlowAndPayments(t *testing.T) {
	hands := [4][]core.Tile{
		tiles(t, "123m 456m 789s 11m 9p 8p"),
		tiles(t, "555p 123m 456m 789s 9s"),
		tiles(t, "234m 567m 345s 678s 2p"),
		tiles(t, "345m 678m 456s 789s 3p"),
	}
	replacement := tileFromCode("1s")
	wall := rigWall(t, hands, tileFromCode("5p"), nil, []core.Tile{replacement})
	st, _, err := NewRound(wall, 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Apply(0, Action{Kind: ActionDiscard, Tile: tileFromCode("5p")}); err != nil {
		t.Fatal(err)
	}
	opts := st.AvailableActions(1)
	if !hasOption(opts, ActionPeng, -1) || !hasOption(opts, ActionMingGang, int(tileFromCode("5p"))) || !hasOption(opts, ActionPass, -1) {
		t.Fatalf("response options = %+v, want peng/minggang/pass", opts)
	}
	remainingBefore := st.Wall.Remaining()
	if _, err := st.Apply(1, Action{Kind: ActionMingGang}); err != nil {
		t.Fatal(err)
	}
	if st.Phase != PhaseActing || st.Turn != 1 || !st.HasDrawn || st.DrawnTile != int(replacement) {
		t.Fatalf("after minggang: phase=%s turn=%d hasDrawn=%v drawn=%d", st.Phase, st.Turn, st.HasDrawn, st.DrawnTile)
	}
	if st.Scores != [4]int{-1, 1, 0, 0} {
		t.Fatalf("scores = %v, want discarder pays 1", st.Scores)
	}
	if st.Wall.Remaining() != remainingBefore-1 {
		t.Fatalf("wall remaining = %d, want %d", st.Wall.Remaining(), remainingBefore-1)
	}
	if len(st.Melds[1]) != 1 || st.Melds[1][0].Kind != rules.MeldMingGang || st.Melds[1][0].From != 0 {
		t.Fatalf("meld = %+v", st.Melds[1])
	}
	if st.Hands[1][replacement] != 1 || st.Hands[1][tileFromCode("5p")] != 0 {
		t.Fatalf("hand after minggang wrong: %v", st.HandTiles(1))
	}
	if len(st.Discards[0]) != 0 {
		t.Fatalf("claimed discard should be removed: %v", st.Discards[0])
	}
	if hasOption(st.AvailableActions(1), ActionBuGang, int(tileFromCode("5p"))) {
		t.Fatal("a direct kong meld cannot be added-konged")
	}
}

func TestAnGangFlowAndPayments(t *testing.T) {
	hands := [4][]core.Tile{
		tiles(t, "1111m 234m 567m 88s 9s"),
		tiles(t, "345m 678m 345s 678s 2p"),
		tiles(t, "456m 789m 456s 789s 3p"),
		tiles(t, "345m 678m 234s 567s 4p"),
	}
	replacement := tileFromCode("5p")
	wall := rigWall(t, hands, tileFromCode("9p"), nil, []core.Tile{replacement})
	st, _, err := NewRound(wall, 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	gangTile := int(tileFromCode("1m"))
	opts := st.AvailableActions(0)
	if !hasOption(opts, ActionAnGang, gangTile) {
		t.Fatalf("options = %+v, want angang 1m", opts)
	}
	remainingBefore := st.Wall.Remaining()
	handBefore := st.HandCount(0)
	if _, err := st.Apply(0, Action{Kind: ActionAnGang, Tile: tileFromCode("1m")}); err != nil {
		t.Fatal(err)
	}
	if st.Scores != [4]int{6, -2, -2, -2} {
		t.Fatalf("scores = %v, want [6 -2 -2 -2]", st.Scores)
	}
	if st.Wall.Remaining() != remainingBefore-1 {
		t.Fatalf("wall remaining = %d, want %d", st.Wall.Remaining(), remainingBefore-1)
	}
	if st.HandCount(0) != handBefore-4+1 {
		t.Fatalf("hand count = %d, want %d", st.HandCount(0), handBefore-3)
	}
	if st.DrawnTile != int(replacement) || !st.HasDrawn || st.Turn != 0 || st.Phase != PhaseActing {
		t.Fatalf("after angang: drawn=%d hasDrawn=%v turn=%d phase=%s", st.DrawnTile, st.HasDrawn, st.Turn, st.Phase)
	}
	if len(st.Melds[0]) != 1 || st.Melds[0][0] != (rules.Meld{Kind: rules.MeldAnGang, Tile: tileFromCode("1m"), From: -1}) {
		t.Fatalf("meld = %+v", st.Melds[0])
	}
	if len(st.Discards[0]) != 0 {
		t.Fatal("concealed kong must not add a discard")
	}
}

func TestBuGangFlowAndKongBlossomScoresNormally(t *testing.T) {
	// Seat 1 has an exposed peng of 5p and holds the fourth 5p plus 9s. It
	// draws/carries a replacement 9s after adding the kong, completing
	// 123m 456m 789s 99s + kong 5p.
	wall := wallWithBack(t, tileFromCode("9s"))
	st := &State{
		RoundNo:   2,
		Dealer:    1,
		Turn:      1,
		Phase:     PhaseActing,
		Wall:      wall,
		HasDrawn:  true,
		DrawnTile: int(tileFromCode("5p")),
	}
	st.Hands[1] = counts(t, "123m 456m 789s 5p 9s")
	st.Melds[1] = []rules.Meld{meld(rules.MeldPeng, "5p", 2)}
	opts := st.AvailableActions(1)
	if !hasOption(opts, ActionBuGang, int(tileFromCode("5p"))) {
		t.Fatalf("options = %+v, want bugang 5p", opts)
	}
	if hasOption(opts, ActionSelfDraw, -1) {
		t.Fatal("setup must not already be winning")
	}
	remainingBefore := wall.Remaining()
	if _, err := st.Apply(1, Action{Kind: ActionBuGang, Tile: tileFromCode("5p")}); err != nil {
		t.Fatal(err)
	}
	if st.Scores != [4]int{-1, 3, -1, -1} {
		t.Fatalf("scores after bugang = %v, want [ -1 3 -1 -1 ]", st.Scores)
	}
	if wall.Remaining() != remainingBefore-1 || st.DrawnTile != int(tileFromCode("9s")) {
		t.Fatalf("replacement wrong: remaining=%d drawn=%d", wall.Remaining(), st.DrawnTile)
	}
	if len(st.Melds[1]) != 1 || st.Melds[1][0].Kind != rules.MeldBuGang || st.Melds[1][0].From != 2 {
		t.Fatalf("meld = %+v", st.Melds[1])
	}
	if !hasOption(st.AvailableActions(1), ActionSelfDraw, -1) {
		t.Fatalf("after replacement 9s self_draw should be available: %+v", st.AvailableActions(1))
	}
	if _, err := st.Apply(1, Action{Kind: ActionSelfDraw}); err != nil {
		t.Fatal(err)
	}
	res := st.Result
	if res == nil || res.HandType != rules.HandPingHu || res.Fan != 1 {
		t.Fatalf("result = %+v, want 平胡 1 (no kong-blossom bonus)", res)
	}
	if res.ScoreDeltas != [4]int{-2, 6, -2, -2} {
		t.Fatalf("final deltas = %v, want [-2 6 -2 -2] (bugang + self draw)", res.ScoreDeltas)
	}
	if len(res.WinningMelds) != 1 || res.WinningMelds[0].Kind != rules.MeldBuGang {
		t.Fatalf("winning melds = %+v", res.WinningMelds)
	}
}

func TestLastDiscardCannotBeClaimedAndKongScoresSurviveDraw(t *testing.T) {
	wall := wallWithBack(t)
	for i := 0; i < core.NumTiles; i++ {
		if _, ok := wall.DrawFront(); !ok {
			t.Fatal("wall exhausted early")
		}
	}
	st := &State{
		RoundNo:   3,
		Dealer:    2,
		Turn:      0,
		Phase:     PhaseActing,
		Wall:      wall,
		HasDrawn:  true,
		DrawnTile: int(tileFromCode("5p")),
		Scores:    [4]int{6, -2, -2, -2}, // e.g. an earlier concealed kong
	}
	st.Hands[0] = counts(t, "123m 456m 789s 123p 55p")
	st.Hands[1] = counts(t, "55p 234m 567m 345s 678s 9s")
	if !hasOption(st.AvailableActions(0), ActionSelfDraw, -1) {
		// Seat 0 is holding a winning hand; deliberately discard 5p anyway.
		t.Fatal("setup should be a winning hand for seat 0")
	}
	ev, err := st.Apply(0, Action{Kind: ActionDiscard, Tile: tileFromCode("5p")})
	if err != nil {
		t.Fatal(err)
	}
	if st.Phase != PhaseEnded || st.LastDiscard != nil {
		t.Fatalf("last discard must end round immediately: phase=%s last=%+v", st.Phase, st.LastDiscard)
	}
	// Seat 1 holds two 5p and could have penged a normal discard, but the
	// wall was empty so no response phase may occur.
	res := st.Result
	if res == nil || !res.IsDraw() || res.WinnerSeat != -1 || res.WallLeft != 0 || res.DealerSeat != 2 {
		t.Fatalf("draw result = %+v", res)
	}
	if res.ScoreDeltas != [4]int{6, -2, -2, -2} {
		t.Fatalf("kong scores must survive a draw: %v", res.ScoreDeltas)
	}
	if len(st.Discards[0]) != 1 || st.Discards[0][0] != tileFromCode("5p") {
		t.Fatalf("last discard should stay in river: %v", st.Discards[0])
	}
	if len(ev) < 2 || ev[len(ev)-1].Type != "draw_round" {
		t.Fatalf("events = %+v", ev)
	}
	if _, err := st.Apply(0, Action{Kind: ActionDiscard, Tile: 0}); !errors.Is(err, ErrRoundOver) {
		t.Fatalf("action after draw err = %v", err)
	}
}

func TestExhaustiveDrawWithoutKongsByPassingAllClaims(t *testing.T) {
	wall := core.NewShuffledWall(rand.New(rand.NewSource(11)))
	st, _, err := NewRound(wall, 1, 1)
	if err != nil {
		t.Fatal(err)
	}
	steps := 0
	finalDiscardChecked := false
	for st.Phase != PhaseEnded {
		steps++
		if steps > 5000 {
			t.Fatal("round did not terminate")
		}
		if st.Phase == PhaseResponding {
			// Passing does not require the wall, even if it is empty it
			// should never reach responding with an empty wall.
			for _, seat := range st.PendingSeats() {
				if _, err := st.Apply(seat, Action{Kind: ActionPass}); err != nil {
					t.Fatalf("pass failed: %v", err)
				}
			}
			if st.Phase == PhaseEnded {
				t.Fatal("exhaustive draw must happen on the final discard, not after a pass")
			}
			continue
		}
		seat := st.Turn
		remainingBefore := st.Wall.Remaining()
		// Always discard the tile just drawn (or any tile when drawn tile is
		// somehow gone). Never declare a kong or self-draw.
		discard := core.Tile(-1)
		if st.DrawnTile >= 0 && st.Hands[seat][st.DrawnTile] > 0 {
			discard = core.Tile(st.DrawnTile)
		} else {
			for t := core.Tile(0); t < core.NumTileKinds; t++ {
				if st.Hands[seat][t] > 0 {
					discard = t
					break
				}
			}
		}
		if _, err := st.Apply(seat, Action{Kind: ActionDiscard, Tile: discard}); err != nil {
			t.Fatalf("discard failed at step %d: %v", steps, err)
		}
		if remainingBefore == 0 {
			finalDiscardChecked = true
			if st.Phase != PhaseEnded {
				t.Fatalf("discard with empty wall must end immediately, phase=%s", st.Phase)
			}
			if st.Wall.Remaining() != 0 {
				t.Fatalf("wall remaining after final discard = %d", st.Wall.Remaining())
			}
		}
	}
	if !finalDiscardChecked {
		t.Fatal("never reached an empty wall before a discard")
	}
	res := st.Result
	if res == nil || !res.IsDraw() || res.WinnerSeat != -1 || res.HandType != "" || res.Fan != 0 {
		t.Fatalf("result = %+v", res)
	}
	if res.WallLeft != 0 || res.ScoreDeltas != [4]int{} {
		t.Fatalf("draw result = %+v", res)
	}
	// The dealer's opening 14th tile plus 83 normal draws are all discarded:
	// 84 discards in total, ending with the discard of the final drawn tile.
	if got := len(st.Discards[0]) + len(st.Discards[1]) + len(st.Discards[2]) + len(st.Discards[3]); got != 84 {
		t.Fatalf("expected 84 discards in an empty-wall round, got %d", got)
	}
	// Tile conservation: no kongs were made, so every tile is in a hand or a
	// river.
	var total [core.NumTileKinds]int
	for seat := 0; seat < 4; seat++ {
		for kind, n := range st.Hands[seat] {
			total[kind] += n
		}
		for _, tile := range st.Discards[seat] {
			total[tile]++
		}
	}
	for kind, n := range total {
		if n != core.CopiesPerKind {
			t.Fatalf("tile %s conservation broken: %d copies", core.Tile(kind).Code(), n)
		}
	}
}

func TestDiscardAfterNonEmptyWallStillAllowsResponses(t *testing.T) {
	// Remaining wall = 1: a discard can still be claimed. Only when the wall
	// is exhausted at discard time is the round over.
	wall := wallWithBack(t)
	for i := 0; i < core.NumTiles-1; i++ {
		wall.DrawFront()
	}
	st := &State{
		RoundNo:   1,
		Dealer:    0,
		Turn:      0,
		Phase:     PhaseActing,
		Wall:      wall,
		HasDrawn:  true,
		DrawnTile: int(tileFromCode("5p")),
	}
	st.Hands[0] = counts(t, "123m 456m 789s 123p 9p 5p") // 14; not a win with 9p extra
	st.Hands[1] = counts(t, "55p 234m 567m 345s 678s 9s")
	if _, err := st.Apply(0, Action{Kind: ActionDiscard, Tile: tileFromCode("5p")}); err != nil {
		t.Fatal(err)
	}
	if st.Phase != PhaseResponding || len(st.PendingSeats()) != 1 || st.PendingSeats()[0] != 1 {
		t.Fatalf("with one wall tile left the discard is claimable: phase=%s pending=%v", st.Phase, st.PendingSeats())
	}
	if _, err := st.Apply(1, Action{Kind: ActionPass}); err != nil {
		t.Fatal(err)
	}
	if st.Phase != PhaseActing || st.Turn != 1 || st.Wall.Remaining() != 0 {
		t.Fatalf("after pass seat 1 draws the last tile: phase=%s turn=%d wall=%d", st.Phase, st.Turn, st.Wall.Remaining())
	}
	if _, err := st.Apply(1, Action{Kind: ActionDiscard, Tile: core.Tile(st.DrawnTile)}); err != nil {
		t.Fatal(err)
	}
	if st.Phase != PhaseEnded || st.Result == nil || !st.Result.IsDraw() {
		t.Fatalf("discard of last drawn tile must end in draw: phase=%s result=%+v", st.Phase, st.Result)
	}
}

func TestAtMostOneSeatCanClaimADiscard(t *testing.T) {
	// Only three copies of the discarded kind remain among the other seats.
	for a := 0; a <= 3; a++ {
		for b := 0; b <= 3-a; b++ {
			c := 3 - a - b
			eligible := 0
			for _, n := range []int{a, b, c} {
				if n >= 2 {
					eligible++
				}
			}
			if eligible > 1 {
				t.Fatalf("distribution (%d,%d,%d) allows %d claimants", a, b, c, eligible)
			}
		}
	}
}

func TestIllegalActionsAreRejectedWithoutMutation(t *testing.T) {
	hands := baseHands(t)
	// A non-winning opening draw so self_draw is illegal.
	wall := rigWall(t, hands, tileFromCode("9m"), nil, nil)
	st, _, err := NewRound(wall, 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	if hasOption(st.AvailableActions(0), ActionSelfDraw, -1) {
		t.Fatal("test setup must not be a winning hand")
	}
	before := st.HandCount(0)
	cases := []struct {
		name string
		seat int
		act  Action
		want error
	}{
		{"out of turn discard", 1, Action{Kind: ActionDiscard, Tile: tileFromCode("2m")}, ErrNotYourTurn},
		{"discard not in hand", 0, Action{Kind: ActionDiscard, Tile: tileFromCode("7m")}, ErrTileNotInHand},
		{"self draw without win", 0, Action{Kind: ActionSelfDraw}, ErrCannotWin},
		{"angang without four", 0, Action{Kind: ActionAnGang, Tile: tileFromCode("1m")}, ErrCannotGang},
		{"bugang without peng", 0, Action{Kind: ActionBuGang, Tile: tileFromCode("5p")}, ErrCannotGang},
		{"peng during acting", 0, Action{Kind: ActionPeng}, ErrWrongPhase},
		{"minggang during acting", 0, Action{Kind: ActionMingGang}, ErrWrongPhase},
		{"pass during acting", 0, Action{Kind: ActionPass}, ErrWrongPhase},
		{"unknown action", 0, Action{Kind: ActionKind("chi")}, ErrInvalidAction},
		{"bad seat", -1, Action{Kind: ActionDiscard, Tile: 0}, ErrInvalidAction},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := st.Apply(tc.seat, tc.act); !errors.Is(err, tc.want) {
				t.Fatalf("err = %v, want %v", err, tc.want)
			}
			if st.HandCount(0) != before || st.Phase != PhaseActing || st.Turn != 0 {
				t.Fatal("state changed after rejected action")
			}
		})
	}
	// Invalid discard tile value -1 or 34.
	for _, bad := range []core.Tile{-1, 34} {
		if _, err := st.Apply(0, Action{Kind: ActionDiscard, Tile: bad}); !errors.Is(err, ErrTileNotInHand) {
			t.Fatalf("discard %d err = %v", bad, err)
		}
	}
}

func TestKongDisallowedWhenWallEmpty(t *testing.T) {
	wall := wallWithBack(t)
	for i := 0; i < core.NumTiles; i++ {
		wall.DrawFront()
	}
	st := &State{
		RoundNo:   1,
		Dealer:    0,
		Turn:      0,
		Phase:     PhaseActing,
		Wall:      wall,
		HasDrawn:  true,
		DrawnTile: int(tileFromCode("9p")),
	}
	st.Hands[0] = counts(t, "1111m 234m 567m 88s 9p")
	opts := st.AvailableActions(0)
	if hasOption(opts, ActionAnGang, int(tileFromCode("1m"))) {
		t.Fatalf("angang must not be offered with an empty wall: %+v", opts)
	}
	if _, err := st.Apply(0, Action{Kind: ActionAnGang, Tile: tileFromCode("1m")}); !errors.Is(err, ErrWallEmpty) {
		t.Fatalf("angang with empty wall err = %v, want ErrWallEmpty", err)
	}
	if st.Hands[0][tileFromCode("1m")] != 4 || len(st.Melds[0]) != 0 || st.Scores != [4]int{} {
		t.Fatal("rejected kong must not mutate state")
	}
	// Added kong with empty wall is also rejected.
	st.Melds[1] = []rules.Meld{meld(rules.MeldPeng, "5p", 0)}
	st.Hands[1] = counts(t, "5p 123m 456m 789s 23s 9s")
	st.Turn = 1
	if _, err := st.Apply(1, Action{Kind: ActionBuGang, Tile: tileFromCode("5p")}); !errors.Is(err, ErrWallEmpty) {
		t.Fatalf("bugang with empty wall err = %v, want ErrWallEmpty", err)
	}
	if st.Hands[1][tileFromCode("5p")] != 1 || st.Melds[1][0].Kind != rules.MeldPeng {
		t.Fatal("rejected bugang must not mutate state")
	}
}

func TestApplyPassWhenOnlyResponderAdvancesTurn(t *testing.T) {
	hands := [4][]core.Tile{
		tiles(t, "123m 456m 789s 11m 9p 8p"),
		tiles(t, "55p 123m 456m 789s E 9s"),
		tiles(t, "234m 567m 345s 678s 2p"),
		tiles(t, "345m 678m 456s 789s 3p"),
	}
	wall := rigWall(t, hands, tileFromCode("5p"), nil, nil)
	st, _, err := NewRound(wall, 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Apply(0, Action{Kind: ActionDiscard, Tile: tileFromCode("5p")}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Apply(1, Action{Kind: ActionPass}); err != nil {
		t.Fatal(err)
	}
	if st.Phase != PhaseActing || st.Turn != 1 || st.LastDiscard != nil {
		t.Fatalf("after pass: phase=%s turn=%d last=%+v", st.Phase, st.Turn, st.LastDiscard)
	}
	if len(st.Discards[0]) != 1 {
		t.Fatalf("passed discard must remain in river: %v", st.Discards[0])
	}
	if st.HandCount(1) != 14 {
		t.Fatalf("seat 1 should have drawn and hold 14, got %d", st.HandCount(1))
	}
}
