// Package rules implements the pure, I/O-free Henan Mahjong rules engine:
// winning-hand detection, hand types and scoring, shanten and effective-tile
// (ukeire) calculation. The game state machine is the only caller that
// mutates hands; everything here is deterministic.
package rules

import (
	"fmt"

	"mahjong/internal/core"
)

// MeldKind describes an exposed (or declared) meld. There is no chi in Henan
// Mahjong; all melds are triplet-like.
type MeldKind int

const (
	MeldPeng MeldKind = iota + 1
	MeldMingGang
	MeldAnGang
	MeldBuGang
)

// String returns the protocol name of the meld kind.
func (k MeldKind) String() string {
	switch k {
	case MeldPeng:
		return "peng"
	case MeldMingGang:
		return "ming_gang"
	case MeldAnGang:
		return "an_gang"
	case MeldBuGang:
		return "bu_gang"
	default:
		return "unknown"
	}
}

// ParseMeldKind converts a protocol name to a MeldKind.
func ParseMeldKind(s string) (MeldKind, error) {
	switch s {
	case "peng":
		return MeldPeng, nil
	case "ming_gang":
		return MeldMingGang, nil
	case "an_gang":
		return MeldAnGang, nil
	case "bu_gang":
		return MeldBuGang, nil
	default:
		return 0, fmt.Errorf("unknown meld kind %q", s)
	}
}

// Meld is one declared set. Tile is the repeated tile kind. From is the seat
// that discarded the claimed tile for peng/ming gang, and -1 otherwise.
type Meld struct {
	Kind MeldKind  `json:"kind"`
	Tile core.Tile `json:"tile"`
	From int       `json:"from"`
}

// IsKong reports whether the meld is any kind of kong.
func (m Meld) IsKong() bool {
	return m.Kind == MeldMingGang || m.Kind == MeldAnGang || m.Kind == MeldBuGang
}

// KongPoints returns the immediate kong payment made by every opponent for
// concealed and added kongs (2 and 1 respectively). For a direct kong the
// discarder alone pays 1 and this method returns 0; the caller handles it.
func (m Meld) KongPoints() int {
	switch m.Kind {
	case MeldAnGang:
		return 2
	case MeldBuGang:
		return 1
	default:
		return 0
	}
}

// Valid checks basic consistency of a meld.
func (m Meld) Valid() bool {
	if !m.Tile.Valid() {
		return false
	}
	switch m.Kind {
	case MeldPeng, MeldMingGang, MeldAnGang, MeldBuGang:
		return true
	default:
		return false
	}
}
