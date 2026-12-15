// Package bot implements the three robot difficulty levels.
//
// Bots are deliberately given only a View: their own concealed hand, their own
// melds, public discards and public melds, plus the options the rules engine
// offers them. They never receive another seat's concealed tiles, so no bot
// decision can leak or exploit hidden information.
package bot

import (
	"errors"
	"math/rand"

	"mahjong/internal/core"
	"mahjong/internal/game"
	"mahjong/internal/rules"
)

// Level is a robot difficulty.
type Level string

const (
	LevelEasy   Level = "easy"
	LevelNormal Level = "normal"
	LevelHard   Level = "hard"
)

// ParseLevel validates a protocol level string.
func ParseLevel(s string) (Level, error) {
	switch Level(s) {
	case LevelEasy, LevelNormal, LevelHard:
		return Level(s), nil
	default:
		return "", errors.New("unknown bot level")
	}
}

// ValidLevel reports whether l is one of the three supported levels.
func ValidLevel(l Level) bool {
	_, err := ParseLevel(string(l))
	return err == nil
}

// Label returns the Chinese display label of a level.
func (l Level) Label() string {
	switch l {
	case LevelEasy:
		return "简单"
	case LevelNormal:
		return "普通"
	case LevelHard:
		return "高手"
	default:
		return string(l)
	}
}

// View is everything a bot is allowed to know.
type View struct {
	Seat     int
	Hand     [core.NumTileKinds]int
	Melds    []rules.Meld
	Discards [4][]core.Tile
	AllMelds [4][]rules.Meld
	Options  []game.Option
	// ClaimTile/HasClaim are set while responding to a discard.
	ClaimTile core.Tile
	HasClaim  bool
}

// Agent is a stateful bot: it owns a random source and a bounded shanten
// cache that persists across its decisions.
type Agent struct {
	level Level
	rng   *rand.Rand
	cache map[string]int
}

// NewAgent creates an agent using rng for tie-breaking and random decisions.
// If rng is nil a cryptographically seeded generator is used.
func NewAgent(level Level, rng *rand.Rand) *Agent {
	if !ValidLevel(level) {
		level = LevelNormal
	}
	if rng == nil {
		rng = core.NewCryptoRand()
	}
	return &Agent{level: level, rng: rng, cache: make(map[string]int, 256)}
}

// Level returns the agent's difficulty.
func (a *Agent) Level() Level { return a.level }

// Decide chooses a legal action from view. It never returns an action that is
// not present in view.Options (except a defensive pass/discard fallback when
// Options is empty).
func (a *Agent) Decide(view View) game.Action {
	if len(view.Options) == 0 {
		return game.Action{Kind: game.ActionPass}
	}
	// Every level always takes a self-draw win.
	if _, ok := findOption(view.Options, game.ActionSelfDraw); ok {
		return game.Action{Kind: game.ActionSelfDraw}
	}

	// Responding to a discard.
	if _, ok := findOption(view.Options, game.ActionPass); ok {
		if !view.HasClaim {
			return game.Action{Kind: game.ActionPass}
		}
		switch a.level {
		case LevelEasy:
			return a.easyResponse(view)
		case LevelNormal:
			return a.normalResponse(view)
		default:
			return a.hardResponse(view)
		}
	}

	// Acting after a draw: choose a kong or a discard.
	if _, ok := findOption(view.Options, game.ActionDiscard); ok {
		switch a.level {
		case LevelEasy:
			return a.easyAct(view)
		case LevelNormal:
			return a.normalAct(view)
		default:
			return a.hardAct(view)
		}
	}
	// Unexpected option set: return the first offered action.
	opt := view.Options[0]
	act := game.Action{Kind: opt.Kind}
	if opt.Tile != nil {
		act.Tile = *opt.Tile
	}
	return act
}

// Choose is a convenience wrapper for one-off decisions; long-lived rooms
// should keep an Agent per robot to reuse its cache.
func Choose(level Level, rng *rand.Rand, view View) game.Action {
	return NewAgent(level, rng).Decide(view)
}

func findOption(opts []game.Option, kind game.ActionKind) (game.Option, bool) {
	for _, o := range opts {
		if o.Kind == kind {
			return o, true
		}
	}
	return game.Option{}, false
}

func optionsOf(opts []game.Option, kind game.ActionKind) []game.Option {
	var out []game.Option
	for _, o := range opts {
		if o.Kind == kind {
			out = append(out, o)
		}
	}
	return out
}

func hasOption(opts []game.Option, kind game.ActionKind, tile core.Tile) bool {
	for _, o := range opts {
		if o.Kind == kind && o.Tile != nil && *o.Tile == tile {
			return true
		}
	}
	return false
}

func (a *Agent) randomDiscard(hand [core.NumTileKinds]int) game.Action {
	var choices []core.Tile
	for t := core.Tile(0); t < core.NumTileKinds; t++ {
		for i := 0; i < hand[t]; i++ {
			choices = append(choices, t)
		}
	}
	if len(choices) == 0 {
		return game.Action{Kind: game.ActionDiscard, Tile: 0}
	}
	return game.Action{Kind: game.ActionDiscard, Tile: choices[a.rng.Intn(len(choices))]}
}

// publicVisible builds the visibility histogram from everything public.
func publicVisible(view View) [core.NumTileKinds]int {
	vis := rules.VisibleFromDiscardsAndMelds(view.Discards[:], view.AllMelds[:])
	// Defensive: if a caller filled only own Melds and AllMelds is empty,
	// include own melds too (never add anything twice: Visible already
	// includes AllMelds when provided).
	hasAny := false
	for _, m := range view.AllMelds {
		if len(m) > 0 {
			hasAny = true
			break
		}
	}
	if !hasAny {
		for _, m := range view.Melds {
			switch m.Kind {
			case rules.MeldPeng:
				vis[m.Tile] += 3
			case rules.MeldMingGang, rules.MeldAnGang, rules.MeldBuGang:
				vis[m.Tile] += 4
			}
		}
	}
	return vis
}

func (a *Agent) shanten(c [core.NumTileKinds]int, meldCount int) int {
	var key [core.NumTileKinds + 1]byte
	for i, n := range c {
		if n > 4 {
			n = 4
		}
		key[i] = byte(n)
	}
	key[core.NumTileKinds] = byte(meldCount)
	k := string(key[:])
	if v, ok := a.cache[k]; ok {
		return v
	}
	v := rules.Shanten(c, meldCount)
	if len(a.cache) > 100000 {
		a.cache = make(map[string]int, 256)
	}
	a.cache[k] = v
	return v
}

// ukeire is like rules.CalcUkeire but uses the agent's shanten cache.
func (a *Agent) ukeire(c [core.NumTileKinds]int, meldCount int, visible [core.NumTileKinds]int) rules.UkeireResult {
	base := a.shanten(c, meldCount)
	res := rules.UkeireResult{Shanten: base, Tiles: []core.Tile{}}
	if base <= -1 {
		return res
	}
	for t := core.Tile(0); t < core.NumTileKinds; t++ {
		avail := core.CopiesPerKind - c[t] - visible[t]
		if avail <= 0 {
			continue
		}
		c[t]++
		s := a.shanten(c, meldCount)
		c[t]--
		if s < base {
			res.Tiles = append(res.Tiles, t)
			res.Remaining += avail
		}
	}
	return res
}

// bestAfterDiscard finds the best discard from hand after an optional meld
// has been committed. meldCount is the number of melds after committing the
// claim. It returns the resulting shanten and (for hard) the maximum ukeire.
func (a *Agent) bestAfterDiscard(hand [core.NumTileKinds]int, meldCount int, visible [core.NumTileKinds]int, needUkeire bool) (int, int) {
	bestS := rules.MaxShanten
	type cand struct {
		tile core.Tile
		c    [core.NumTileKinds]int
	}
	var cands []cand
	for t := core.Tile(0); t < core.NumTileKinds; t++ {
		if hand[t] == 0 {
			continue
		}
		c := hand
		c[t]--
		s := a.shanten(c, meldCount)
		if s < bestS {
			bestS = s
			cands = cands[:0]
			cands = append(cands, cand{tile: t, c: c})
		} else if s == bestS {
			cands = append(cands, cand{tile: t, c: c})
		}
	}
	if !needUkeire {
		return bestS, 0
	}
	bestU := -1
	for _, cand := range cands {
		// The discarded tile becomes public, so its kind is no longer
		// available to be drawn back; add it to the visibility histogram.
		vis := visible
		vis[cand.tile]++
		u := a.ukeire(cand.c, meldCount, vis).Remaining
		if u > bestU {
			bestU = u
		}
	}
	if bestU < 0 {
		bestU = 0
	}
	return bestS, bestU
}
