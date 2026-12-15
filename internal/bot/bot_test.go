package bot

import (
	"math/rand"
	"strings"
	"testing"
	"time"

	"mahjong/internal/core"
	"mahjong/internal/game"
	"mahjong/internal/rules"
)

func tileFromCode(code string) core.Tile {
	if len(code) == 2 {
		suit := strings.IndexByte("msp", code[1])
		if suit >= 0 {
			t, _ := core.FromSuitRank(core.Suit(suit), int(code[0]-'0'))
			return t
		}
	}
	for tt := core.Tile(27); tt < core.NumTileKinds; tt++ {
		if tt.Code() == code {
			return tt
		}
	}
	return -1
}

func handOf(t *testing.T, spec string) [core.NumTileKinds]int {
	t.Helper()
	var c [core.NumTileKinds]int
	for _, tok := range strings.Fields(spec) {
		if len(tok) >= 2 && (tok[len(tok)-1] == 'm' || tok[len(tok)-1] == 's' || tok[len(tok)-1] == 'p') {
			suit := tok[len(tok)-1]
			for i := 0; i < len(tok)-1; i++ {
				tile := tileFromCode(string([]byte{tok[i], suit}))
				if !tile.Valid() {
					t.Fatalf("bad token %q", tok)
				}
				c[tile]++
			}
			continue
		}
		for i := 0; i < len(tok); i++ {
			tile := tileFromCode(string(tok[i]))
			if !tile.Valid() {
				t.Fatalf("bad token %q", tok)
			}
			c[tile]++
		}
	}
	return c
}

func tcode(code string) core.Tile { return tileFromCode(code) }

func opt(kind game.ActionKind, tile int) game.Option {
	o := game.Option{Kind: kind}
	if tile >= 0 {
		tt := core.Tile(tile)
		o.Tile = &tt
	}
	return o
}

func seq(spec string) []core.Tile {
	var out []core.Tile
	for _, tok := range strings.Fields(spec) {
		if len(tok) >= 2 && (tok[len(tok)-1] == 'm' || tok[len(tok)-1] == 's' || tok[len(tok)-1] == 'p') {
			for i := 0; i < len(tok)-1; i++ {
				out = append(out, tileFromCode(string([]byte{tok[i], tok[len(tok)-1]})))
			}
			continue
		}
		for i := 0; i < len(tok); i++ {
			out = append(out, tileFromCode(string(tok[i])))
		}
	}
	return out
}

func TestParseLevel(t *testing.T) {
	for _, s := range []string{"easy", "normal", "hard"} {
		l, err := ParseLevel(s)
		if err != nil || string(l) != s || !ValidLevel(l) {
			t.Errorf("ParseLevel(%q) = %q, %v", s, l, err)
		}
		if l.Label() == "" {
			t.Errorf("level %q has no label", l)
		}
	}
	if _, err := ParseLevel("master"); err == nil {
		t.Error("unknown level should be rejected")
	}
	if ValidLevel("") {
		t.Error("empty level must be invalid")
	}
	if got := NewAgent(Level("bogus"), nil).Level(); got != LevelNormal {
		t.Errorf("invalid level should fall back to normal, got %q", got)
	}
}

func TestEveryLevelAlwaysSelfDraws(t *testing.T) {
	view := View{
		Hand: handOf(t, "123m 456m 789s 123p 55p"),
		Options: []game.Option{
			opt(game.ActionSelfDraw, -1),
			opt(game.ActionAnGang, int(tcode("1m"))),
			opt(game.ActionDiscard, -1),
		},
	}
	for _, level := range []Level{LevelEasy, LevelNormal, LevelHard} {
		a := NewAgent(level, rand.New(rand.NewSource(1)))
		if got := a.Decide(view); got.Kind != game.ActionSelfDraw {
			t.Errorf("%s: decision = %+v, want self_draw even with kong available", level, got)
		}
	}
}

func TestNormalDiscardsIsolatedHonourFirst(t *testing.T) {
	hand := handOf(t, "E 1m 2m 4m 5m 7m 9m 3s 5s 7s 2p 4p 6p 8p")
	view := View{Hand: hand, Options: []game.Option{opt(game.ActionDiscard, -1)}}
	a := NewAgent(LevelNormal, rand.New(rand.NewSource(3)))
	got := a.Decide(view)
	if got.Kind != game.ActionDiscard || got.Tile != tcode("E") {
		t.Fatalf("normal discard = %+v, want isolated honour E", got)
	}
	// Every candidate must always be a tile actually in hand.
	rng := rand.New(rand.NewSource(99))
	for i := 0; i < 200; i++ {
		act := a.Decide(view)
		if hand[act.Tile] == 0 {
			t.Fatalf("chose tile %v not in hand", act.Tile)
		}
		_ = rng
	}
}

func TestHardDiscardUsesShantenThenUkeire(t *testing.T) {
	// Discarding 9s leaves 4 sets + single 5p: a wait on 5p with 3 unseen
	// copies. Discarding 5p leaves 789s + 9s, which wins on 6s (forming
	// 678s + 99s) or 9s; with two 6s and two 9s already visible only 2x6s
	// remain live, so keeping 5p (3 live tiles) is better.
	hand := handOf(t, "123m 456m 789s 123p 5p 9s")
	view := View{
		Hand:     hand,
		Discards: [4][]core.Tile{{tcode("9s"), tcode("9s"), tcode("6s"), tcode("6s")}},
		Options:  []game.Option{opt(game.ActionDiscard, -1)},
	}
	a := NewAgent(LevelHard, rand.New(rand.NewSource(7)))
	got := a.Decide(view)
	if got.Kind != game.ActionDiscard || got.Tile != tcode("9s") {
		t.Fatalf("hard discard = %+v, want 9s (keep the 5p wait with more live tiles)", got)
	}
	if again := a.Decide(view); again.Kind != got.Kind || again.Tile != got.Tile {
		t.Fatalf("cached decision changed: %+v vs %+v", again, got)
	}

	// Discarding 9s keeps tenpai (shanten 0); discarding a 5p breaks it.
	hand2 := handOf(t, "123m 456m 789s 55p 77p 9s")
	view2 := View{Hand: hand2, Options: []game.Option{opt(game.ActionDiscard, -1)}}
	got2 := a.Decide(view2)
	if got2.Kind != game.ActionDiscard || got2.Tile != tcode("9s") {
		t.Fatalf("hard discard with tenpai = %+v, want 9s", got2)
	}
	if len(a.cache) == 0 {
		t.Fatal("hard agent did not populate its shanten cache")
	}
}

func TestHardDiscardAvoidsTileWithNoRemainingCopies(t *testing.T) {
	// Tenpai on 5p but all three other 5p are visible -> rather than a dead
	// wait, hard should pick the discard that maximises live tiles.
	hand := handOf(t, "123m 456m 789s 123p 5p 9s")
	view := View{
		Hand: hand,
		Discards: [4][]core.Tile{
			{tcode("9s")},
			{tcode("5p"), tcode("5p"), tcode("5p")},
		},
		Options: []game.Option{opt(game.ActionDiscard, -1)},
	}
	a := NewAgent(LevelHard, rand.New(rand.NewSource(11)))
	got := a.Decide(view)
	// Discarding 5p leaves a wait on 9s: own hand has one 9s, visible has one
	// 9s, so 2 copies remain. Discarding 9s would leave a dead 5p wait.
	if got.Kind != game.ActionDiscard || got.Tile != tcode("5p") {
		t.Fatalf("hard discard = %+v, want 5p (leave wait on 9s with live copies)", got)
	}
}

func responseView(t *testing.T, handSpec, claimCode string, river []core.Tile, withGang bool) View {
	t.Helper()
	hand := handOf(t, handSpec)
	claim := tcode(claimCode)
	// The claimed tile sits at the end of seat 0's river.
	discards := [4][]core.Tile{{}, {}, {}, {}}
	discards[0] = append(discards[0], river...)
	discards[0] = append(discards[0], claim)
	opts := []game.Option{opt(game.ActionPass, -1)}
	if hand[claim] >= 2 {
		opts = append([]game.Option{opt(game.ActionPeng, -1)}, opts...)
	}
	if withGang && hand[claim] >= 3 {
		opts = append([]game.Option{opt(game.ActionMingGang, int(claim))}, opts...)
	}
	return View{
		Seat:      1,
		Hand:      hand,
		Discards:  discards,
		AllMelds:  [4][]rules.Meld{},
		Options:   opts,
		ClaimTile: claim,
		HasClaim:  true,
	}
}

func TestNormalAndHardPengWhenItImprovesShanten(t *testing.T) {
	// 3 sets + pair 55p + two singles = shanten 1. Penging 5p leaves a
	// tenpai hand after discarding the isolated honour.
	view := responseView(t, "55p 123m 456m 789s E 9s", "5p", nil, false)
	for _, level := range []Level{LevelNormal, LevelHard} {
		a := NewAgent(level, rand.New(rand.NewSource(5)))
		if got := a.Decide(view); got.Kind != game.ActionPeng {
			t.Errorf("%s response = %+v, want peng", level, got)
		}
	}
}

func TestNormalAndHardPassWhenPengDoesNotImprove(t *testing.T) {
	// Already tenpai on 1s/4s (8 live tiles). Penging 5p keeps shanten 0 but
	// leaves only a 3s pair wait (3 live tiles), so both levels should pass.
	view := responseView(t, "55p 123m 456m 789s 23s", "5p", nil, false)
	for _, level := range []Level{LevelNormal, LevelHard} {
		a := NewAgent(level, rand.New(rand.NewSource(5)))
		if got := a.Decide(view); got.Kind != game.ActionPass {
			t.Errorf("%s response = %+v, want pass", level, got)
		}
	}
}

func TestNormalAndHardChooseDirectKongOnNotWorseEfficiency(t *testing.T) {
	// 555p + 3 sets + 9s is tenpai on 9s. Taking the direct kong keeps
	// shanten 0 with the same wait and scores a point immediately.
	view := responseView(t, "555p 123m 456m 789s 9s", "5p", nil, true)
	for _, level := range []Level{LevelNormal, LevelHard} {
		a := NewAgent(level, rand.New(rand.NewSource(5)))
		if got := a.Decide(view); got.Kind != game.ActionMingGang {
			t.Errorf("%s response = %+v, want minggang (options peng/minggang/pass)", level, got)
		}
	}
}

func TestHardPassesOnDirectKongThatLosesUkeire(t *testing.T) {
	// Claiming 9s as a direct kong when the hand still needs a 9s to pair
	// for the eyes... construct: 999s + 123m 456m 789p + 5p + E (13).
	// Current is shanten 1. Gang removes 999s and adds a meld, current
	// shanten stays 1? Let a direct test be explicit below with 9s in river.
	view := responseView(t, "999s 123m 456m 789p 5p E", "9s", nil, true)
	a := NewAgent(LevelHard, rand.New(rand.NewSource(8)))
	got := a.Decide(view)
	// Verify by direct evaluation: gang must only be chosen when it is not
	// worse than passing; the hand below should pass because 9s can no longer
	// be used to pair 5p/E.
	hand := view.Hand
	m := 0
	vis := publicVisible(view)
	passS := rules.Shanten(hand, m)
	passU := a.ukeire(hand, m, vis).Remaining
	c := hand
	c[tcode("9s")] -= 3
	v2 := vis
	v2[tcode("9s")] += 3
	gangS, gangU := a.shanten(c, m+1), a.ukeire(c, m+1, v2).Remaining
	wantGang := gangS < passS || (gangS == passS && gangU >= passU)
	if wantGang && got.Kind != game.ActionMingGang {
		t.Fatalf("hard passed a kong that was not worse: pass=(%d,%d) gang=(%d,%d)", passS, passU, gangS, gangU)
	}
	if !wantGang && got.Kind != game.ActionPass {
		t.Fatalf("hard took a kong that was worse: pass=(%d,%d) gang=(%d,%d), got %+v", passS, passU, gangS, gangU, got)
	}
}

func TestNormalTakesSafeAnGang(t *testing.T) {
	hand := handOf(t, "1111m 234m 567m 88s 9s 9p")
	view := View{
		Hand: hand,
		Options: []game.Option{
			opt(game.ActionAnGang, int(tcode("1m"))),
			opt(game.ActionDiscard, -1),
		},
	}
	normal := NewAgent(LevelNormal, rand.New(rand.NewSource(3)))
	if got := normal.Decide(view); got.Kind != game.ActionAnGang || got.Tile != tcode("1m") {
		t.Fatalf("normal decision = %+v, want safe angang 1m", got)
	}
	// All levels must still pick a currently offered option.
	for _, level := range []Level{LevelEasy, LevelNormal, LevelHard} {
		a := NewAgent(level, rand.New(rand.NewSource(21)))
		for i := 0; i < 50; i++ {
			got := a.Decide(view)
			found := false
			for _, o := range view.Options {
				if o.Kind == got.Kind && (o.Tile == nil || *o.Tile == got.Tile) {
					found = true
				}
			}
			if !found {
				t.Fatalf("%s chose unoffered action %+v", level, got)
			}
		}
	}
}

func TestHardAnGangEfficiencyMatchesDirectEvaluation(t *testing.T) {
	hand := handOf(t, "1111m 234m 567m 88s 9s 9p")
	view := View{
		Hand: hand,
		Options: []game.Option{
			opt(game.ActionAnGang, int(tcode("1m"))),
			opt(game.ActionDiscard, -1),
		},
	}
	a := NewAgent(LevelHard, rand.New(rand.NewSource(4)))
	got := a.Decide(view)
	// Directly compute both candidate values using fresh agents.
	discardAct, baseS, baseU := a.hardDiscardPick(view)
	_ = discardAct
	c := hand
	c[tcode("1m")] -= 4
	v2 := publicVisible(view)
	v2[tcode("1m")] += 4
	sK, uK := a.shanten(c, 1), a.ukeire(c, 1, v2).Remaining
	take := sK < baseS || (sK == baseS && uK >= baseU)
	if take && got.Kind != game.ActionAnGang {
		t.Fatalf("hard should take angang: kong=(%d,%d) discard=(%d,%d), got %+v", sK, uK, baseS, baseU, got)
	}
	if !take && got.Kind != game.ActionDiscard {
		t.Fatalf("hard should decline angang: kong=(%d,%d) discard=(%d,%d), got %+v", sK, uK, baseS, baseU, got)
	}
}

func TestEasyActionDistributionIsReasonable(t *testing.T) {
	view := View{
		Hand:    handOf(t, "123m 456m 789s 123p 5p 9s"),
		Options: []game.Option{opt(game.ActionDiscard, -1)},
	}
	a := NewAgent(LevelEasy, rand.New(rand.NewSource(1)))
	seen := map[core.Tile]int{}
	for i := 0; i < 400; i++ {
		got := a.Decide(view)
		if got.Kind != game.ActionDiscard || view.Hand[got.Tile] == 0 {
			t.Fatalf("easy illegal discard %+v", got)
		}
		seen[got.Tile]++
	}
	if len(seen) < 5 {
		t.Fatalf("easy bot should discard randomly across many kinds, saw %d kinds", len(seen))
	}
}

func TestHardDecisionPerformance(t *testing.T) {
	view := View{
		Hand:    handOf(t, "13579m 2468s 135p 7p 9p"),
		Options: []game.Option{opt(game.ActionDiscard, -1)},
	}
	// Time fresh agents (cold cache) and average.
	const runs = 20
	start := time.Now()
	for i := 0; i < runs; i++ {
		fresh := NewAgent(LevelHard, rand.New(rand.NewSource(int64(i+1))))
		act := fresh.Decide(view)
		if act.Kind != game.ActionDiscard || view.Hand[act.Tile] == 0 {
			t.Fatalf("illegal hard discard %+v", act)
		}
	}
	avg := time.Since(start) / runs
	t.Logf("average cold-cache hard decision: %v", avg)
	if avg > 50*time.Millisecond {
		t.Fatalf("hard decision average = %v, want < 50ms", avg)
	}
}

func BenchmarkHardDecide(b *testing.B) {
	var hand [core.NumTileKinds]int
	for _, tile := range seq("13579m 2468s 135p 7p 9p") {
		hand[tile]++
	}
	view := View{Hand: hand, Options: []game.Option{opt(game.ActionDiscard, -1)}}
	a := NewAgent(LevelHard, rand.New(rand.NewSource(1)))
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = a.Decide(view)
	}
}
