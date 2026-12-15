// Package game implements the single-round state machine for Henan Mahjong:
// dealing, drawing, discarding, peng/kongs, self-draw wins, immediate kong
// payments and exhaustive draws. It is pure and deterministic: all randomness
// lives in the supplied wall, and no timers or I/O exist here. The room layer
// serialises calls and turns deadlines into actions.
package game

import (
	"errors"

	"mahjong/internal/core"
	"mahjong/internal/rules"
)

// Phase is the coarse interaction phase of a round.
type Phase string

const (
	PhaseActing     Phase = "acting"     // the current player must discard / self-draw / kong
	PhaseResponding Phase = "responding" // other players may peng / direct kong / pass
	PhaseEnded      Phase = "ended"
)

// ActionKind enumerates all legal player decisions.
type ActionKind string

const (
	ActionDiscard  ActionKind = "discard"
	ActionSelfDraw ActionKind = "self_draw"
	ActionAnGang   ActionKind = "angang"
	ActionBuGang   ActionKind = "bugang"
	ActionPeng     ActionKind = "peng"
	ActionMingGang ActionKind = "minggang"
	ActionPass     ActionKind = "pass"
)

// Action is one player decision. Tile is only meaningful for discard, angang
// and bugang.
type Action struct {
	Kind ActionKind `json:"kind"`
	Tile core.Tile  `json:"tile"`
}

// Option is an action offered to a specific seat. For discard a single
// generic option is listed; every tile present in the hand may be discarded.
type Option struct {
	Kind ActionKind `json:"kind"`
	Tile *core.Tile `json:"tile,omitempty"`
}

// Discard identifies the most recent unclaimed discard while responses are
// being collected.
type Discard struct {
	Seat int       `json:"seat"`
	Tile core.Tile `json:"tile"`
}

// Event is a compact description of something that happened. Events never
// contain another player's concealed tiles.
type Event struct {
	Type string     `json:"type"`
	Seat int        `json:"seat"`
	Tile *core.Tile `json:"tile,omitempty"`
}

// RoundResult is produced once when a round ends, by self-draw or exhaustive
// draw. ScoreDeltas includes both immediate kong payments and the self-draw
// payment. WinnerSeat is -1 for a draw.
type RoundResult struct {
	RoundNo      int            `json:"roundNo"`
	DealerSeat   int            `json:"dealerSeat"`
	WinnerSeat   int            `json:"winnerSeat"`
	HandType     rules.HandType `json:"handType"`
	HandName     string         `json:"handName"`
	Fan          int            `json:"fan"`
	ScoreDeltas  [4]int         `json:"scoreDeltas"`
	WallLeft     int            `json:"wallLeft"`
	WinningHand  []core.Tile    `json:"winningHand,omitempty"`
	WinningMelds []rules.Meld   `json:"winningMelds,omitempty"`
}

// IsDraw reports whether the round ended in an exhaustive draw (荒庄).
func (r *RoundResult) IsDraw() bool { return r != nil && r.WinnerSeat < 0 }

// Sentinel errors. The room maps them to protocol error codes.
var (
	ErrRoundOver     = errors.New("round is over")
	ErrWrongPhase    = errors.New("action is not allowed in this phase")
	ErrNotYourTurn   = errors.New("not your turn")
	ErrNotEligible   = errors.New("not eligible to respond")
	ErrInvalidAction = errors.New("invalid action")
	ErrTileNotInHand = errors.New("tile is not in hand")
	ErrCannotWin     = errors.New("hand is not a winning hand")
	ErrCannotPeng    = errors.New("cannot peng this tile")
	ErrCannotGang    = errors.New("cannot kong this tile")
	ErrWallEmpty     = errors.New("wall is empty")
)

type claimFlags struct {
	peng bool
	gang bool
}

// State is the complete state of one round. Its fields are read by the room
// layer when projecting snapshots; mutation happens only through NewRound and
// Apply.
type State struct {
	RoundNo     int
	Dealer      int
	Turn        int
	Phase       Phase
	Wall        *core.Wall
	Hands       [4][core.NumTileKinds]int
	Melds       [4][]rules.Meld
	Discards    [4][]core.Tile
	DrawnTile   int  // tile kind just drawn/replacement; -1 if none
	HasDrawn    bool // self-draw / concealed kong / added kong are allowed
	LastDiscard *Discard
	Scores      [4]int // this round's deltas, including immediate kong payments
	Result      *RoundResult
	LastEvent   *Event

	claims    [4]claimFlags
	responded [4]bool
}

// NewRound deals a fresh round. Dealer receives 14 tiles (13 plus the opening
// draw), every other seat 13. dealer must be 0..3 and the wall must hold at
// least 53 tiles; the game's wall always holds 136.
func NewRound(wall *core.Wall, dealer, roundNo int) (*State, []Event, error) {
	if dealer < 0 || dealer > 3 {
		return nil, nil, errors.New("game: dealer must be 0..3")
	}
	if roundNo < 1 {
		return nil, nil, errors.New("game: round number must be >= 1")
	}
	if wall == nil || wall.Remaining() < 53 {
		return nil, nil, errors.New("game: wall needs at least 53 tiles")
	}
	s := &State{
		RoundNo:   roundNo,
		Dealer:    dealer,
		Turn:      dealer,
		Phase:     PhaseActing,
		Wall:      wall,
		DrawnTile: -1,
	}
	for round := 0; round < 13; round++ {
		for seat := 0; seat < 4; seat++ {
			t, ok := wall.DrawFront()
			if !ok {
				return nil, nil, errors.New("game: wall exhausted while dealing")
			}
			s.Hands[seat][t]++
		}
	}
	t, ok := wall.DrawFront()
	if !ok {
		return nil, nil, errors.New("game: wall exhausted on dealer draw")
	}
	s.Hands[dealer][t]++
	s.DrawnTile = int(t)
	s.HasDrawn = true
	ev := []Event{
		{Type: "round_start", Seat: dealer},
		{Type: "draw", Seat: dealer, Tile: tilePtr(t)},
	}
	s.LastEvent = &ev[len(ev)-1]
	return s, ev, nil
}

func tilePtr(t core.Tile) *core.Tile {
	c := t
	return &c
}

// AvailableActions returns the actions currently offered to seat. It is the
// single source of truth for both the UI action bar and legality checks
// (the latter are re-validated in Apply).
func (s *State) AvailableActions(seat int) []Option {
	if seat < 0 || seat > 3 || s.Phase == PhaseEnded {
		return nil
	}
	switch s.Phase {
	case PhaseActing:
		if seat != s.Turn {
			return nil
		}
		opts := make([]Option, 0, 6)
		if s.HasDrawn {
			if rules.IsWinningHand(s.Hands[seat], s.Melds[seat]) {
				opts = append(opts, Option{Kind: ActionSelfDraw})
			}
			if s.Wall != nil && s.Wall.Remaining() > 0 {
				for t := core.Tile(0); t < core.NumTileKinds; t++ {
					if s.Hands[seat][t] == core.CopiesPerKind {
						tt := t
						opts = append(opts, Option{Kind: ActionAnGang, Tile: &tt})
					}
				}
				for _, m := range s.Melds[seat] {
					if m.Kind == rules.MeldPeng && s.Hands[seat][m.Tile] > 0 {
						tt := m.Tile
						opts = append(opts, Option{Kind: ActionBuGang, Tile: &tt})
					}
				}
			}
		}
		// At least one tile is always in hand in a legal acting state.
		opts = append(opts, Option{Kind: ActionDiscard})
		return opts
	case PhaseResponding:
		if !s.isPendingResponder(seat) {
			return nil
		}
		tile := s.LastDiscard.Tile
		opts := make([]Option, 0, 3)
		if s.claims[seat].peng {
			opts = append(opts, Option{Kind: ActionPeng})
		}
		if s.claims[seat].gang && s.Wall.Remaining() > 0 {
			tt := tile
			opts = append(opts, Option{Kind: ActionMingGang, Tile: &tt})
		}
		opts = append(opts, Option{Kind: ActionPass})
		return opts
	}
	return nil
}

func (s *State) isPendingResponder(seat int) bool {
	if s.Phase != PhaseResponding || seat < 0 || seat > 3 || s.LastDiscard == nil || seat == s.LastDiscard.Seat {
		return false
	}
	if s.responded[seat] {
		return false
	}
	return s.claims[seat].peng || s.claims[seat].gang
}

// PendingSeats returns the seats from which a decision is awaited right now:
// the current player while acting, or every eligible responder that has not
// yet passed while responding.
func (s *State) PendingSeats() []int {
	if s.Phase == PhaseEnded {
		return nil
	}
	if s.Phase == PhaseActing {
		return []int{s.Turn}
	}
	var out []int
	for seat := 0; seat < 4; seat++ {
		if s.isPendingResponder(seat) {
			out = append(out, seat)
		}
	}
	return out
}

// HandCount returns the number of concealed tiles held by seat.
func (s *State) HandCount(seat int) int {
	n := 0
	for _, c := range s.Hands[seat] {
		n += c
	}
	return n
}

// HandTiles returns seat's concealed tiles in ascending order. It is used to
// project a player's own hand; never call it for another seat when building a
// snapshot.
func (s *State) HandTiles(seat int) []core.Tile {
	return core.ExpandCounts(s.Hands[seat])
}

// Apply validates and applies one action for seat, returning human-readable
// events. Illegal actions return a wrapped sentinel error and leave the state
// untouched.
func (s *State) Apply(seat int, a Action) ([]Event, error) {
	if seat < 0 || seat > 3 {
		return nil, ErrInvalidAction
	}
	if s.Phase == PhaseEnded {
		return nil, ErrRoundOver
	}
	switch a.Kind {
	case ActionDiscard:
		return s.applyDiscard(seat, a.Tile)
	case ActionSelfDraw:
		return s.applySelfDraw(seat)
	case ActionAnGang:
		return s.applyAnGang(seat, a.Tile)
	case ActionBuGang:
		return s.applyBuGang(seat, a.Tile)
	case ActionPeng:
		return s.applyPeng(seat)
	case ActionMingGang:
		return s.applyMingGang(seat)
	case ActionPass:
		return s.applyPass(seat)
	default:
		return nil, ErrInvalidAction
	}
}

func (s *State) setLastEvent(events []Event) []Event {
	if len(events) > 0 {
		ev := events[len(events)-1]
		s.LastEvent = &ev
	}
	return events
}

func (s *State) applyDiscard(seat int, tile core.Tile) ([]Event, error) {
	if s.Phase != PhaseActing {
		return nil, ErrWrongPhase
	}
	if seat != s.Turn {
		return nil, ErrNotYourTurn
	}
	if !tile.Valid() || s.Hands[seat][tile] == 0 {
		return nil, ErrTileNotInHand
	}
	s.Hands[seat][tile]--
	s.Discards[seat] = append(s.Discards[seat], tile)
	s.DrawnTile = -1
	s.HasDrawn = false
	s.LastDiscard = &Discard{Seat: seat, Tile: tile}
	ev := []Event{{Type: "discard", Seat: seat, Tile: tilePtr(tile)}}

	// Confirmed rule: when the wall has been exhausted, the discard of the
	// last drawn tile cannot be claimed and the round ends immediately.
	if s.Wall.Remaining() == 0 {
		return s.endDraw(append(ev, Event{Type: "draw_round"})...)
	}

	// Determine who may peng or directly kong this discard.
	any := false
	for p := 0; p < 4; p++ {
		s.claims[p] = claimFlags{}
		s.responded[p] = false
		if p == seat {
			continue
		}
		cnt := s.Hands[p][tile]
		if cnt >= 2 {
			s.claims[p].peng = true
			any = true
		}
		if cnt >= 3 && s.Wall.Remaining() > 0 {
			s.claims[p].gang = true
			any = true
		}
	}
	if any {
		s.Phase = PhaseResponding
		return s.setLastEvent(ev), nil
	}
	// Nobody can claim: the discard is no longer pending, clear the claim
	// marker and move on to the next seat.
	s.LastDiscard = nil
	drawEvents := s.drawFor((seat + 1) % 4)
	return s.setLastEvent(append(ev, drawEvents...)), nil
}

func (s *State) applySelfDraw(seat int) ([]Event, error) {
	if s.Phase != PhaseActing {
		return nil, ErrWrongPhase
	}
	if seat != s.Turn {
		return nil, ErrNotYourTurn
	}
	if !s.HasDrawn {
		return nil, ErrCannotWin
	}
	res, ok := rules.EvaluateWin(s.Hands[seat], s.Melds[seat])
	if !ok {
		return nil, ErrCannotWin
	}
	// Self-draw only: all three opponents pay the hand's fan value. The
	// winner's hand type is never doubled.
	for p := 0; p < 4; p++ {
		if p == seat {
			s.Scores[p] += 3 * res.Fan
		} else {
			s.Scores[p] -= res.Fan
		}
	}
	result := &RoundResult{
		RoundNo:      s.RoundNo,
		DealerSeat:   s.Dealer,
		WinnerSeat:   seat,
		HandType:     res.Type,
		HandName:     res.Name,
		Fan:          res.Fan,
		ScoreDeltas:  s.Scores,
		WallLeft:     s.Wall.Remaining(),
		WinningHand:  s.HandTiles(seat),
		WinningMelds: append([]rules.Meld(nil), s.Melds[seat]...),
	}
	s.Result = result
	s.Phase = PhaseEnded
	s.LastDiscard = nil
	s.clearClaims()
	s.DrawnTile = -1
	s.HasDrawn = false
	ev := []Event{{Type: "self_draw", Seat: seat}}
	return s.setLastEvent(ev), nil
}

func (s *State) applyAnGang(seat int, tile core.Tile) ([]Event, error) {
	if s.Phase != PhaseActing {
		return nil, ErrWrongPhase
	}
	if seat != s.Turn {
		return nil, ErrNotYourTurn
	}
	if !s.HasDrawn {
		return nil, ErrWrongPhase
	}
	if !tile.Valid() || s.Hands[seat][tile] != core.CopiesPerKind {
		return nil, ErrCannotGang
	}
	if s.Wall == nil || s.Wall.Remaining() == 0 {
		return nil, ErrWallEmpty
	}
	replacement, ok := s.Wall.DrawBack()
	if !ok {
		return nil, ErrWallEmpty
	}
	// All checks passed; mutate.
	s.Hands[seat][tile] -= 4
	s.Melds[seat] = append(s.Melds[seat], rules.Meld{Kind: rules.MeldAnGang, Tile: tile, From: -1})
	// Concealed kong: each of the other three pays 2 immediately.
	for p := 0; p < 4; p++ {
		if p == seat {
			s.Scores[p] += 6
		} else {
			s.Scores[p] -= 2
		}
	}
	s.Hands[seat][replacement]++
	s.DrawnTile = int(replacement)
	s.HasDrawn = true
	ev := []Event{{Type: "angang", Seat: seat, Tile: tilePtr(tile)}}
	return s.setLastEvent(ev), nil
}

func (s *State) applyBuGang(seat int, tile core.Tile) ([]Event, error) {
	if s.Phase != PhaseActing {
		return nil, ErrWrongPhase
	}
	if seat != s.Turn {
		return nil, ErrNotYourTurn
	}
	if !s.HasDrawn {
		return nil, ErrWrongPhase
	}
	if !tile.Valid() || s.Hands[seat][tile] == 0 {
		return nil, ErrCannotGang
	}
	meldIdx := -1
	for i := range s.Melds[seat] {
		if s.Melds[seat][i].Kind == rules.MeldPeng && s.Melds[seat][i].Tile == tile {
			meldIdx = i
			break
		}
	}
	if meldIdx < 0 {
		return nil, ErrCannotGang
	}
	if s.Wall == nil || s.Wall.Remaining() == 0 {
		return nil, ErrWallEmpty
	}
	replacement, ok := s.Wall.DrawBack()
	if !ok {
		return nil, ErrWallEmpty
	}
	s.Hands[seat][tile]--
	s.Melds[seat][meldIdx].Kind = rules.MeldBuGang
	// Added kong: each of the other three pays 1 immediately.
	for p := 0; p < 4; p++ {
		if p == seat {
			s.Scores[p] += 3
		} else {
			s.Scores[p] -= 1
		}
	}
	s.Hands[seat][replacement]++
	s.DrawnTile = int(replacement)
	s.HasDrawn = true
	ev := []Event{{Type: "bugang", Seat: seat, Tile: tilePtr(tile)}}
	return s.setLastEvent(ev), nil
}

func (s *State) applyPeng(seat int) ([]Event, error) {
	if s.Phase != PhaseResponding {
		return nil, ErrWrongPhase
	}
	if !s.isPendingResponder(seat) || !s.claims[seat].peng {
		return nil, ErrNotEligible
	}
	discarder := s.LastDiscard.Seat
	tile := s.LastDiscard.Tile
	if s.Hands[seat][tile] < 2 {
		return nil, ErrCannotPeng
	}
	s.Hands[seat][tile] -= 2
	s.popLastDiscard(discarder, tile)
	s.Melds[seat] = append(s.Melds[seat], rules.Meld{Kind: rules.MeldPeng, Tile: tile, From: discarder})
	s.Turn = seat
	s.Phase = PhaseActing
	s.HasDrawn = false
	s.DrawnTile = -1
	s.LastDiscard = nil
	s.clearClaims()
	ev := []Event{{Type: "peng", Seat: seat, Tile: tilePtr(tile)}}
	return s.setLastEvent(ev), nil
}

func (s *State) applyMingGang(seat int) ([]Event, error) {
	if s.Phase != PhaseResponding {
		return nil, ErrWrongPhase
	}
	if !s.isPendingResponder(seat) || !s.claims[seat].gang {
		return nil, ErrNotEligible
	}
	if s.Wall.Remaining() == 0 {
		return nil, ErrWallEmpty
	}
	discarder := s.LastDiscard.Seat
	tile := s.LastDiscard.Tile
	if s.Hands[seat][tile] < 3 {
		return nil, ErrCannotGang
	}
	replacement, ok := s.Wall.DrawBack()
	if !ok {
		return nil, ErrWallEmpty
	}
	s.Hands[seat][tile] -= 3
	s.popLastDiscard(discarder, tile)
	s.Melds[seat] = append(s.Melds[seat], rules.Meld{Kind: rules.MeldMingGang, Tile: tile, From: discarder})
	// Direct kong: the discarder alone pays 1.
	s.Scores[seat] += 1
	s.Scores[discarder] -= 1
	s.Hands[seat][replacement]++
	s.Turn = seat
	s.Phase = PhaseActing
	s.HasDrawn = true
	s.DrawnTile = int(replacement)
	s.LastDiscard = nil
	s.clearClaims()
	ev := []Event{{Type: "minggang", Seat: seat, Tile: tilePtr(tile)}}
	return s.setLastEvent(ev), nil
}

func (s *State) applyPass(seat int) ([]Event, error) {
	if s.Phase != PhaseResponding {
		return nil, ErrWrongPhase
	}
	if !s.isPendingResponder(seat) {
		return nil, ErrNotEligible
	}
	s.responded[seat] = true
	remaining := s.PendingSeats()
	if len(remaining) > 0 {
		return nil, nil
	}
	// Everyone passed. The last discard stays in the river; play continues
	// with the next seat after the discarder.
	discarder := s.LastDiscard.Seat
	s.clearClaims()
	s.LastDiscard = nil
	drawEvents := s.drawFor((discarder + 1) % 4)
	return drawEvents, nil
}

func (s *State) clearClaims() {
	s.claims = [4]claimFlags{}
	s.responded = [4]bool{}
}

func (s *State) popLastDiscard(discarder int, tile core.Tile) {
	river := s.Discards[discarder]
	if len(river) == 0 {
		return
	}
	// The claimed tile is always the last element of that player's river.
	if river[len(river)-1] == tile {
		s.Discards[discarder] = river[:len(river)-1]
	}
}

// drawFor gives the next normal front draw to seat and puts it in acting
// phase. It ends the round defensively if the wall is unexpectedly empty.
func (s *State) drawFor(seat int) []Event {
	t, ok := s.Wall.DrawFront()
	if !ok {
		ev, _ := s.endDraw(Event{Type: "draw_round"})
		return ev
	}
	s.Hands[seat][t]++
	s.Turn = seat
	s.Phase = PhaseActing
	s.DrawnTile = int(t)
	s.HasDrawn = true
	ev := []Event{{Type: "draw", Seat: seat, Tile: tilePtr(t)}}
	s.LastEvent = &ev[len(ev)-1]
	return ev
}

func (s *State) endDraw(events ...Event) ([]Event, error) {
	s.Result = &RoundResult{
		RoundNo:     s.RoundNo,
		DealerSeat:  s.Dealer,
		WinnerSeat:  -1,
		ScoreDeltas: s.Scores,
		WallLeft:    s.Wall.Remaining(),
		WinningHand: nil,
	}
	s.Phase = PhaseEnded
	s.LastDiscard = nil
	s.DrawnTile = -1
	s.HasDrawn = false
	s.clearClaims()
	if len(events) == 0 {
		events = []Event{{Type: "draw_round"}}
	}
	s.LastEvent = &events[len(events)-1]
	return events, nil
}

// TurnPhase returns "acting", "responding" or "" for the snapshot protocol.
func (s *State) TurnPhase() string {
	if s.Phase == PhaseEnded {
		return ""
	}
	return string(s.Phase)
}
