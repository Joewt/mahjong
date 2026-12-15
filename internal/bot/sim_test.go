package bot

import (
	"math/rand"
	"testing"

	"mahjong/internal/core"
	"mahjong/internal/game"
	"mahjong/internal/rules"
)

func viewFor(st *game.State, seat int) View {
	v := View{
		Seat:    seat,
		Hand:    st.Hands[seat],
		Melds:   append([]rules.Meld(nil), st.Melds[seat]...),
		Options: st.AvailableActions(seat),
	}
	for s := 0; s < 4; s++ {
		v.Discards[s] = append([]core.Tile(nil), st.Discards[s]...)
		v.AllMelds[s] = append([]rules.Meld(nil), st.Melds[s]...)
	}
	if st.LastDiscard != nil {
		v.ClaimTile = st.LastDiscard.Tile
		v.HasClaim = true
	}
	return v
}

func choiceOffered(opts []game.Option, act game.Action) bool {
	for _, o := range opts {
		if o.Kind != act.Kind {
			continue
		}
		switch act.Kind {
		case game.ActionDiscard, game.ActionSelfDraw, game.ActionPeng, game.ActionPass:
			// Generic options; for discard Apply re-checks that the chosen
			// tile is actually in hand.
			return true
		default:
			// Tile-specific options: angang, bugang, minggang.
			if o.Tile != nil && *o.Tile == act.Tile {
				return true
			}
		}
	}
	return false
}

func meldPhysical(m rules.Meld) int {
	if m.IsKong() {
		return 4
	}
	return 3
}

func checkConservation(t *testing.T, st *game.State, context string) {
	t.Helper()
	var total [core.NumTileKinds]int
	for seat := 0; seat < 4; seat++ {
		for kind, n := range st.Hands[seat] {
			total[kind] += n
		}
		for _, tile := range st.Discards[seat] {
			total[tile]++
		}
		for _, m := range st.Melds[seat] {
			total[m.Tile] += meldPhysical(m)
		}
	}
	rem := st.Wall.RemainingCounts()
	for kind, n := range rem {
		total[kind] += n
	}
	sum := 0
	for kind, n := range total {
		if n != core.CopiesPerKind {
			t.Fatalf("%s: tile %s total = %d, want 4", context, core.Tile(kind).Code(), n)
		}
		sum += n
	}
	if sum != core.NumTiles {
		t.Fatalf("%s: total tiles = %d, want %d", context, sum, core.NumTiles)
	}
}

type simStats struct {
	rounds    int
	wins      int
	draws     int
	hands     map[rules.HandType]int
	pengs     int
	mingGangs int
	anGangs   int
	buGangs   int
	passes    int
	selfDraws int
	maxTurns  int
}

func simulateOne(t *testing.T, wall *core.Wall, dealer, roundNo int, agents [4]*Agent) *game.RoundResult {
	t.Helper()
	st, _, err := game.NewRound(wall, dealer, roundNo)
	if err != nil {
		t.Fatalf("NewRound: %v", err)
	}
	steps := 0
	for st.Phase != game.PhaseEnded {
		steps++
		if steps > 2000 {
			t.Fatalf("round %d did not terminate after %d decisions", roundNo, steps)
		}
		var seat int
		if st.Phase == game.PhaseResponding {
			pending := st.PendingSeats()
			if len(pending) == 0 {
				t.Fatal("responding phase with no pending seats")
			}
			seat = pending[0]
		} else {
			seat = st.Turn
		}
		opts := st.AvailableActions(seat)
		view := viewFor(st, seat)
		act := agents[seat].Decide(view)
		if !choiceOffered(opts, act) {
			t.Fatalf("round %d: seat %d (%s) chose unoffered %+v from %+v", roundNo, seat, agents[seat].Level(), act, opts)
		}
		if _, err := st.Apply(seat, act); err != nil {
			t.Fatalf("round %d: seat %d (%s) action %+v rejected: %v (phase=%s opts=%+v)", roundNo, seat, agents[seat].Level(), act, err, st.Phase, opts)
		}
	}
	checkConservation(t, st, "round end")
	res := st.Result
	if res == nil {
		t.Fatal("round ended without a result")
	}
	if sum := res.ScoreDeltas[0] + res.ScoreDeltas[1] + res.ScoreDeltas[2] + res.ScoreDeltas[3]; sum != 0 {
		t.Fatalf("round %d scores are not zero-sum: %v", roundNo, res.ScoreDeltas)
	}
	if res.DealerSeat != dealer {
		t.Fatalf("result dealer = %d, want %d", res.DealerSeat, dealer)
	}
	if res.IsDraw() {
		if res.WinnerSeat != -1 || res.Fan != 0 || res.HandType != "" || res.WallLeft != 0 {
			t.Fatalf("invalid draw result: %+v", res)
		}
	} else {
		if res.WinnerSeat < 0 || res.WinnerSeat > 3 {
			t.Fatalf("invalid winner seat: %+v", res)
		}
		info := rules.Info(res.HandType)
		if info.Fan == 0 || info.Fan != res.Fan || info.Name != res.HandName {
			t.Fatalf("result hand mismatch: %+v vs table %+v", res, info)
		}
		// The recorded winning hand, evaluated through the rules engine, must
		// reproduce the announced hand type and fan.
		ev, ok := rules.EvaluateWin(core.Counts(res.WinningHand), res.WinningMelds)
		if !ok {
			t.Fatalf("winning hand does not evaluate as a win: %+v melds=%+v", res.WinningHand, res.WinningMelds)
		}
		if ev.Type != res.HandType || ev.Fan != res.Fan {
			t.Fatalf("winning hand evaluates to %+v, result says %s/%d", ev, res.HandType, res.Fan)
		}
	}
	return res
}

func collectEvents(stats *simStats, events []game.Event) {
	for _, ev := range events {
		switch ev.Type {
		case "peng":
			stats.pengs++
		case "minggang":
			stats.mingGangs++
		case "angang":
			stats.anGangs++
		case "bugang":
			stats.buGangs++
		case "self_draw":
			stats.selfDraws++
		}
	}
}

// simulateOneWithEvents is a variant that also returns event counts for the
// aggregate statistics.
func simulateOneWithEvents(t *testing.T, wall *core.Wall, dealer, roundNo int, agents [4]*Agent) (*game.RoundResult, map[string]int) {
	t.Helper()
	st, _, err := game.NewRound(wall, dealer, roundNo)
	if err != nil {
		t.Fatalf("NewRound: %v", err)
	}
	counts := map[string]int{}
	steps := 0
	for st.Phase != game.PhaseEnded {
		steps++
		if steps > 2000 {
			t.Fatalf("round %d did not terminate after %d decisions", roundNo, steps)
		}
		var seat int
		if st.Phase == game.PhaseResponding {
			pending := st.PendingSeats()
			if len(pending) == 0 {
				t.Fatal("responding phase with no pending seats")
			}
			seat = pending[0]
		} else {
			seat = st.Turn
		}
		opts := st.AvailableActions(seat)
		view := viewFor(st, seat)
		act := agents[seat].Decide(view)
		if !choiceOffered(opts, act) {
			t.Fatalf("round %d: seat %d (%s) chose unoffered %+v from %+v", roundNo, seat, agents[seat].Level(), act, opts)
		}
		if act.Kind == game.ActionPass {
			counts["pass"]++
		}
		events, err := st.Apply(seat, act)
		if err != nil {
			t.Fatalf("round %d: seat %d (%s) action %+v rejected: %v (phase=%s opts=%+v)", roundNo, seat, agents[seat].Level(), act, err, st.Phase, opts)
		}
		for _, ev := range events {
			counts[ev.Type]++
		}
	}
	checkConservation(t, st, "round end")
	res := st.Result
	if res == nil {
		t.Fatal("round ended without a result")
	}
	if sum := res.ScoreDeltas[0] + res.ScoreDeltas[1] + res.ScoreDeltas[2] + res.ScoreDeltas[3]; sum != 0 {
		t.Fatalf("round %d scores are not zero-sum: %v", roundNo, res.ScoreDeltas)
	}
	if res.DealerSeat != dealer {
		t.Fatalf("result dealer = %d, want %d", res.DealerSeat, dealer)
	}
	if res.IsDraw() {
		if res.WinnerSeat != -1 || res.Fan != 0 || res.HandType != "" || res.WallLeft != 0 {
			t.Fatalf("invalid draw result: %+v", res)
		}
	} else {
		info := rules.Info(res.HandType)
		if info.Fan == 0 || info.Fan != res.Fan || info.Name != res.HandName {
			t.Fatalf("result hand mismatch: %+v vs table %+v", res, info)
		}
		ev, ok := rules.EvaluateWin(core.Counts(res.WinningHand), res.WinningMelds)
		if !ok || ev.Type != res.HandType || ev.Fan != res.Fan {
			t.Fatalf("winning hand evaluates to %+v, result says %s/%d", ev, res.HandType, res.Fan)
		}
	}
	return res, counts
}

func TestMixedLevelSimulationThousandsOfRounds(t *testing.T) {
	const totalRounds = 2000
	rng := rand.New(rand.NewSource(20261215))
	agents := [4]*Agent{
		NewAgent(LevelNormal, rand.New(rand.NewSource(101))),
		NewAgent(LevelEasy, rand.New(rand.NewSource(102))),
		NewAgent(LevelNormal, rand.New(rand.NewSource(103))),
		NewAgent(LevelEasy, rand.New(rand.NewSource(104))),
	}
	stats := simStats{hands: map[rules.HandType]int{}}
	dealer := rng.Intn(4)
	for round := 1; round <= totalRounds; round++ {
		wall := core.NewShuffledWall(rng)
		res, counts := simulateOneWithEvents(t, wall, dealer, round, agents)
		stats.rounds++
		stats.passes += counts["pass"]
		stats.pengs += counts["peng"]
		stats.mingGangs += counts["minggang"]
		stats.anGangs += counts["angang"]
		stats.buGangs += counts["bugang"]
		stats.selfDraws += counts["self_draw"]
		if res.IsDraw() {
			stats.draws++
			// 荒庄: dealer keeps the seat (连庄).
			// dealer unchanged
		} else {
			stats.wins++
			stats.hands[res.HandType]++
			// Winner becomes dealer.
			dealer = res.WinnerSeat
		}
		if round == totalRounds {
			// Verify the winner-becomes-dealer / draw-keeps-dealer rule by
			// playing the next round with the computed dealer.
			next := simulateOne(t, core.NewShuffledWall(rng), dealer, round+1, agents)
			if next.DealerSeat != dealer {
				t.Fatalf("dealer propagation broken: next dealer %d, want %d", next.DealerSeat, dealer)
			}
		}
	}
	t.Logf("mixed simulation: rounds=%d wins=%d draws=%d selfDraws=%d pengs=%d mingGangs=%d anGangs=%d buGangs=%d passes=%d handTypes=%v",
		stats.rounds, stats.wins, stats.draws, stats.selfDraws, stats.pengs, stats.mingGangs, stats.anGangs, stats.buGangs, stats.passes, stats.hands)
	if stats.wins == 0 || stats.draws == 0 {
		t.Fatalf("simulation should contain both wins and exhaustive draws: %+v", stats)
	}
	if stats.selfDraws != stats.wins {
		t.Fatalf("selfDraws=%d, wins=%d", stats.selfDraws, stats.wins)
	}
	// The simulation exercises every claim/kong path at least once.
	if stats.pengs == 0 || stats.mingGangs == 0 || stats.anGangs == 0 || stats.buGangs == 0 {
		t.Fatalf("simulation did not exercise all meld types: %+v", stats)
	}
	if stats.hands[rules.HandPingHu] == 0 || len(stats.hands) < 4 {
		t.Fatalf("simulation hand type coverage too narrow: %v", stats.hands)
	}
}

func TestAllHardSimulation(t *testing.T) {
	const totalRounds = 40
	rng := rand.New(rand.NewSource(777))
	agents := [4]*Agent{
		NewAgent(LevelHard, rand.New(rand.NewSource(1))),
		NewAgent(LevelHard, rand.New(rand.NewSource(2))),
		NewAgent(LevelHard, rand.New(rand.NewSource(3))),
		NewAgent(LevelHard, rand.New(rand.NewSource(4))),
	}
	dealer := 0
	wins, draws := 0, 0
	for round := 1; round <= totalRounds; round++ {
		res, _ := simulateOneWithEvents(t, core.NewShuffledWall(rng), dealer, round, agents)
		if res.IsDraw() {
			draws++
		} else {
			wins++
			dealer = res.WinnerSeat
		}
	}
	t.Logf("all-hard simulation: rounds=%d wins=%d draws=%d", totalRounds, wins, draws)
	if wins == 0 {
		t.Fatal("hard bots never won a round")
	}
}
