package room

import (
	"fmt"
	"strings"

	"mahjong/internal/protocol"
)

// RoomSummary holds sanitized room metadata for the Admin registry index.
type RoomSummary struct {
	Code           string
	Phase          string
	HostName       string
	HumanCount     int
	ConnectedCount int
	BotCount       int
	RoundNo        int
}

// RoomObserver receives lifecycle notifications when rooms update or close.
type RoomObserver interface {
	OnRoomUpdated(summary RoomSummary)
	OnRoomClosed(code, reason string)
}

// AdminRoomInspect is a sanitized live snapshot of a room for the Admin UI.
// It intentionally never exposes concealed hands, drawn tiles, wall order, or token hashes.
type AdminRoomInspect struct {
	Exists      bool                    `json:"exists"`
	Code        string                  `json:"code"`
	Phase       string                  `json:"phase,omitempty"`
	Version     int64                   `json:"version,omitempty"`
	HostSeat    *int                    `json:"hostSeat,omitempty"`
	CreatedAt   int64                   `json:"createdAt,omitempty"`
	MatchID     int64                   `json:"matchId,omitempty"`
	RoundNo     int                     `json:"roundNo,omitempty"`
	DealerSeat  *int                    `json:"dealerSeat,omitempty"`
	TurnSeat    *int                    `json:"turnSeat,omitempty"`
	TurnPhase   string                  `json:"turnPhase,omitempty"`
	WallLeft    *int                    `json:"wallLeft,omitempty"`
	DeadlineAt  int64                   `json:"deadlineAt,omitempty"`
	TimeoutMs   int64                   `json:"timeoutMs,omitempty"`
	Totals      []int                   `json:"totals,omitempty"`
	Seats       []protocol.SeatView     `json:"seats,omitempty"`
	Players     []protocol.PlayerView   `json:"players,omitempty"`
	LastDiscard *protocol.DiscardView   `json:"lastDiscard,omitempty"`
	ServerNow   int64                   `json:"serverNow,omitempty"`
	Matches     []protocol.MatchHistory `json:"matches"`
}

func (s *state) buildAdminSummaryLocked() RoomSummary {
	humanCount := 0
	connectedCount := 0
	botCount := 0
	for i := 0; i < 4; i++ {
		st := &s.seats[i]
		switch st.kind {
		case occupantHuman:
			humanCount++
			if st.connected {
				connectedCount++
			}
		case occupantBot:
			botCount++
		}
	}
	hostName := ""
	if s.hostSeat >= 0 && s.hostSeat < 4 {
		hostName = s.seats[s.hostSeat].name
	}
	return RoomSummary{
		Code:           s.r.code,
		Phase:          s.phase,
		HostName:       hostName,
		HumanCount:     humanCount,
		ConnectedCount: connectedCount,
		BotCount:       botCount,
		RoundNo:        s.roundNo,
	}
}

func (s *state) notifyObserver() {
	obs := s.r.manager.getObserver()
	if obs == nil {
		return
	}
	sum := s.buildAdminSummaryLocked()
	sig := fmt.Sprintf("%s|%s|%d|%d|%d|%d", sum.Phase, sum.HostName, sum.HumanCount, sum.ConnectedCount, sum.BotCount, sum.RoundNo)
	if sig == s.lastSummarySig {
		return
	}
	s.lastSummarySig = sig
	obs.OnRoomUpdated(sum)
}

// AdminSummary returns a sanitized summary for the room if still active.
func (r *Room) AdminSummary() (RoomSummary, bool) {
	var sum RoomSummary
	if !r.do(func() {
		sum = r.s.buildAdminSummaryLocked()
	}) {
		return RoomSummary{}, false
	}
	return sum, true
}

// AdminInspect returns sanitized room state safe for administrator viewing.
func (r *Room) AdminInspect() (AdminRoomInspect, bool) {
	var out AdminRoomInspect
	if !r.do(func() {
		s := r.s
		snap := s.snapshot(0)
		hostSeat := snap.HostSeat
		dealerSeat := snap.DealerSeat
		turnSeat := snap.TurnSeat
		wallLeft := snap.WallLeft
		totals := make([]int, 4)
		for i := 0; i < 4; i++ {
			totals[i] = snap.Totals[i]
		}
		seats := make([]protocol.SeatView, 4)
		copy(seats, snap.Seats[:])
		players := make([]protocol.PlayerView, 4)
		copy(players, snap.Players[:])
		out = AdminRoomInspect{
			Exists:      true,
			Code:        snap.Code,
			Phase:       snap.Phase,
			Version:     snap.Version,
			HostSeat:    &hostSeat,
			CreatedAt:   s.created.UnixMilli(),
			MatchID:     snap.MatchID,
			RoundNo:     snap.RoundNo,
			DealerSeat:  &dealerSeat,
			TurnSeat:    &turnSeat,
			TurnPhase:   snap.TurnPhase,
			WallLeft:    &wallLeft,
			DeadlineAt:  s.deadlineAt,
			TimeoutMs:   s.decisionTimeout,
			Totals:      totals,
			Seats:       seats,
			Players:     players,
			LastDiscard: snap.LastDiscard,
			ServerNow:   snap.ServerNow,
			Matches:     []protocol.MatchHistory{},
		}
	}) {
		return AdminRoomInspect{Exists: false, Code: r.code, Matches: []protocol.MatchHistory{}}, false
	}
	return out, true
}

// AdminForceEndMatch terminates an in-progress match cleanly and persists settlement.
func (r *Room) AdminForceEndMatch(operatorName string) error {
	var err error
	if !r.do(func() {
		s := r.s
		if s.phase != protocol.PhasePlaying && s.phase != protocol.PhaseRoundEnd {
			err = protoErr(protocol.ErrBadRequest, "当前房间不在对局中")
			return
		}
		endedBy := strings.TrimSpace(operatorName)
		if endedBy == "" {
			endedBy = "系统管理员"
		}
		s.finalizeMatchSettlementLocked(endedBy)
	}) {
		return protoErr(protocol.ErrRoomNotFound, "房间不存在或已关闭")
	}
	return err
}

// AdminKickSeat forcibly disconnects a human player at seat and removes them from the table.
func (r *Room) AdminKickSeat(seat int, reason string) bool {
	if seat < 0 || seat > 3 {
		return false
	}
	var conn Connection
	if !r.do(func() {
		s := r.s
		st := &s.seats[seat]
		if st.kind != occupantHuman || st.conn == nil {
			return
		}
		conn = st.conn
		st.conn = nil
		st.connected = false
		st.disconnectedAt = s.now()
		st.disconnectGen++
		st.takeover = false
		s.ensureHostOnline()
		s.bump()
		s.afterConnectionLost()
		s.broadcastState()
		s.scheduleTakeover(seat, st.disconnectGen)
	}) || conn == nil {
		return false
	}
	msgText := strings.TrimSpace(reason)
	if msgText == "" {
		msgText = "已被管理员移出房间"
	}
	conn.Send(protocol.ClosedMessage{
		Type:    protocol.ServerClosed,
		Code:    "ADMIN_KICKED",
		Message: msgText,
	})
	conn.Close()
	return true
}

// AdminBroadcastNotice sends an administrator notice banner to all connected human players.
func (r *Room) AdminBroadcastNotice(text string) (int, bool) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return 0, false
	}
	recipients := 0
	if !r.do(func() {
		s := r.s
		for seat := 0; seat < 4; seat++ {
			st := &s.seats[seat]
			if st.kind == occupantHuman && st.conn != nil {
				recipients++
			}
		}
		s.broadcastRaw(protocol.NoticeMessage{
			Type: protocol.ServerNotice,
			Text: trimmed,
			At:   s.now().UnixMilli(),
		})
	}) {
		return 0, false
	}
	return recipients, true
}

// AdminForceClose forcibly closes a live room by code and notifies connected players.
func (m *Manager) AdminForceClose(code, reason string) bool {
	r, ok := m.Lookup(code)
	if !ok {
		return false
	}
	msg := strings.TrimSpace(reason)
	if msg == "" {
		msg = "房间已被管理员解散"
	}
	m.removeRoom(r, msg)
	return true
}
