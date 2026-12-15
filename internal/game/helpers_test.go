package game

import (
	"strings"
	"testing"

	"mahjong/internal/core"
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

// tiles parses a compact hand spec into a physical tile list.
func tiles(t *testing.T, spec string) []core.Tile {
	t.Helper()
	var out []core.Tile
	for _, tok := range strings.Fields(spec) {
		if len(tok) >= 2 && (tok[len(tok)-1] == 'm' || tok[len(tok)-1] == 's' || tok[len(tok)-1] == 'p') {
			suit := tok[len(tok)-1]
			for i := 0; i < len(tok)-1; i++ {
				tile := tileFromCode(string([]byte{tok[i], suit}))
				if !tile.Valid() {
					t.Fatalf("bad tile token %q", tok)
				}
				out = append(out, tile)
			}
			continue
		}
		for i := 0; i < len(tok); i++ {
			tile := tileFromCode(string(tok[i]))
			if !tile.Valid() {
				t.Fatalf("bad tile token %q", tok)
			}
			out = append(out, tile)
		}
	}
	return out
}

func counts(t *testing.T, spec string) [core.NumTileKinds]int {
	t.Helper()
	return core.Counts(tiles(t, spec))
}

// rigWall builds a complete 136-tile wall whose deal gives hands to seats
// 0..3 (13 tiles each), dealerDraw to the dealer's opening draw, then front
// tiles to normal front draws and back tiles to replacement draws (back[0]
// is the first replacement drawn from the wall's end). Any unspecified tiles
// fill the middle in canonical order.
func rigWall(t *testing.T, hands [4][]core.Tile, dealerDraw core.Tile, front, back []core.Tile) *core.Wall {
	t.Helper()
	for seat := 0; seat < 4; seat++ {
		if len(hands[seat]) != 13 {
			t.Fatalf("rigWall: seat %d has %d tiles, want 13", seat, len(hands[seat]))
		}
	}
	all := make([]core.Tile, core.NumTiles)
	pos := 0
	for round := 0; round < 13; round++ {
		for seat := 0; seat < 4; seat++ {
			all[pos] = hands[seat][round]
			pos++
		}
	}
	all[52] = dealerDraw

	used := core.Counts(append(append([]core.Tile{}, all[:53]...), append(append([]core.Tile{}, front...), back...)...))
	var leftover []core.Tile
	for kind, n := range used {
		if n > core.CopiesPerKind {
			t.Fatalf("rigWall: tile %s used %d times", core.Tile(kind).Code(), n)
		}
		for i := n; i < core.CopiesPerKind; i++ {
			leftover = append(leftover, core.Tile(kind))
		}
	}
	if 53+len(front)+len(back)+len(leftover) != core.NumTiles {
		t.Fatalf("rigWall: inconsistent tile budget")
	}
	midStart := 53 + len(front)
	midEnd := core.NumTiles - len(back)
	if midStart > midEnd {
		t.Fatalf("rigWall: front and back draws overlap (%d > %d)", midStart, midEnd)
	}
	if len(leftover) != midEnd-midStart {
		t.Fatalf("rigWall: leftover %d != middle %d", len(leftover), midEnd-midStart)
	}
	copy(all[53:], front)
	copy(all[midStart:midEnd], leftover)
	for i, tile := range back {
		all[core.NumTiles-1-i] = tile
	}
	wall, err := core.NewWallFromTiles(all)
	if err != nil {
		t.Fatalf("rigWall: %v", err)
	}
	return wall
}

// wallWithBack creates a fresh complete wall with the given replacement
// sequence available from the back. Front order is unspecified.
func wallWithBack(t *testing.T, back ...core.Tile) *core.Wall {
	t.Helper()
	all := core.AllTiles()
	for i, tile := range back {
		idx := core.NumTiles - 1 - i
		// Swap the desired tile into position from somewhere earlier.
		for j := 0; j < idx; j++ {
			if all[j] == tile {
				all[j], all[idx] = all[idx], all[j]
				break
			}
		}
	}
	wall, err := core.NewWallFromTiles(all)
	if err != nil {
		t.Fatal(err)
	}
	return wall
}

func optionKinds(opts []Option) map[ActionKind][]int {
	m := map[ActionKind][]int{}
	for _, o := range opts {
		if o.Tile != nil {
			m[o.Kind] = append(m[o.Kind], int(*o.Tile))
		} else {
			m[o.Kind] = append(m[o.Kind], -1)
		}
	}
	return m
}

func hasOption(opts []Option, kind ActionKind, tile int) bool {
	for _, o := range opts {
		if o.Kind != kind {
			continue
		}
		if tile < 0 && o.Tile == nil {
			return true
		}
		if o.Tile != nil && int(*o.Tile) == tile {
			return true
		}
	}
	return false
}

func meld(kind rules.MeldKind, code string, from int) rules.Meld {
	return rules.Meld{Kind: kind, Tile: tileFromCode(code), From: from}
}
