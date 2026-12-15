package rules

import "mahjong/internal/core"

// HandType identifies one of the seven supported winning hand types. Types
// never stack: the highest-scoring one is chosen, with Priority breaking ties
// for display purposes only.
type HandType string

const (
	HandPingHu             HandType = "ping_hu"                 // 平胡 1
	HandPengPengHu         HandType = "peng_peng_hu"            // 碰碰胡 2
	HandQingYiSe           HandType = "qing_yi_se"              // 清一色 2
	HandXiaoQiDui          HandType = "xiao_qi_dui"             // 小七对 2
	HandShiSanYao          HandType = "shi_san_yao"             // 十三幺 2
	HandDaQiDui            HandType = "da_qi_dui"               // 大七对 4
	HandQingYiSePengPengHu HandType = "qing_yi_se_peng_peng_hu" // 清一色碰碰胡 4
)

// HandInfo is the table-driven definition of a hand type.
type HandInfo struct {
	Type     HandType `json:"type"`
	Name     string   `json:"name"`
	Fan      int      `json:"fan"`
	Priority int      `json:"priority"` // higher wins when two types have equal fan
}

// handTable is the single source of truth for hand names, fan values and the
// confirmed tie-break order. Only these seven types are recognised; special
// hands such as 字一色 or 大三元 deliberately score nothing extra.
var handTable = map[HandType]HandInfo{
	HandPingHu:             {Type: HandPingHu, Name: "平胡", Fan: 1, Priority: 1},
	HandXiaoQiDui:          {Type: HandXiaoQiDui, Name: "小七对", Fan: 2, Priority: 10},
	HandPengPengHu:         {Type: HandPengPengHu, Name: "碰碰胡", Fan: 2, Priority: 20},
	HandQingYiSe:           {Type: HandQingYiSe, Name: "清一色", Fan: 2, Priority: 30},
	HandShiSanYao:          {Type: HandShiSanYao, Name: "十三幺", Fan: 2, Priority: 40},
	HandDaQiDui:            {Type: HandDaQiDui, Name: "大七对", Fan: 4, Priority: 50},
	HandQingYiSePengPengHu: {Type: HandQingYiSePengPengHu, Name: "清一色碰碰胡", Fan: 4, Priority: 60},
}

// AllHandTypes returns the hand table in a stable order (ascending priority).
func AllHandTypes() []HandInfo {
	return []HandInfo{
		handTable[HandPingHu],
		handTable[HandXiaoQiDui],
		handTable[HandPengPengHu],
		handTable[HandQingYiSe],
		handTable[HandShiSanYao],
		handTable[HandDaQiDui],
		handTable[HandQingYiSePengPengHu],
	}
}

// Info returns the table entry for a hand type.
func Info(t HandType) HandInfo { return handTable[t] }

// WinResult is a positive winning-hand evaluation.
type WinResult struct {
	Type     HandType `json:"type"`
	Name     string   `json:"name"`
	Fan      int      `json:"fan"`
	Priority int      `json:"priority"`
}

func (w WinResult) betterThan(o WinResult) bool {
	if w.Fan != o.Fan {
		return w.Fan > o.Fan
	}
	return w.Priority > o.Priority
}

func resultFor(t HandType) WinResult {
	info := handTable[t]
	return WinResult{Type: info.Type, Name: info.Name, Fan: info.Fan, Priority: info.Priority}
}

// orphanTiles are the thirteen terminal and honour kinds required by 十三幺.
var orphanTiles = [...]core.Tile{0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33}

// IsOrphan reports whether t is one of the thirteen orphans.
func IsOrphan(t core.Tile) bool {
	for _, o := range orphanTiles {
		if t == o {
			return true
		}
	}
	return false
}

// OrphanTiles returns a copy of the thirteen orphan tile kinds.
func OrphanTiles() []core.Tile {
	out := make([]core.Tile, len(orphanTiles))
	copy(out, orphanTiles[:])
	return out
}

// EvaluateWin evaluates a complete hand. concealed holds the concealed tile
// counts; melds are already-declared sets (each kong still counts as one set
// of the required four). A standard hand must have concealed tile count
// 14-3*len(melds). Special hands (seven pairs, thirteen orphans) require a
// fully concealed hand, so any meld — including a concealed kong — disables
// them.
func EvaluateWin(concealed [core.NumTileKinds]int, melds []Meld) (WinResult, bool) {
	return evaluateWin(concealed, melds)
}

// IsWinningHand is a convenience wrapper around EvaluateWin.
func IsWinningHand(concealed [core.NumTileKinds]int, melds []Meld) bool {
	_, ok := EvaluateWin(concealed, melds)
	return ok
}

func evaluateWin(concealed [core.NumTileKinds]int, melds []Meld) (WinResult, bool) {
	if len(melds) > 4 {
		return WinResult{}, false
	}
	for _, m := range melds {
		if !m.Valid() {
			return WinResult{}, false
		}
	}
	total := 0
	for _, c := range concealed {
		if c < 0 {
			return WinResult{}, false
		}
		total += c
	}
	needed := 14 - 3*len(melds)
	if total != needed {
		return WinResult{}, false
	}

	var best WinResult
	hasBest := false
	consider := func(t HandType) {
		r := resultFor(t)
		if !hasBest || r.betterThan(best) {
			best, hasBest = r, true
		}
	}

	if len(melds) == 0 {
		if isSevenPairs(concealed) {
			hasQuad := false
			for _, c := range concealed {
				if c == 4 {
					hasQuad = true
					break
				}
			}
			if hasQuad {
				consider(HandDaQiDui)
			} else {
				consider(HandXiaoQiDui)
			}
		}
		if isThirteenOrphans(concealed) {
			consider(HandShiSanYao)
		}
	}

	standard, allTriplets := decomposeStandard(concealed)
	if standard {
		pure := isPureOneSuit(concealed, melds)
		switch {
		case pure && allTriplets:
			consider(HandQingYiSePengPengHu)
		case pure:
			consider(HandQingYiSe)
		case allTriplets:
			consider(HandPengPengHu)
		default:
			consider(HandPingHu)
		}
	}
	return best, hasBest
}

// isSevenPairs reports whether every count is even (2 or 4) and the total is
// 14. A four-of-a-kind counts as two pairs.
func isSevenPairs(c [core.NumTileKinds]int) bool {
	total := 0
	for _, n := range c {
		if n%2 != 0 {
			return false
		}
		total += n
	}
	return total == 14
}

// isThirteenOrphans reports whether all thirteen orphan kinds are present
// and exactly one of them is duplicated (total 14).
func isThirteenOrphans(c [core.NumTileKinds]int) bool {
	total := 0
	for _, t := range orphanTiles {
		if c[t] < 1 {
			return false
		}
	}
	total = 0
	for _, n := range c {
		total += n
	}
	return total == 14
}

// decomposeStandard reports whether concealed can be arranged as sets plus
// one pair (the number of sets follows from the tile count, and the caller
// has already checked that it equals 4-len(melds)), and separately whether
// concealed itself can be arranged as all triplets plus one pair (for
// 碰碰胡). The all-triplets check is independent of the meld count.
func decomposeStandard(c [core.NumTileKinds]int) (standard bool, allTriplets bool) {
	total := 0
	for _, n := range c {
		total += n
	}
	if total < 2 || (total-2)%3 != 0 {
		return false, false
	}

	// All-triplets possibility: pick the pair, every remaining count must be
	// a multiple of three.
	for pair := 0; pair < core.NumTileKinds; pair++ {
		if c[pair] < 2 {
			continue
		}
		ok := true
		for t, n := range c {
			rem := n
			if t == pair {
				rem -= 2
			}
			if rem < 0 || rem%3 != 0 {
				ok = false
				break
			}
		}
		if ok {
			allTriplets = true
			break
		}
	}

	// General standard decomposition. Try every possible pair, then recurse
	// on the remaining tiles. The recursion always handles the lowest
	// remaining tile, so every partition is reached.
	work := c
	for pair := 0; pair < core.NumTileKinds; pair++ {
		if work[pair] < 2 {
			continue
		}
		work[pair] -= 2
		if canFormSets(&work, (total-2)/3) {
			work[pair] += 2
			return true, allTriplets
		}
		work[pair] += 2
	}
	return false, allTriplets
}

// canFormSets reports whether the remaining counts can be partitioned into
// exactly setsLeft sequences/triplets.
func canFormSets(c *[core.NumTileKinds]int, setsLeft int) bool {
	if setsLeft == 0 {
		return true
	}
	first := -1
	for t, n := range c {
		if n > 0 {
			first = t
			break
		}
	}
	if first < 0 {
		return false
	}

	// Triplet.
	if c[first] >= 3 {
		c[first] -= 3
		if canFormSets(c, setsLeft-1) {
			c[first] += 3
			return true
		}
		c[first] += 3
	}
	// Sequence (only within one numeric suit).
	if first < 27 && first%9 <= 6 && c[first+1] > 0 && c[first+2] > 0 {
		c[first]--
		c[first+1]--
		c[first+2]--
		if canFormSets(c, setsLeft-1) {
			c[first]++
			c[first+1]++
			c[first+2]++
			return true
		}
		c[first]++
		c[first+1]++
		c[first+2]++
	}
	return false
}

// isPureOneSuit reports whether every tile in the concealed hand and all
// melds belongs to the same numeric suit and there are no honours. A kong is
// represented by its meld tile; all four copies are the same kind.
func isPureOneSuit(c [core.NumTileKinds]int, melds []Meld) bool {
	suit := core.Suit(-1)
	for t, n := range c {
		if n == 0 {
			continue
		}
		tile := core.Tile(t)
		if tile.IsHonor() {
			return false
		}
		if suit == -1 {
			suit = tile.Suit()
		} else if tile.Suit() != suit {
			return false
		}
	}
	for _, m := range melds {
		if m.Tile.IsHonor() {
			return false
		}
		if suit == -1 {
			suit = m.Tile.Suit()
		} else if m.Tile.Suit() != suit {
			return false
		}
	}
	return suit != -1
}
