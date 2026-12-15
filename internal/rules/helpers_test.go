package rules

import (
	"strings"
	"testing"

	"mahjong/internal/core"
)

// countsOf parses a compact hand description such as "123m 456s 77p ES" into
// tile counts. Each digit in a suited group is one tile; honours are single
// letters E S W N C F B.
func countsOf(t *testing.T, spec string) [core.NumTileKinds]int {
	t.Helper()
	var c [core.NumTileKinds]int
	for _, tok := range strings.Fields(spec) {
		if len(tok) >= 2 && (tok[len(tok)-1] == 'm' || tok[len(tok)-1] == 's' || tok[len(tok)-1] == 'p') {
			suit := tok[len(tok)-1]
			for i := 0; i < len(tok)-1; i++ {
				d := tok[i]
				if d < '1' || d > '9' {
					t.Fatalf("bad tile token %q", tok)
				}
				c[tileOf(t, string([]byte{d, suit}))]++
			}
			continue
		}
		for i := 0; i < len(tok); i++ {
			c[tileOf(t, string(tok[i]))]++
		}
	}
	return c
}

func countsFromSpec(spec string) [core.NumTileKinds]int {
	var c [core.NumTileKinds]int
	for _, tok := range strings.Fields(spec) {
		if len(tok) >= 2 && (tok[len(tok)-1] == 'm' || tok[len(tok)-1] == 's' || tok[len(tok)-1] == 'p') {
			suit := tok[len(tok)-1]
			for i := 0; i < len(tok)-1; i++ {
				c[tileFromCode(string([]byte{tok[i], suit}))]++
			}
			continue
		}
		for i := 0; i < len(tok); i++ {
			c[tileFromCode(string(tok[i]))]++
		}
	}
	return c
}

func tileOf(t *testing.T, code string) core.Tile {
	t.Helper()
	if len(code) == 2 {
		suit := strings.IndexByte("msp", code[1])
		if suit >= 0 {
			tile, ok := core.FromSuitRank(core.Suit(suit), int(code[0]-'0'))
			if ok {
				return tile
			}
		}
	}
	for tt := core.Tile(27); tt < core.NumTileKinds; tt++ {
		if tt.Code() == code {
			return tt
		}
	}
	t.Fatalf("unknown tile code %q", code)
	return 0
}

func meld(kind MeldKind, code string) Meld {
	return Meld{Kind: kind, Tile: tileFromCode(code), From: -1}
}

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
