// Package core contains the physical building blocks of the game: tile
// encoding, tile names and the wall. It has no I/O and no game-rule logic.
package core

import "fmt"

// Tile is a tile kind, not a physical copy. There are 34 kinds and 4 copies
// of each kind (136 tiles in total).
//
//	0..8   = 1..9 万 (characters)
//	9..17  = 1..9 条 (bamboo)
//	18..26 = 1..9 筒 (dots)
//	27..33 = 东 南 西 北 中 发 白 (honours)
type Tile int

const (
	NumTileKinds  = 34
	CopiesPerKind = 4
	NumTiles      = NumTileKinds * CopiesPerKind
)

// Suit identifies one of the four tile families.
type Suit int

const (
	SuitWan Suit = iota
	SuitTiao
	SuitTong
	SuitHonor
)

// Valid reports whether t is a valid tile kind.
func (t Tile) Valid() bool { return t >= 0 && t < NumTileKinds }

// Suit returns the tile family.
func (t Tile) Suit() Suit {
	switch {
	case t < 9:
		return SuitWan
	case t < 18:
		return SuitTiao
	case t < 27:
		return SuitTong
	default:
		return SuitHonor
	}
}

// Rank returns 1..9 for suited tiles and 1..7 for honours.
func (t Tile) Rank() int {
	if t >= 27 {
		return int(t) - 26
	}
	return int(t)%9 + 1
}

// IsHonor reports whether the tile is an honour tile.
func (t Tile) IsHonor() bool { return t >= 27 }

// IsTerminal reports whether the tile is a suited 1 or 9.
func (t Tile) IsTerminal() bool { return t < 27 && (t%9 == 0 || t%9 == 8) }

// IsTerminalOrHonor reports whether the tile is a terminal or an honour.
func (t Tile) IsTerminalOrHonor() bool { return t.IsHonor() || t.IsTerminal() }

// IsSimple reports whether the tile is a suited 2..8.
func (t Tile) IsSimple() bool { return !t.IsTerminalOrHonor() }

// FromSuitRank builds a tile from a suit and rank (1-based).
func FromSuitRank(s Suit, rank int) (Tile, bool) {
	switch s {
	case SuitWan, SuitTiao, SuitTong:
		if rank < 1 || rank > 9 {
			return 0, false
		}
		return Tile(int(s)*9 + rank - 1), true
	case SuitHonor:
		if rank < 1 || rank > 7 {
			return 0, false
		}
		return Tile(26 + rank), true
	default:
		return 0, false
	}
}

var suitNames = [...]string{"万", "条", "筒"}

var honorNames = [...]string{"东", "南", "西", "北", "中", "发", "白"}

var rankNames = [...]string{"一", "二", "三", "四", "五", "六", "七", "八", "九"}

// Name returns the Chinese display name, e.g. "一万", "五条", "东风" is
// simply "东" for compact tile faces.
func (t Tile) Name() string {
	if !t.Valid() {
		return "?"
	}
	if t.IsHonor() {
		return honorNames[t-27]
	}
	return rankNames[t.Rank()-1] + suitNames[t.Suit()]
}

// Code returns a compact ASCII description used in tests and logs, e.g.
// "1m", "5s", "9p", "E", "S", "W", "N", "C", "F", "B" (m=万, s=条, p=筒).
func (t Tile) Code() string {
	if !t.Valid() {
		return "?"
	}
	if t.IsHonor() {
		return [...]string{"E", "S", "W", "N", "C", "F", "B"}[t-27]
	}
	suffix := [...]string{"m", "s", "p"}[t.Suit()]
	return fmt.Sprintf("%d%s", t.Rank(), suffix)
}

// AllTiles returns the 136 physical tiles in canonical order.
func AllTiles() []Tile {
	tiles := make([]Tile, 0, NumTiles)
	for t := Tile(0); t < NumTileKinds; t++ {
		for i := 0; i < CopiesPerKind; i++ {
			tiles = append(tiles, t)
		}
	}
	return tiles
}

// Counts converts a physical tile list into a 34-element kind histogram.
func Counts(tiles []Tile) [NumTileKinds]int {
	var c [NumTileKinds]int
	for _, t := range tiles {
		if t.Valid() {
			c[t]++
		}
	}
	return c
}

// ExpandCounts is the inverse of Counts, returning tiles in ascending order.
func ExpandCounts(c [NumTileKinds]int) []Tile {
	n := 0
	for _, k := range c {
		n += k
	}
	out := make([]Tile, 0, n)
	for t, k := range c {
		for i := 0; i < k; i++ {
			out = append(out, Tile(t))
		}
	}
	return out
}
