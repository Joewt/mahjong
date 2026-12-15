package bot

import (
	"mahjong/internal/core"
	"mahjong/internal/game"
	"mahjong/internal/rules"
)

func actionFromOption(o game.Option) game.Action {
	act := game.Action{Kind: o.Kind}
	if o.Tile != nil {
		act.Tile = *o.Tile
	}
	return act
}

func kongOptions(opts []game.Option) []game.Option {
	var out []game.Option
	for _, o := range opts {
		if o.Kind == game.ActionAnGang || o.Kind == game.ActionBuGang {
			out = append(out, o)
		}
	}
	return out
}

// ---------- Easy ----------

func (a *Agent) easyAct(view View) game.Action {
	kongs := kongOptions(view.Options)
	if len(kongs) > 0 && a.rng.Float64() < 0.45 {
		return actionFromOption(kongs[a.rng.Intn(len(kongs))])
	}
	return a.randomDiscard(view.Hand)
}

func (a *Agent) easyResponse(view View) game.Action {
	var claims []game.Option
	for _, o := range view.Options {
		if o.Kind == game.ActionPeng || o.Kind == game.ActionMingGang {
			claims = append(claims, o)
		}
	}
	if len(claims) == 0 || a.rng.Float64() >= 0.35 {
		return game.Action{Kind: game.ActionPass}
	}
	return actionFromOption(claims[a.rng.Intn(len(claims))])
}

// ---------- Normal ----------

// keepValue estimates how valuable a tile kind is to keep in a hand. Pairs,
// triplets and connected tiles score higher; isolated honours are the first
// to be discarded, then isolated terminals, then isolated simples.
func keepValue(hand [core.NumTileKinds]int, t core.Tile) int {
	n := hand[t]
	if n == 0 {
		return -100
	}
	if n >= 4 {
		return 130
	}
	if n == 3 {
		return 105
	}
	if n == 2 {
		return 65
	}
	// A single honour has no sequence potential.
	if t.IsHonor() {
		return 0
	}
	score := 9
	if t.IsTerminal() {
		score = 3
	}
	rank := t.Rank()
	if rank >= 3 && rank <= 7 {
		score++ // central tiles connect more widely
	}
	pos := int(t) % 9 // 0..8 within its suit
	if pos >= 1 {
		score += 8 * minInt(hand[t-1], 2)
	}
	if pos <= 7 {
		score += 8 * minInt(hand[t+1], 2)
	}
	if pos >= 2 {
		score += 4 * minInt(hand[t-2], 2)
	}
	if pos <= 6 {
		score += 4 * minInt(hand[t+2], 2)
	}
	return score
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func (a *Agent) normalDiscard(hand [core.NumTileKinds]int) game.Action {
	bestVal := int(^uint(0) >> 1)
	var best []core.Tile
	for t := core.Tile(0); t < core.NumTileKinds; t++ {
		if hand[t] == 0 {
			continue
		}
		v := keepValue(hand, t)
		if v < bestVal {
			bestVal = v
			best = best[:0]
			best = append(best, t)
		} else if v == bestVal {
			best = append(best, t)
		}
	}
	if len(best) == 0 {
		return game.Action{Kind: game.ActionDiscard}
	}
	return game.Action{Kind: game.ActionDiscard, Tile: best[a.rng.Intn(len(best))]}
}

func (a *Agent) bestDiscardShanten(hand [core.NumTileKinds]int, meldCount int) int {
	best := rules.MaxShanten
	for t := core.Tile(0); t < core.NumTileKinds; t++ {
		if hand[t] == 0 {
			continue
		}
		c := hand
		c[t]--
		if s := a.shanten(c, meldCount); s < best {
			best = s
		}
	}
	return best
}

// kongShape returns the concealed hand and meld count after committing the
// given kong, before the replacement tile is drawn.
func kongShape(hand [core.NumTileKinds]int, meldCount int, o game.Option) ([core.NumTileKinds]int, int, core.Tile, bool) {
	if o.Tile == nil {
		return hand, meldCount, 0, false
	}
	t := *o.Tile
	switch o.Kind {
	case game.ActionAnGang:
		if hand[t] != 4 {
			return hand, meldCount, t, false
		}
		hand[t] -= 4
		return hand, meldCount + 1, t, true
	case game.ActionBuGang:
		if hand[t] == 0 {
			return hand, meldCount, t, false
		}
		hand[t]--
		return hand, meldCount, t, true
	}
	return hand, meldCount, t, false
}

func (a *Agent) normalAct(view View) game.Action {
	m := len(view.Melds)
	kongs := kongOptions(view.Options)
	if len(kongs) > 0 {
		base := a.bestDiscardShanten(view.Hand, m)
		bestS := rules.MaxShanten
		bestIdx := -1
		for i, o := range kongs {
			c, m2, _, ok := kongShape(view.Hand, m, o)
			if !ok {
				continue
			}
			s := a.shanten(c, m2)
			if s <= base && s < bestS {
				bestS = s
				bestIdx = i
			}
		}
		if bestIdx >= 0 {
			return actionFromOption(kongs[bestIdx])
		}
	}
	return a.normalDiscard(view.Hand)
}

func (a *Agent) normalResponse(view View) game.Action {
	m := len(view.Melds)
	hand := view.Hand
	current := a.shanten(hand, m)

	type cand struct {
		kind game.ActionKind
		s    int
		ok   bool
	}
	var cands []cand

	if _, ok := findOption(view.Options, game.ActionMingGang); ok && view.ClaimTile.Valid() && hand[view.ClaimTile] >= 3 {
		c := hand
		c[view.ClaimTile] -= 3
		s := a.shanten(c, m+1)
		if s <= current {
			cands = append(cands, cand{kind: game.ActionMingGang, s: s, ok: true})
		}
	}
	if _, ok := findOption(view.Options, game.ActionPeng); ok && view.ClaimTile.Valid() && hand[view.ClaimTile] >= 2 {
		h2 := hand
		h2[view.ClaimTile] -= 2
		s := a.bestDiscardShanten(h2, m+1)
		// Normal only pongs when it strictly improves shanten.
		if s < current {
			cands = append(cands, cand{kind: game.ActionPeng, s: s, ok: true})
		}
	}
	if len(cands) == 0 {
		return game.Action{Kind: game.ActionPass}
	}
	best := cands[0]
	for _, c := range cands[1:] {
		if c.s < best.s || (c.s == best.s && c.kind == game.ActionMingGang && best.kind == game.ActionPeng) {
			best = c
		}
	}
	act := game.Action{Kind: best.kind}
	if best.kind == game.ActionMingGang {
		act.Tile = view.ClaimTile
	}
	return act
}

// ---------- Hard ----------

// efficiencyNotWorse reports whether (s,u) is at least as good as (bestS,
// bestU): fewer shanten always wins; at equal shanten more effective tiles is
// better, and an exact tie counts as not worse (the claim scores immediately
// and keeps the turn).
func efficiencyNotWorse(s, u, bestS, bestU int) bool {
	return s < bestS || (s == bestS && u >= bestU)
}

// hardDiscardPick evaluates every discard: primary key is the lowest shanten,
// secondary key is the largest number of unseen effective tiles (ukeire),
// tertiary key prefers throwing the least useful tile for the current shape.
func (a *Agent) hardDiscardPick(view View) (game.Action, int, int) {
	m := len(view.Melds)
	vis := publicVisible(view)
	bestS := rules.MaxShanten
	type cand struct {
		tile core.Tile
		c    [core.NumTileKinds]int
	}
	var cands []cand
	for t := core.Tile(0); t < core.NumTileKinds; t++ {
		if view.Hand[t] == 0 {
			continue
		}
		c := view.Hand
		c[t]--
		s := a.shanten(c, m)
		if s < bestS {
			bestS = s
			cands = cands[:0]
			cands = append(cands, cand{tile: t, c: c})
		} else if s == bestS {
			cands = append(cands, cand{tile: t, c: c})
		}
	}
	if len(cands) == 0 {
		return game.Action{Kind: game.ActionDiscard}, bestS, 0
	}
	bestU := -1
	bestKeep := int(^uint(0) >> 1)
	bestTile := cands[0].tile
	for _, cand := range cands {
		v2 := vis
		v2[cand.tile]++
		u := a.ukeire(cand.c, m, v2).Remaining
		keep := keepValue(view.Hand, cand.tile)
		if u > bestU || (u == bestU && keep < bestKeep) || (u == bestU && keep == bestKeep && cand.tile < bestTile) {
			bestU = u
			bestKeep = keep
			bestTile = cand.tile
		}
	}
	return game.Action{Kind: game.ActionDiscard, Tile: bestTile}, bestS, bestU
}

func (a *Agent) hardAct(view View) game.Action {
	discardAction, bestSh, bestU := a.hardDiscardPick(view)
	kongs := kongOptions(view.Options)
	if len(kongs) == 0 {
		return discardAction
	}
	m := len(view.Melds)
	vis := publicVisible(view)
	chosen := -1
	chosenS, chosenU := rules.MaxShanten, -1
	for i, o := range kongs {
		c, m2, t, ok := kongShape(view.Hand, m, o)
		if !ok {
			continue
		}
		v2 := vis
		if o.Kind == game.ActionAnGang {
			v2[t] += 4
		} else {
			// A peng meld (3 visible copies) becomes an added kong (4 copies).
			v2[t]++
		}
		s := a.shanten(c, m2)
		u := a.ukeire(c, m2, v2).Remaining
		// A kong is worthwhile when it does not worsen the efficiency of the
		// 13-tile-equivalent shape that will receive a replacement tile: a
		// lower shanten always wins; at equal shanten it needs at least as
		// many effective tiles as the best discard.
		if s < bestSh || (s == bestSh && u >= bestU) {
			if chosen < 0 || s < chosenS || (s == chosenS && u > chosenU) {
				chosen = i
				chosenS, chosenU = s, u
			}
		}
	}
	if chosen >= 0 {
		return actionFromOption(kongs[chosen])
	}
	return discardAction
}

func (a *Agent) hardResponse(view View) game.Action {
	m := len(view.Melds)
	hand := view.Hand
	vis := publicVisible(view)
	claim := view.ClaimTile

	passS := a.shanten(hand, m)
	passU := a.ukeire(hand, m, vis).Remaining
	bestKind := game.ActionPass
	bestS, bestU := passS, passU

	// Direct kong first: on equal efficiency a kong is preferred because it
	// scores immediately and keeps the turn.
	if _, ok := findOption(view.Options, game.ActionMingGang); ok && claim.Valid() && hand[claim] >= 3 {
		c := hand
		c[claim] -= 3
		v2 := vis
		// The claimed discard leaves the river and all four copies become an
		// exposed kong: net +3 visible copies.
		v2[claim] += 3
		s := a.shanten(c, m+1)
		u := a.ukeire(c, m+1, v2).Remaining
		if efficiencyNotWorse(s, u, passS, passU) {
			bestKind, bestS, bestU = game.ActionMingGang, s, u
		}
	}

	if _, ok := findOption(view.Options, game.ActionPeng); ok && claim.Valid() && hand[claim] >= 2 {
		h2 := hand
		h2[claim] -= 2
		v2 := vis
		// Claimed discard removed from river, three copies shown as peng: +2.
		v2[claim] += 2
		s, u := a.bestAfterDiscard(h2, m+1, v2, true)
		// A peng replaces a discard turn, so use a strict effectiveness
		// comparison against the current best (pass or kong): taking a kong
		// on an exact tie is fine, but breaking a tenpai wait for an equal
		// shanten with fewer tiles is not.
		if s < bestS || (s == bestS && u > bestU) {
			bestKind, bestS, bestU = game.ActionPeng, s, u
		}
	}
	act := game.Action{Kind: bestKind}
	if bestKind == game.ActionMingGang {
		act.Tile = claim
	}
	return act
}
