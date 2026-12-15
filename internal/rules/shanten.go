package rules

import "mahjong/internal/core"

// MaxShanten is a sentinel returned for invalid inputs.
const MaxShanten = 99

// Shanten returns the shanten number of a hand, i.e. the minimum number of
// useful draws needed to reach tenpai (0 = tenpai, -1 = a complete winning
// hand). meldCount is the number of already declared melds; concealed must
// then contain 13-3*meldCount tiles (or 14-3*meldCount for a complete hand).
//
// Three shapes are considered when there are no declared melds:
//   - standard: four sets + one pair, using melds or concealed tiles,
//   - seven pairs in this game's variant where a kong counts as two pairs,
//   - thirteen orphans.
func Shanten(concealed [core.NumTileKinds]int, meldCount int) int {
	if meldCount < 0 || meldCount > 4 {
		return MaxShanten
	}
	for _, c := range concealed {
		if c < 0 {
			return MaxShanten
		}
	}
	best := standardShanten(concealed, meldCount)
	if meldCount == 0 {
		if s := sevenPairsShanten(concealed); s < best {
			best = s
		}
		if s := thirteenOrphansShanten(concealed); s < best {
			best = s
		}
	}
	return best
}

// sevenPairsShanten handles the confirmed 大七对/小七对 rule: a set of four
// identical tiles counts as two pairs. For a 13-tile hand, let P be the
// number of pair units sum(floor(count/2)). With an odd number of tiles there
// is always at least one odd-count kind; drawing its mate creates one more
// pair unit and discarding from another odd-count kind keeps the rest, so
// each draw raises P by exactly one until P=6 (tenpai). Hence shanten = 6-P.
// For a complete 14-tile seven-pairs hand P=7 and this yields -1.
func sevenPairsShanten(c [core.NumTileKinds]int) int {
	pairs := 0
	for _, n := range c {
		pairs += n / 2
	}
	return 6 - pairs
}

// thirteenOrphansShanten counts missing orphan kinds plus one if no orphan
// pair exists yet.
func thirteenOrphansShanten(c [core.NumTileKinds]int) int {
	unique := 0
	hasPair := false
	for _, t := range orphanTiles {
		if c[t] >= 1 {
			unique++
		}
		if c[t] >= 2 {
			hasPair = true
		}
	}
	bonus := 0
	if hasPair {
		bonus = 1
	}
	return 13 - unique - bonus
}

// standardShanten implements the classic 8 - 2*melds - (2*sets + partials +
// pair) formula with a DFS over the lowest remaining tile. A local memo keyed
// by the full state keeps repeated evaluations fast.
func standardShanten(c [core.NumTileKinds]int, meldCount int) int {
	cap := 4 - meldCount
	if cap < 0 {
		return MaxShanten
	}
	memo := make(map[string]int, 128)
	best := dfsStandard(c, 0, 0, 0, cap, memo)
	return 2*cap - best
}

// dfsStandard returns the maximum structural score (2*sets + partials + pair)
// obtainable from c, with sets+partials limited to cap.
func dfsStandard(c [core.NumTileKinds]int, sets, partials, pair, cap int, memo map[string]int) int {
	first := -1
	for t, n := range c {
		if n > 0 {
			first = t
			break
		}
	}
	if first < 0 {
		return 2*sets + partials + pair
	}

	key := standardStateKey(c, sets, partials, pair)
	if v, ok := memo[key]; ok {
		return v
	}

	// Option 1: leave the lowest tile isolated for now.
	c[first]--
	best := dfsStandard(c, sets, partials, pair, cap, memo)
	c[first]++

	// Option 2: use the lowest tile as the pair (head).
	if pair == 0 && c[first] >= 2 {
		c[first] -= 2
		if v := dfsStandard(c, sets, partials, 1, cap, memo); v > best {
			best = v
		}
		c[first] += 2
	}

	if sets+partials < cap {
		// Option 3: triplet.
		if c[first] >= 3 {
			c[first] -= 3
			if v := dfsStandard(c, sets+1, partials, pair, cap, memo); v > best {
				best = v
			}
			c[first] += 3
		}
		// Option 4: sequence.
		if first < 27 && first%9 <= 6 && c[first+1] > 0 && c[first+2] > 0 {
			c[first]--
			c[first+1]--
			c[first+2]--
			if v := dfsStandard(c, sets+1, partials, pair, cap, memo); v > best {
				best = v
			}
			c[first]++
			c[first+1]++
			c[first+2]++
		}
		// Option 5: pair as a partial set (towards a triplet).
		if c[first] >= 2 {
			c[first] -= 2
			if v := dfsStandard(c, sets, partials+1, pair, cap, memo); v > best {
				best = v
			}
			c[first] += 2
		}
		// Option 6: two-sided / edge partial sequence.
		if first < 27 && first%9 <= 7 && c[first+1] > 0 {
			c[first]--
			c[first+1]--
			if v := dfsStandard(c, sets, partials+1, pair, cap, memo); v > best {
				best = v
			}
			c[first]++
			c[first+1]++
		}
		// Option 7: closed-wait partial sequence.
		if first < 27 && first%9 <= 6 && c[first+2] > 0 {
			c[first]--
			c[first+2]--
			if v := dfsStandard(c, sets, partials+1, pair, cap, memo); v > best {
				best = v
			}
			c[first]++
			c[first+2]++
		}
	}

	memo[key] = best
	return best
}

// standardStateKey packs the 34 counts (0..4) plus three small counters into
// a compact string key. Counts are clamped to 4 for safety; real hands never
// exceed four copies of a kind.
func standardStateKey(c [core.NumTileKinds]int, sets, partials, pair int) string {
	var buf [core.NumTileKinds + 3]byte
	for i, n := range c {
		if n > 4 {
			n = 4
		}
		buf[i] = byte(n)
	}
	buf[core.NumTileKinds] = byte(sets)
	buf[core.NumTileKinds+1] = byte(partials)
	buf[core.NumTileKinds+2] = byte(pair)
	return string(buf[:])
}

// UkeireResult summarises the effective draws of a hand.
type UkeireResult struct {
	Shanten   int         // current shanten
	Tiles     []core.Tile // tile kinds that reduce shanten, ascending
	Remaining int         // total unseen physical copies of those kinds
}

// CalcUkeire returns the tile kinds that reduce shanten when drawn, weighted
// by how many copies are still unseen. visible counts tiles outside the
// concealed hand that the player can see (all discards and all melds on the
// table, including the player's own melds). For each kind the remaining
// copies are 4 - concealed - visible, clamped to zero.
func CalcUkeire(concealed [core.NumTileKinds]int, meldCount int, visible [core.NumTileKinds]int) UkeireResult {
	base := Shanten(concealed, meldCount)
	res := UkeireResult{Shanten: base, Tiles: []core.Tile{}}
	if base <= -1 {
		return res
	}
	for t := core.Tile(0); t < core.NumTileKinds; t++ {
		avail := core.CopiesPerKind - concealed[t] - visible[t]
		if avail <= 0 {
			continue
		}
		concealed[t]++
		s := Shanten(concealed, meldCount)
		concealed[t]--
		if s < base {
			res.Tiles = append(res.Tiles, t)
			res.Remaining += avail
		}
	}
	return res
}

// VisibleFromDiscardsAndMelds builds a visibility histogram from all rivers
// and all melds. This is the information a player legitimately has.
func VisibleFromDiscardsAndMelds(discards [][](core.Tile), melds [][]Meld) [core.NumTileKinds]int {
	var visible [core.NumTileKinds]int
	for _, river := range discards {
		for _, t := range river {
			if t.Valid() {
				visible[t]++
			}
		}
	}
	for _, list := range melds {
		for _, m := range list {
			if !m.Tile.Valid() {
				continue
			}
			switch m.Kind {
			case MeldPeng:
				visible[m.Tile] += 3
			case MeldMingGang, MeldAnGang, MeldBuGang:
				visible[m.Tile] += 4
			}
		}
	}
	return visible
}
