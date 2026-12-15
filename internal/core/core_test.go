package core

import (
	"math/rand"
	"testing"
)

func TestAllTilesAndCounts(t *testing.T) {
	tiles := AllTiles()
	if len(tiles) != NumTiles {
		t.Fatalf("AllTiles len = %d, want %d", len(tiles), NumTiles)
	}
	counts := Counts(tiles)
	for kind, n := range counts {
		if n != CopiesPerKind {
			t.Errorf("tile %d count = %d, want %d", kind, n, CopiesPerKind)
		}
	}
	expanded := ExpandCounts(counts)
	if len(expanded) != len(tiles) {
		t.Fatalf("ExpandCounts len = %d, want %d", len(expanded), len(tiles))
	}
	for i := range expanded {
		if expanded[i] != tiles[i] {
			t.Fatalf("ExpandCounts[%d] = %v, want %v", i, expanded[i], tiles[i])
		}
	}
}

func TestTileProperties(t *testing.T) {
	cases := []struct {
		tile        Tile
		name, code  string
		suit        Suit
		rank        int
		honor, term bool
	}{
		{0, "一万", "1m", SuitWan, 1, false, true},
		{4, "五万", "5m", SuitWan, 5, false, false},
		{8, "九万", "9m", SuitWan, 9, false, true},
		{9, "一条", "1s", SuitTiao, 1, false, true},
		{13, "五条", "5s", SuitTiao, 5, false, false},
		{17, "九条", "9s", SuitTiao, 9, false, true},
		{18, "一筒", "1p", SuitTong, 1, false, true},
		{22, "五筒", "5p", SuitTong, 5, false, false},
		{26, "九筒", "9p", SuitTong, 9, false, true},
		{27, "东", "E", SuitHonor, 1, true, false},
		{28, "南", "S", SuitHonor, 2, true, false},
		{29, "西", "W", SuitHonor, 3, true, false},
		{30, "北", "N", SuitHonor, 4, true, false},
		{31, "中", "C", SuitHonor, 5, true, false},
		{32, "发", "F", SuitHonor, 6, true, false},
		{33, "白", "B", SuitHonor, 7, true, false},
	}
	for _, tc := range cases {
		if !tc.tile.Valid() {
			t.Fatalf("tile %d should be valid", tc.tile)
		}
		if got := tc.tile.Name(); got != tc.name {
			t.Errorf("tile %d Name = %q, want %q", tc.tile, got, tc.name)
		}
		if got := tc.tile.Code(); got != tc.code {
			t.Errorf("tile %d Code = %q, want %q", tc.tile, got, tc.code)
		}
		if got := tc.tile.Suit(); got != tc.suit {
			t.Errorf("tile %d Suit = %v, want %v", tc.tile, got, tc.suit)
		}
		if got := tc.tile.Rank(); got != tc.rank {
			t.Errorf("tile %d Rank = %d, want %d", tc.tile, got, tc.rank)
		}
		if tc.tile.IsHonor() != tc.honor {
			t.Errorf("tile %d IsHonor = %v, want %v", tc.tile, tc.tile.IsHonor(), tc.honor)
		}
		if tc.tile.IsTerminal() != tc.term {
			t.Errorf("tile %d IsTerminal = %v, want %v", tc.tile, tc.tile.IsTerminal(), tc.term)
		}
		if tc.tile.IsTerminalOrHonor() != (tc.honor || tc.term) {
			t.Errorf("tile %d IsTerminalOrHonor mismatch", tc.tile)
		}
		if tc.tile.IsSimple() == (tc.honor || tc.term) {
			t.Errorf("tile %d IsSimple mismatch", tc.tile)
		}
	}
	if Tile(-1).Valid() || Tile(34).Valid() {
		t.Error("out-of-range tiles must be invalid")
	}
	if got := Tile(99).Name(); got != "?" {
		t.Errorf("invalid Name = %q", got)
	}
}

func TestFromSuitRankRoundTrip(t *testing.T) {
	for s := SuitWan; s <= SuitHonor; s++ {
		maxRank := 9
		if s == SuitHonor {
			maxRank = 7
		}
		for r := 1; r <= maxRank; r++ {
			tile, ok := FromSuitRank(s, r)
			if !ok {
				t.Fatalf("FromSuitRank(%v,%d) failed", s, r)
			}
			if tile.Suit() != s || tile.Rank() != r {
				t.Errorf("FromSuitRank(%v,%d) = (%v,%d)", s, r, tile.Suit(), tile.Rank())
			}
		}
		if _, ok := FromSuitRank(s, 0); ok {
			t.Error("rank 0 should be rejected")
		}
		if _, ok := FromSuitRank(s, maxRank+1); ok {
			t.Error("rank above maximum should be rejected")
		}
	}
	if _, ok := FromSuitRank(Suit(9), 1); ok {
		t.Error("invalid suit should be rejected")
	}
}

func TestShuffledWallDeterministicAndComplete(t *testing.T) {
	w1 := NewShuffledWall(rand.New(rand.NewSource(42)))
	w2 := NewShuffledWall(rand.New(rand.NewSource(42)))
	if w1.Remaining() != NumTiles {
		t.Fatalf("initial remaining = %d", w1.Remaining())
	}
	var drawn []Tile
	for i := 0; i < NumTiles; i++ {
		a, ok1 := w1.DrawFront()
		b, ok2 := w2.DrawFront()
		if !ok1 || !ok2 {
			t.Fatalf("draw %d failed", i)
		}
		if a != b {
			t.Fatalf("walls diverged at draw %d: %v vs %v", i, a, b)
		}
		drawn = append(drawn, a)
	}
	if w1.Remaining() != 0 {
		t.Fatalf("remaining after exhausting = %d", w1.Remaining())
	}
	if _, ok := w1.DrawFront(); ok {
		t.Error("draw on empty wall should fail")
	}
	if _, ok := w1.DrawBack(); ok {
		t.Error("back draw on empty wall should fail")
	}
	counts := Counts(drawn)
	for kind, n := range counts {
		if n != CopiesPerKind {
			t.Errorf("tile %d drawn %d times, want %d", kind, n, CopiesPerKind)
		}
	}
}

func TestWallFrontAndBackDraws(t *testing.T) {
	tiles := AllTiles()
	w, err := NewWallFromTiles(tiles)
	if err != nil {
		t.Fatal(err)
	}
	front, ok := w.DrawFront()
	if !ok || front != tiles[0] {
		t.Fatalf("front draw = %v, %v", front, ok)
	}
	back, ok := w.DrawBack()
	if !ok || back != tiles[len(tiles)-1] {
		t.Fatalf("back draw = %v, %v", back, ok)
	}
	if w.Remaining() != NumTiles-2 {
		t.Fatalf("remaining = %d, want %d", w.Remaining(), NumTiles-2)
	}
	for i := 0; i < NumTiles-2; i++ {
		if _, ok := w.DrawFront(); !ok {
			t.Fatalf("draw %d failed", i)
		}
	}
	if w.Remaining() != 0 {
		t.Fatal("wall should be empty")
	}
}

func TestNewWallFromTilesValidation(t *testing.T) {
	if _, err := NewWallFromTiles(AllTiles()[:10]); err == nil {
		t.Error("short wall should be rejected")
	}
	bad := AllTiles()
	bad[0] = bad[33]
	if _, err := NewWallFromTiles(bad); err == nil {
		t.Error("wall with wrong multiplicities should be rejected")
	}
}
