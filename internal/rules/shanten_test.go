package rules

import (
	"math/rand"
	"reflect"
	"testing"
	"time"

	"mahjong/internal/core"
)

func TestStandardShanten(t *testing.T) {
	cases := []struct {
		name  string
		spec  string
		melds int
		want  int
	}{
		{name: "winning hand 14 tiles", spec: "123m 456m 789s 123p 55p", want: -1},
		{name: "tenpai pair wait", spec: "123m 456m 789s 123p 5p", want: 0},
		{name: "tenpai two sided wait", spec: "123m 456m 789s 45p 55s", want: 0},
		{name: "one away", spec: "123m 456m 789s 45p 5s 9s", want: 1},
		{name: "two away", spec: "123m 456m 45p 55s 1s 9s E", want: 2},
		{name: "four melds plus single is tenpai", spec: "5p", melds: 4, want: 0},
		{name: "with two exposed melds tenpai", spec: "123m 45p 55s", melds: 2, want: 0},
		{name: "with one exposed meld", spec: "11m 22s 33s 44p 55p", melds: 1, want: 2},
		{name: "complete with four melds", spec: "55p", melds: 4, want: -1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := Shanten(countsOf(t, tc.spec), tc.melds)
			if got != tc.want {
				t.Fatalf("Shanten = %d, want %d", got, tc.want)
			}
		})
	}
}

func TestStandardShantenWithoutSpecialHands(t *testing.T) {
	// Test the unexported standard function directly so special hands cannot
	// mask standard-form bugs.
	cases := []struct {
		spec  string
		melds int
		want  int
	}{
		{"123m 456m 789s 123p 55p", 0, -1},
		{"123m 456m 789s 123p 5p", 0, 0},
		{"123m 456m 789s 45p 55s", 0, 0},
		{"123m 456m 45p 55s 1s 9s E", 0, 2},
		{"5p", 4, 0},
		{"55p", 4, -1},
		{"123m 45p 55s", 2, 0},
		{"11m 22s 33s 44p 55p", 1, 2},
		{"1m 4m 7m 2s 5s 8s 3p 6p 9p E S W N", 0, 8},
		{"123m 456m 789m 123s 1p", 0, 0},
		{"123m 456m 789m 12s 1p 9p", 0, 1},
	}
	for _, tc := range cases {
		got := standardShanten(countsOf(t, tc.spec), tc.melds)
		if got != tc.want {
			t.Errorf("standardShanten(%q, melds=%d) = %d, want %d", tc.spec, tc.melds, got, tc.want)
		}
	}
}

func TestSevenPairsShantenVariant(t *testing.T) {
	cases := []struct {
		name string
		spec string
		want int
	}{
		{"six pairs waiting seventh", "11m 22s 33s 44p 55p 66p 7p", 0},
		{"complete small seven pairs", "11m 22s 33s 44p 55p 66p 77p", -1},
		{"quad plus five pairs is tenpai", "1111m 22s 33s 44p 55p 6p", 0},
		{"three quads plus single is tenpai in this variant", "1111m 2222s 3333p 4p", 0},
		{"quad plus three pairs and three singles", "1111m 22s 33s 44p 5p 6p 7p", 1},
		{"one pair", "11m 2m 3m 4s 5s 6s 7p 8p 9p E S W N", 5},
		{"no pairs", "1m 3m 5m 7m 9m 2s 4s 6s 8s 1p 3p 5p 7p", 6},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := sevenPairsShanten(countsOf(t, tc.spec))
			if got != tc.want {
				t.Fatalf("sevenPairsShanten = %d, want %d", got, tc.want)
			}
		})
	}
	// Once a meld is declared seven pairs is impossible and Shanten must not
	// take the seven-pairs shortcut.
	hand := countsOf(t, "11m 22s 33s 44p 55p")
	if got := Shanten(hand, 1); got != 2 {
		t.Fatalf("Shanten with meld = %d, want 2 (standard only)", got)
	}
}

func TestThirteenOrphansShanten(t *testing.T) {
	cases := []struct {
		name string
		spec string
		want int
	}{
		{"thirteen unique orphans", "19m 19s 19p ESWNCFB", 0},
		{"twelve orphans plus a pair", "119m 19s 19p ESWNCF", 0},
		{"twelve orphans no pair", "19m 19s 19p ESWNCF 2m", 1},
		{"ten orphans plus pair", "119m 19s 19p ESW 234m", 3},
		{"complete thirteen orphans", "119m 19s 19p ESWNCFB", -1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := thirteenOrphansShanten(countsOf(t, tc.spec))
			if got != tc.want {
				t.Fatalf("thirteenOrphansShanten = %d, want %d", got, tc.want)
			}
		})
	}
}

func TestShantenMinimumAcrossShapes(t *testing.T) {
	// Seven pairs gives 0 even though standard is worse.
	if got := Shanten(countsOf(t, "1111m 2222s 3333p 4p"), 0); got != 0 {
		t.Fatalf("three quads tenpai Shanten = %d, want 0", got)
	}
	// Thirteen orphans gives 0.
	if got := Shanten(countsOf(t, "19m 19s 19p ESWNCFB"), 0); got != 0 {
		t.Fatalf("thirteen orphans tenpai Shanten = %d, want 0", got)
	}
	// A normal hand is often better as standard than as seven pairs.
	if got := Shanten(countsOf(t, "123m 456m 789s 123p 5p"), 0); got != 0 {
		t.Fatalf("standard tenpai Shanten = %d, want 0", got)
	}
	if got := Shanten(countsOf(t, "123m 456m 789s 123p 55p"), 0); got != -1 {
		t.Fatalf("winning Shanten = %d, want -1", got)
	}
	if got := Shanten(countsOf(t, "123m"), 5); got != MaxShanten {
		t.Fatalf("invalid meld count Shanten = %d, want %d", got, MaxShanten)
	}
}

func TestCalcUkeire(t *testing.T) {
	// Pair wait: 123m 456m 789s 123p 5p waits only on 5p.
	c := countsOf(t, "123m 456m 789s 123p 5p")
	var visible [core.NumTileKinds]int
	got := CalcUkeire(c, 0, visible)
	if got.Shanten != 0 {
		t.Fatalf("shanten = %d", got.Shanten)
	}
	wantTiles := []core.Tile{tileOf(t, "5p")}
	if !reflect.DeepEqual(got.Tiles, wantTiles) {
		t.Fatalf("ukeire tiles = %v, want %v", got.Tiles, wantTiles)
	}
	if got.Remaining != 3 {
		t.Fatalf("remaining = %d, want 3", got.Remaining)
	}

	// Two-sided wait 45p: waits 3p and 6p, 4 copies each.
	c = countsOf(t, "123m 456m 789s 45p 55s")
	got = CalcUkeire(c, 0, visible)
	wantTiles = []core.Tile{tileOf(t, "3p"), tileOf(t, "6p")}
	if !reflect.DeepEqual(got.Tiles, wantTiles) {
		t.Fatalf("two-sided ukeire = %v, want %v", got.Tiles, wantTiles)
	}
	if got.Remaining != 8 {
		t.Fatalf("remaining = %d, want 8", got.Remaining)
	}

	// Visibility reduces remaining copies.
	visible[tileOf(t, "3p")] = 2
	visible[tileOf(t, "6p")] = 1
	got = CalcUkeire(c, 0, visible)
	if got.Remaining != 2+3 {
		t.Fatalf("visible adjusted remaining = %d, want 5", got.Remaining)
	}
	visible[tileOf(t, "3p")] = 4
	got = CalcUkeire(c, 0, visible)
	if !reflect.DeepEqual(got.Tiles, []core.Tile{tileOf(t, "6p")}) || got.Remaining != 3 {
		t.Fatalf("exhausted tile should disappear: %v remaining=%d", got.Tiles, got.Remaining)
	}

	// Complete hand has no effective draws.
	got = CalcUkeire(countsOf(t, "123m 456m 789s 123p 55p"), 0, visible)
	if len(got.Tiles) != 0 || got.Remaining != 0 || got.Shanten != -1 {
		t.Fatalf("complete hand ukeire = %+v", got)
	}
}

func TestCalcUkeireThirteenOrphans(t *testing.T) {
	c := countsOf(t, "19m 19s 19p ESWNCFB")
	got := CalcUkeire(c, 0, [core.NumTileKinds]int{})
	if len(got.Tiles) != 13 {
		t.Fatalf("thirteen orphans waits = %d kinds, want 13", len(got.Tiles))
	}
	if got.Remaining != 13*3 {
		t.Fatalf("thirteen orphans remaining = %d, want 39", got.Remaining)
	}
}

func TestUkeireWithMeldCount(t *testing.T) {
	// Two exposed melds, concealed 123m 45p 55s (8 tiles) is tenpai on 3p/6p.
	c := countsOf(t, "123m 45p 55s")
	got := CalcUkeire(c, 2, [core.NumTileKinds]int{})
	if got.Shanten != 0 {
		t.Fatalf("shanten = %d, want 0", got.Shanten)
	}
	want := []core.Tile{tileOf(t, "3p"), tileOf(t, "6p")}
	if !reflect.DeepEqual(got.Tiles, want) || got.Remaining != 8 {
		t.Fatalf("ukeire = %v remaining=%d, want %v / 8", got.Tiles, got.Remaining, want)
	}
}

func TestVisibleFromDiscardsAndMelds(t *testing.T) {
	discards := [][]core.Tile{{tileOf(t, "1m"), tileOf(t, "2m")}, {tileOf(t, "1m")}}
	melds := [][]Meld{{meld(MeldPeng, "3m"), meld(MeldAnGang, "4m")}}
	vis := VisibleFromDiscardsAndMelds(discards, melds)
	if vis[tileOf(t, "1m")] != 2 || vis[tileOf(t, "2m")] != 1 || vis[tileOf(t, "3m")] != 3 || vis[tileOf(t, "4m")] != 4 {
		t.Fatalf("visibility histogram wrong: %v", vis)
	}
}

func TestShantenConsistencyWithWinsOnRandomHands(t *testing.T) {
	rng := rand.New(rand.NewSource(7))
	tiles := core.AllTiles()
	for trial := 0; trial < 200; trial++ {
		rng.Shuffle(len(tiles), func(i, j int) { tiles[i], tiles[j] = tiles[j], tiles[i] })
		hand := tiles[:14]
		c := core.Counts(hand)
		res, win := EvaluateWin(c, nil)
		s := Shanten(c, 0)
		if win {
			if s != -1 {
				t.Fatalf("winning hand %v has shanten %d (%+v)", hand, s, res)
			}
			continue
		}
		if s < 0 {
			t.Fatalf("non-winning hand %v has shanten %d", hand, s)
		}
		// After discarding one tile the 13-tile shanten must be >=, not lower
		// than the 14-tile complete-hand measure by more than expected.
		best := MaxShanten
		for kind, n := range c {
			if n == 0 {
				continue
			}
			c[kind]--
			if v := Shanten(c, 0); v < best {
				best = v
			}
			c[kind]++
		}
		if best > s {
			t.Fatalf("best 13-tile shanten %d exceeds 14-tile shanten %d for %v", best, s, hand)
		}
	}
}

func TestShantenPerformance(t *testing.T) {
	hands := [][core.NumTileKinds]int{
		countsOf(t, "123m 456m 789s 45p 55s"),
		countsOf(t, "19m 19s 19p ESWNCFB"),
		countsOf(t, "13579m 2468s 135p 7p"),
		countsOf(t, "1122334455667m"),
	}
	start := time.Now()
	for i := 0; i < 300; i++ {
		for _, c := range hands {
			Shanten(c, 0)
		}
	}
	elapsed := time.Since(start)
	if elapsed > 5*time.Second {
		t.Fatalf("300x4 shanten calculations took too long: %v", elapsed)
	}
	// Expert decision budget target: one 13-tile shanten call should be far
	// below 50ms on average (1200 calls total).
	if per := elapsed / 1200; per > 50*time.Millisecond {
		t.Fatalf("average Shanten call = %v, want < 50ms", per)
	}
}

func BenchmarkShanten(b *testing.B) {
	c := countsFromSpec("13579m 2468s 135p 7p")
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		Shanten(c, 0)
	}
}

func BenchmarkCalcUkeire(b *testing.B) {
	c := countsFromSpec("123m 456m 789s 45p 55s")
	var visible [core.NumTileKinds]int
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		CalcUkeire(c, 0, visible)
	}
}
