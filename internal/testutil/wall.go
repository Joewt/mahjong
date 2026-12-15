// Package testutil provides deterministic walls and tile parsing helpers for
// tests across packages. It is not used by production code paths.
package testutil

import (
	"strings"
	"testing"

	"mahjong/internal/core"
)

// Tile parses a compact tile code: 1m..9m, 1s..9s, 1p..9p, E S W N C F B.
func Tile(code string) core.Tile {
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

// Tiles parses a compact spec such as "123m 456s 77p ES" into a tile list.
func Tiles(t testing.TB, spec string) []core.Tile {
	t.Helper()
	var out []core.Tile
	for _, tok := range strings.Fields(spec) {
		if len(tok) >= 2 && (tok[len(tok)-1] == 'm' || tok[len(tok)-1] == 's' || tok[len(tok)-1] == 'p') {
			suit := tok[len(tok)-1]
			for i := 0; i < len(tok)-1; i++ {
				tile := Tile(string([]byte{tok[i], suit}))
				if !tile.Valid() {
					t.Fatalf("bad tile token %q", tok)
				}
				out = append(out, tile)
			}
			continue
		}
		for i := 0; i < len(tok); i++ {
			tile := Tile(string(tok[i]))
			if !tile.Valid() {
				t.Fatalf("bad tile token %q", tok)
			}
			out = append(out, tile)
		}
	}
	return out
}

// Counts parses a compact spec into a 34-kind histogram.
func Counts(t testing.TB, spec string) [core.NumTileKinds]int {
	t.Helper()
	return core.Counts(Tiles(t, spec))
}

// RigWall builds a complete 136-tile wall whose deal gives hands to seats
// 0..3 (13 tiles each), dealerDraw to the dealer's opening draw, then front
// tiles to normal front draws and back tiles to replacement draws (back[0]
// is the first replacement drawn from the wall's end). Unspecified tiles fill
// the middle in canonical order.
func RigWall(t testing.TB, hands [4][]core.Tile, dealerDraw core.Tile, front, back []core.Tile) *core.Wall {
	t.Helper()
	for seat := 0; seat < 4; seat++ {
		if len(hands[seat]) != 13 {
			t.Fatalf("RigWall: seat %d has %d tiles, want 13", seat, len(hands[seat]))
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

	usedTiles := append([]core.Tile{}, all[:53]...)
	usedTiles = append(usedTiles, front...)
	usedTiles = append(usedTiles, back...)
	used := core.Counts(usedTiles)
	var leftover []core.Tile
	for kind, n := range used {
		if n > core.CopiesPerKind {
			t.Fatalf("RigWall: tile %s used %d times", core.Tile(kind).Code(), n)
		}
		for i := n; i < core.CopiesPerKind; i++ {
			leftover = append(leftover, core.Tile(kind))
		}
	}
	midStart := 53 + len(front)
	midEnd := core.NumTiles - len(back)
	if midStart > midEnd {
		t.Fatalf("RigWall: front and back draws overlap (%d > %d)", midStart, midEnd)
	}
	if len(leftover) != midEnd-midStart {
		t.Fatalf("RigWall: leftover %d != middle %d", len(leftover), midEnd-midStart)
	}
	copy(all[53:], front)
	copy(all[midStart:midEnd], leftover)
	for i, tile := range back {
		all[core.NumTiles-1-i] = tile
	}
	wall, err := core.NewWallFromTiles(all)
	if err != nil {
		t.Fatalf("RigWall: %v", err)
	}
	return wall
}

// WallWithBack creates a fresh complete wall with the given replacement
// sequence available from the back. Front order is unspecified.
func WallWithBack(t testing.TB, back ...core.Tile) *core.Wall {
	t.Helper()
	all := core.AllTiles()
	for i, tile := range back {
		idx := core.NumTiles - 1 - i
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
