package room

import (
	"mahjong/internal/core"
	"mahjong/internal/game"
	"mahjong/internal/protocol"
)

func intTiles(tiles []core.Tile) []int {
	out := make([]int, 0, len(tiles))
	for _, t := range tiles {
		out = append(out, int(t))
	}
	return out
}

// snapshot builds the complete client-visible state for one seat. This is the
// security boundary against hidden-information leaks:
//   - Self contains only this seat's concealed tiles, drawn tile and options.
//   - Players contains only hand counts, public melds and public rivers.
//   - Events are sanitised so normal draws never reveal the drawn tile.
//   - Deadline/options are only attached when this seat actually has a
//     pending decision.
func (s *state) snapshot(seat int) protocol.Snapshot {
	nowMs := s.now().UnixMilli()
	snap := protocol.Snapshot{
		Code:       s.r.code,
		Phase:      s.phase,
		Version:    s.version,
		HostSeat:   s.hostSeat,
		RoundNo:    s.roundNo,
		DealerSeat: -1,
		Totals:     s.liveTotals(),
		TurnSeat:   -1,
		ServerNow:  nowMs,
		Self: protocol.SelfView{
			Seat:       seat,
			Hand:       []int{},
			Melds:      []protocol.MeldView{},
			Options:    []game.Option{},
			DeadlineAt: 0,
			TimeoutMs:  0,
		},
	}
	if s.match != nil {
		snap.MatchID = s.match.id
	}

	active := s.phase == protocol.PhasePlaying || s.phase == protocol.PhaseRoundEnd
	for i := 0; i < 4; i++ {
		st := &s.seats[i]
		sv := protocol.SeatView{
			Seat:   i,
			IsHost: i == s.hostSeat,
		}
		switch st.kind {
		case occupantEmpty:
			sv.Kind = protocol.SeatEmpty
		case occupantHuman:
			sv.Kind = protocol.SeatHuman
			sv.Name = st.name
			sv.Connected = st.connected
			sv.Takeover = st.takeover && active
			if active && !st.connected && !st.takeover && !st.disconnectedAt.IsZero() {
				// Countdown until the 120s takeover; clients render the
				// remaining time against server-synchronised clocks.
				sv.TakeoverAt = st.disconnectedAt.Add(s.cfg().TakeoverAfter).UnixMilli()
			}
		case occupantBot:
			sv.Kind = protocol.SeatBot
			sv.Name = st.name
			sv.Connected = true
			sv.BotLevel = string(st.botLevel)
		}
		snap.Seats[i] = sv
		snap.Players[i] = protocol.PlayerView{
			Seat:     i,
			Melds:    []protocol.MeldView{},
			Discards: []int{},
		}
	}

	if active && s.game != nil {
		g := s.game
		snap.DealerSeat = g.Dealer
		snap.WallLeft = g.Wall.Remaining()
		if s.phase == protocol.PhasePlaying {
			snap.TurnSeat = g.Turn
			snap.TurnPhase = g.TurnPhase()
		}
		// Public table information for every seat.
		for i := 0; i < 4; i++ {
			p := &snap.Players[i]
			p.HandCount = g.HandCount(i)
			p.Melds = protocol.TileViews(g.Melds[i])
			p.Discards = intTiles(g.Discards[i])
		}
		// Private information for the recipient only.
		self := &snap.Self
		self.Hand = intTiles(g.HandTiles(seat))
		self.Melds = protocol.TileViews(g.Melds[seat])
		if s.phase == protocol.PhasePlaying {
			if seat == g.Turn && g.HasDrawn && g.DrawnTile >= 0 {
				d := g.DrawnTile
				self.DrawnTile = &d
			}
			opts := g.AvailableActions(seat)
			if len(opts) > 0 {
				self.Options = opts
				self.DeadlineAt = s.deadlineAt
				self.TimeoutMs = s.decisionTimeout
			}
			if g.LastDiscard != nil {
				snap.LastDiscard = &protocol.DiscardView{Seat: g.LastDiscard.Seat, Tile: int(g.LastDiscard.Tile)}
			}
			snap.LastEvent = protocol.SanitizeEvent(s.lastEvent)
		} else {
			// Round end: table stays visible behind the result modal, but no
			// further action or countdown is offered.
			snap.RoundResult = s.roundResult
			snap.LastEvent = protocol.SanitizeEvent(s.lastEvent)
		}
	}
	if s.phase == protocol.PhaseSettled {
		snap.Settlement = s.settlement
	}
	return snap
}

// Preview returns lightweight lobby/join information for a room code without
// exposing seats' private data. This backs GET /api/rooms/{code}.
func (m *Manager) Preview(code string) protocol.RoomPreview {
	r, ok := m.Lookup(code)
	if !ok {
		return protocol.RoomPreview{Exists: false}
	}
	var out protocol.RoomPreview
	if !r.do(func() {
		s := r.s
		out.Exists = true
		out.Phase = s.phase
		out.Locked = s.phase != protocol.PhaseLobby
		for i := range s.seats {
			if s.seats[i].kind == occupantHuman {
				out.HumanCount++
			}
		}
		if s.hostSeat >= 0 {
			out.HostName = s.seats[s.hostSeat].name
		}
	}) {
		return protocol.RoomPreview{Exists: false}
	}
	return out
}
