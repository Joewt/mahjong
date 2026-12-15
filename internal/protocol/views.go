package protocol

import (
	"mahjong/internal/core"
	"mahjong/internal/game"
	"mahjong/internal/rules"
)

// MeldView is a public exposed meld.
type MeldView struct {
	Kind string `json:"kind"` // peng | ming_gang | an_gang | bu_gang
	Tile int    `json:"tile"`
	From int    `json:"from"` // discarder seat for peng / direct kong, -1 otherwise
}

// TileFromMeld converts a rules meld into its wire view.
func TileFromMeld(m rules.Meld) MeldView {
	return MeldView{Kind: m.Kind.String(), Tile: int(m.Tile), From: m.From}
}

// TileViews converts a meld slice, always returning a non-nil slice.
func TileViews(ms []rules.Meld) []MeldView {
	out := make([]MeldView, 0, len(ms))
	for _, m := range ms {
		out = append(out, TileFromMeld(m))
	}
	return out
}

// SeatView is the public information about a seat.
type SeatView struct {
	Seat      int    `json:"seat"`
	Kind      string `json:"kind"` // empty | human | bot
	Name      string `json:"name,omitempty"`
	Connected bool   `json:"connected"`
	Takeover  bool   `json:"takeover"` // offline human currently played by a bot
	BotLevel  string `json:"botLevel,omitempty"`
	IsHost    bool   `json:"isHost"`
	// TakeoverAt is the Unix-millisecond time at which an offline human seat
	// will be taken over by a bot (disconnect time + takeover timeout). It is
	// present only for offline humans that are not yet in takeover.
	TakeoverAt int64 `json:"takeoverAt,omitempty"`
}

// PlayerView is the public in-round view of one seat. It never contains
// concealed tiles: only their count, melds and discard river.
type PlayerView struct {
	Seat      int        `json:"seat"`
	HandCount int        `json:"handCount"`
	Melds     []MeldView `json:"melds"`
	Discards  []int      `json:"discards"`
}

// SelfView is the private slice of a snapshot sent only to the seat itself.
type SelfView struct {
	Seat       int           `json:"seat"`
	Hand       []int         `json:"hand"`
	DrawnTile  *int          `json:"drawnTile"`
	Melds      []MeldView    `json:"melds"`
	Options    []game.Option `json:"options"`
	DeadlineAt int64         `json:"deadlineAt"`
	TimeoutMs  int64         `json:"timeoutMs"`
}

// DiscardView is the currently claimable discard.
type DiscardView struct {
	Seat int `json:"seat"`
	Tile int `json:"tile"`
}

// RoundResultView is the result of one completed round. WinnerSeat is -1 for
// an exhaustive draw (荒庄). Totals are cumulative match scores right after
// this round.
type RoundResultView struct {
	RoundNo      int        `json:"roundNo"`
	DealerSeat   int        `json:"dealerSeat"`
	WinnerSeat   int        `json:"winnerSeat"`
	IsDraw       bool       `json:"isDraw"`
	HandType     string     `json:"handType"`
	HandName     string     `json:"handName"`
	Fan          int        `json:"fan"`
	ScoreDeltas  [4]int     `json:"scoreDeltas"`
	Totals       [4]int     `json:"totals"`
	WallLeft     int        `json:"wallLeft"`
	WinningHand  []int      `json:"winningHand,omitempty"`
	WinningMelds []MeldView `json:"winningMelds,omitempty"`
	EndedAt      string     `json:"endedAt,omitempty"`
}

// NewRoundResultView converts a game result. winningHand is revealed only
// after the round has ended, which is safe to broadcast.
func NewRoundResultView(res *game.RoundResult, totals [4]int, endedAt string) *RoundResultView {
	if res == nil {
		return nil
	}
	v := &RoundResultView{
		RoundNo:     res.RoundNo,
		DealerSeat:  res.DealerSeat,
		WinnerSeat:  res.WinnerSeat,
		IsDraw:      res.IsDraw(),
		HandType:    string(res.HandType),
		HandName:    res.HandName,
		Fan:         res.Fan,
		ScoreDeltas: res.ScoreDeltas,
		Totals:      totals,
		WallLeft:    res.WallLeft,
		EndedAt:     endedAt,
	}
	if !res.IsDraw() {
		v.WinningHand = make([]int, 0, len(res.WinningHand))
		for _, t := range res.WinningHand {
			v.WinningHand = append(v.WinningHand, int(t))
		}
		v.WinningMelds = TileViews(res.WinningMelds)
	}
	return v
}

// RankingEntry is one line of the final settlement.
type RankingEntry struct {
	Rank     int    `json:"rank"`
	Seat     int    `json:"seat"`
	Name     string `json:"name"`
	IsBot    bool   `json:"isBot"`
	BotLevel string `json:"botLevel,omitempty"`
	Score    int    `json:"score"`
}

// SettlementView is the final result of a match.
type SettlementView struct {
	MatchID int64             `json:"matchId"`
	EndedAt string            `json:"endedAt"`
	EndedBy string            `json:"endedBy"`
	Ranking []RankingEntry    `json:"ranking"`
	Rounds  []RoundResultView `json:"rounds"`
	// Carryover holds score deltas from an unfinished round that were kept at
	// settlement (only kong payments can exist in an unfinished round). It is
	// finalTotals minus the sum of completed rounds' deltas.
	Carryover [4]int `json:"carryover"`
}

// EventView is a sanitised public event. Draw events never carry the tile.
type EventView struct {
	Type string `json:"type"`
	Seat int    `json:"seat"`
	Tile *int   `json:"tile,omitempty"`
}

// SanitizeEvent strips hidden information from a game event before it is put
// into a snapshot. In particular, a normal draw reveals only which seat drew,
// never which tile.
func SanitizeEvent(ev *game.Event) *EventView {
	if ev == nil {
		return nil
	}
	out := &EventView{Type: ev.Type, Seat: ev.Seat}
	if ev.Tile != nil && ev.Type != "draw" && ev.Type != "round_start" && ev.Type != "self_draw" {
		t := int(*ev.Tile)
		out.Tile = &t
	}
	return out
}

// Snapshot is the complete client-visible state for one seat.
type Snapshot struct {
	Code        string           `json:"code"`
	Phase       string           `json:"phase"`
	Version     int64            `json:"version"`
	HostSeat    int              `json:"hostSeat"`
	Seats       [4]SeatView      `json:"seats"`
	MatchID     int64            `json:"matchId"`
	RoundNo     int              `json:"roundNo"`
	DealerSeat  int              `json:"dealerSeat"`
	Totals      [4]int           `json:"totals"`
	Players     [4]PlayerView    `json:"players"`
	Self        SelfView         `json:"self"`
	TurnSeat    int              `json:"turnSeat"`
	TurnPhase   string           `json:"turnPhase"`
	WallLeft    int              `json:"wallLeft"`
	LastDiscard *DiscardView     `json:"lastDiscard"`
	RoundResult *RoundResultView `json:"roundResult"`
	Settlement  *SettlementView  `json:"settlement"`
	LastEvent   *EventView       `json:"lastEvent"`
	ServerNow   int64            `json:"serverNow"`
}

// PhraseView is one fixed quick phrase offered by the server.
type PhraseView struct {
	ID    string `json:"id"`
	Text  string `json:"text"`
	Emoji string `json:"emoji"`
}

// EnsureTile is a tiny helper used in tests and conversions.
func EnsureTile(t core.Tile) int { return int(t) }
