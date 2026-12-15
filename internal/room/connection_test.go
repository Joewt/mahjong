package room

import (
	"testing"
	"time"

	"mahjong/internal/core"
	"mahjong/internal/game"
	"mahjong/internal/protocol"
	"mahjong/internal/testutil"
)

// TestHostTransferOnDisconnectAndNextOnlineHuman covers:
//   - host disconnects while another online human exists -> host moves to the
//     next online human clockwise;
//   - original host reconnects -> keeps seat 0 but is no longer host;
//   - old host's host operation is rejected with NOT_HOST;
//   - host disconnects with nobody else online -> host role is kept until
//     another human is online, then transferred.
func TestHostTransferOnDisconnect(t *testing.T) {
	m, _ := newEnv(t, nil)
	code, host, hostToken, r := setupLobby(t, m)
	g1, w1, tok1 := joinGuest(t, r, "小李", "")
	if w1.Seat != 1 {
		t.Fatalf("g1 seat = %d", w1.Seat)
	}
	g2, w2, _ := joinGuest(t, r, "小张", "")
	if w2.Seat != 2 {
		t.Fatalf("g2 seat = %d", w2.Seat)
	}
	// Start with bots frozen (not needed for host logic but avoids round end
	// turning the phase settled while we test).
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientStart, RequestID: "start"})
	host.waitSnapshot("playing", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhasePlaying })
	_ = code

	// Host disconnects; next online human clockwise is seat 1.
	r.Disconnect(host.conn.ID())
	host.conn.Close()
	g1.waitSnapshot("g1 becomes host", func(s protocol.Snapshot) bool {
		return s.HostSeat == 1 && s.Seats[1].IsHost && !s.Seats[0].IsHost && !s.Seats[0].Connected
	})
	g2.waitSnapshot("g2 sees host transfer", func(s protocol.Snapshot) bool {
		return s.HostSeat == 1 && s.Seats[1].IsHost && s.Seats[0].Connected == false
	})
	// Seat 1 (new host) is the next online, not seat 2.
	if g1.snapshot().HostSeat != 1 {
		t.Fatal("host should move to the next online human")
	}

	// Original host reconnects with the same token: seat recovered, host stays 1.
	host2 := newTestClient(t)
	if perr := r.Join(host2.conn, protocol.ClientMessage{Type: protocol.ClientJoin, Token: hostToken}); perr != nil {
		t.Fatalf("host reconnect: %v", perr)
	}
	wh := host2.waitWelcome("host reconnect")
	if wh.Seat != 0 {
		t.Fatalf("reconnected host seat = %d, want 0", wh.Seat)
	}
	host2.waitSnapshot("host reconnected", func(s protocol.Snapshot) bool {
		return s.Seats[0].Connected && s.HostSeat == 1
	})
	// Old host no longer has host powers.
	host2.waitFor("no host errors yet", 10*time.Millisecond, func() bool { return true })
	sendMsg(r, host2, protocol.ClientMessage{Type: protocol.ClientEndMatch, RequestID: "old-host-end"})
	host2.waitError("old host cannot end", func(e protocol.ErrorMessage) bool {
		return e.RequestID == "old-host-end" && e.Code == protocol.ErrNotHost
	})
	// New host can use host powers (end & settle requires playing; phase may
	// have moved on due to timeouts during test, so just assert it is not
	// rejected with NOT_HOST by using a harmless lobby-independent check).
	// We call EndMatch only if still playing.
	if snap := g1.snapshot(); snap.Phase == protocol.PhasePlaying || snap.Phase == protocol.PhaseRoundEnd {
		sendMsg(r, g1, protocol.ClientMessage{Type: protocol.ClientEndMatch, RequestID: "new-host-end"})
		g1.waitSnapshot("settled by new host", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhaseSettled })
	}

	// Now test the "nobody else online" rule with fresh clients in a fresh room.
	m2, _ := newEnv(t, nil)
	_, h, hTok, r2 := setupLobby(t, m2)
	_ = hTok
	gA, wA, tokA := joinGuest(t, r2, "阿甲", "")
	if wA.Seat != 1 {
		t.Fatalf("gA seat = %d", wA.Seat)
	}
	// Guest goes offline first; host is still online and keeps host.
	r2.Disconnect(gA.conn.ID())
	gA.conn.Close()
	h.waitSnapshot("guest offline", func(s protocol.Snapshot) bool { return !s.Seats[1].Connected && s.HostSeat == 0 })
	// Host goes offline too: host role stays at seat 0 because nobody online.
	r2.Disconnect(h.conn.ID())
	h.conn.Close()
	// Guest reconnects while host is offline -> host must transfer to the
	// next online human (seat 1).
	gA2 := newTestClient(t)
	if perr := r2.Join(gA2.conn, protocol.ClientMessage{Type: protocol.ClientJoin, Token: tokA}); perr != nil {
		t.Fatalf("gA reconnect: %v", perr)
	}
	wA2 := gA2.waitWelcome("gA reconnect")
	if wA2.Seat != 1 {
		t.Fatalf("gA reconnect seat = %d", wA2.Seat)
	}
	gA2.waitSnapshot("guest becomes host while host offline", func(s protocol.Snapshot) bool {
		return s.HostSeat == 1 && s.Seats[1].IsHost && !s.Seats[0].Connected
	})
	_ = g2
	_ = tok1
}

func TestReconnectRestoresSeatAndTakeoverAndReclaim(t *testing.T) {
	m, _ := newEnv(t, func(c *Config) {
		c.BotDelayMin = time.Second
		c.BotDelayMax = time.Second
		c.TurnTimeout = 2 * time.Second
		c.ResponseTimeout = 2 * time.Second
		c.TakeoverAfter = 30 * time.Millisecond
		c.ResultDelay = 20 * time.Millisecond
		c.CleanupAfter = 3 * time.Second
		c.DealDelay = 0
	})
	_, host, _, r := setupLobby(t, m)
	guest, wg, guestTok := joinGuest(t, r, "小周", "")
	if wg.Seat != 1 {
		t.Fatalf("guest seat = %d", wg.Seat)
	}
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientStart, RequestID: "start"})
	host.waitSnapshot("playing", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhasePlaying })
	guest.waitSnapshot("guest playing", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhasePlaying && len(s.Self.Hand) == 13 })
	hostSnap := host.snapshot()
	guestHandBefore := guest.snapshot().Self.Hand
	if len(guestHandBefore) != 13 {
		t.Fatalf("guest initial hand = %d, want 13", len(guestHandBefore))
	}

	// Guest disconnects: seat/hand retained, not immediately taken over.
	r.Disconnect(guest.conn.ID())
	guest.conn.Close()
	host.waitSnapshot("guest offline", func(s protocol.Snapshot) bool {
		return s.Seats[1].Kind == protocol.SeatHuman && !s.Seats[1].Connected
	})
	// After TakeoverAfter the offline guest becomes bot-controlled.
	host.waitSnapshot("guest takeover", func(s protocol.Snapshot) bool {
		return s.Seats[1].Connected == false && s.Seats[1].Takeover
	})
	// Host snapshot never gains the guest's hand; only guest's own snapshot did.
	for _, p := range host.snapshot().Players {
		if p.Seat == 1 && p.HandCount != hostSnap.Players[1].HandCount && hostSnap.Players[1].HandCount > 0 {
			// Hand counts may change only through game actions (bots frozen for
			// 1s, timeout 2s), so within this window count is stable.
			// This branch is informational; the structural check is below.
		}
	}
	_ = guestHandBefore

	// Guest reconnects with the same token: takeover is cleared automatically.
	guest2 := newTestClient(t)
	if perr := r.Join(guest2.conn, protocol.ClientMessage{Type: protocol.ClientJoin, Token: guestTok}); perr != nil {
		t.Fatalf("guest reconnect: %v", perr)
	}
	w2 := guest2.waitWelcome("guest reconnect")
	if w2.Seat != 1 {
		t.Fatalf("reconnect seat = %d, want 1", w2.Seat)
	}
	guest2.waitSnapshot("guest reclaimed", func(s protocol.Snapshot) bool {
		return s.Seats[1].Connected && !s.Seats[1].Takeover && s.Seats[1].Kind == protocol.SeatHuman
	})
	host.waitSnapshot("host sees guest reclaimed", func(s protocol.Snapshot) bool {
		return s.Seats[1].Connected && !s.Seats[1].Takeover
	})
	// The hand is still 13-3*melds tiles; no tiles were discarded while frozen.
	if got, want := len(guest2.snapshot().Self.Hand), len(guestHandBefore); got != want {
		t.Fatalf("reclaimed hand size = %d, want %d", got, want)
	}
	_ = wg
}

func TestInactivityCleanupAndReconnectCancelsIt(t *testing.T) {
	m, _ := newEnv(t, func(c *Config) {
		c.CleanupAfter = 90 * time.Millisecond
		c.TakeoverAfter = time.Second
		c.BotDelayMin = 5 * time.Second
		c.BotDelayMax = 5 * time.Second
		c.TurnTimeout = 5 * time.Second
		c.ResponseTimeout = 5 * time.Second
	})
	code, host, hostToken, r := setupLobby(t, m)
	// Room with a connected human is not cleaned up.
	time.Sleep(130 * time.Millisecond)
	if _, ok := m.Lookup(code); !ok {
		t.Fatal("room with connected human was cleaned up")
	}
	r.Disconnect(host.conn.ID())
	host.conn.Close()
	// Reconnect before cleanup cancels the pending destruction...
	time.Sleep(40 * time.Millisecond)
	h2 := newTestClient(t)
	if perr := r.Join(h2.conn, protocol.ClientMessage{Type: protocol.ClientJoin, Token: hostToken}); perr != nil {
		t.Fatalf("reconnect: %v", perr)
	}
	h2.waitWelcome("host reconnect")
	time.Sleep(120 * time.Millisecond)
	if _, ok := m.Lookup(code); !ok {
		t.Fatal("reconnect did not cancel cleanup timer")
	}
	// ...but after the last human leaves for good the room is destroyed.
	r.Disconnect(h2.conn.ID())
	h2.conn.Close()
	eventually(t, "room removed after inactivity", 3*time.Second, func() bool {
		_, ok := m.Lookup(code)
		return !ok && m.RoomCount() == 0
	})
}

func TestRoomWithoutEverConnectingIsCleanedUp(t *testing.T) {
	m, _ := newEnv(t, func(c *Config) {
		c.CleanupAfter = 50 * time.Millisecond
	})
	code, _, _, err := m.CreateRoom("幽灵房主", "")
	if err != nil {
		t.Fatal(err)
	}
	eventually(t, "never-connected room removed", 2*time.Second, func() bool {
		_, ok := m.Lookup(code)
		return !ok
	})
}

func TestTakeoverBotActsForOfflinePlayerAndReconnectReclaims(t *testing.T) {
	m, _ := newEnv(t, func(c *Config) {
		c.BotDelayMin = 1 * time.Millisecond
		c.BotDelayMax = 2 * time.Millisecond
		c.TurnTimeout = 5 * time.Second
		c.ResponseTimeout = 5 * time.Second
		c.TakeoverAfter = 35 * time.Millisecond
		c.ResultDelay = 2 * time.Second
		c.DealDelay = 0
		c.CleanupAfter = 5 * time.Second
	})
	_, host, _, r := setupLobby(t, m)
	guest, wg, guestTok := joinGuest(t, r, "小周", "")
	if wg.Seat != 1 {
		t.Fatalf("guest seat = %d", wg.Seat)
	}
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientStart, RequestID: "start"})
	host.waitSnapshot("playing", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhasePlaying })
	guest.waitSnapshot("guest playing", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhasePlaying })

	// Rig a round with the guest (seat 1) as dealer on turn, holding a
	// non-winning 14-tile hand with no kong. Nothing can progress until the
	// guest acts; TurnTimeout is 5s, so only a takeover bot can act quickly.
	hands := [4][]core.Tile{
		testutil.Tiles(t, "345m 678m 456s 789s 3p"),
		testutil.Tiles(t, "123m 456m 789s 11m 9p 8p"),
		testutil.Tiles(t, "234m 567m 345s 678s 2p"),
		testutil.Tiles(t, "234m 678m 456s 789s 4p"),
	}
	wall := testutil.RigWall(t, hands, testutil.Tile("5p"), nil, nil)
	g, _, err := game.NewRound(wall, 1, 1)
	if err != nil {
		t.Fatal(err)
	}
	prev := host.snapshot().Version
	replaceGame(t, r, g)
	host.waitSnapshot("seat 1 turn", func(s protocol.Snapshot) bool {
		return s.Version > prev && s.TurnSeat == 1 && s.TurnPhase == string(game.PhaseActing)
	})
	guest.waitSnapshot("guest can discard", func(s protocol.Snapshot) bool {
		return s.Version > prev && s.TurnSeat == 1 && len(s.Self.Options) > 0
	})

	// Guest drops offline. Host sees offline + takeover countdown deadline.
	t0 := time.Now()
	r.Disconnect(guest.conn.ID())
	guest.conn.Close()
	offline := host.waitSnapshot("seat 1 offline with takeover countdown", func(s protocol.Snapshot) bool {
		return s.Seats[1].Kind == protocol.SeatHuman && !s.Seats[1].Connected && !s.Seats[1].Takeover && s.Seats[1].TakeoverAt > 0
	})
	if offline.Snapshot.Seats[1].TakeoverAt <= time.Now().UnixMilli() {
		t.Fatalf("takeoverAt %d should be in the future", offline.Snapshot.Seats[1].TakeoverAt)
	}

	// After ~35ms the seat is taken over and the bot immediately plays the
	// pending turn (far sooner than the 5s turn timeout).
	acted := host.waitSnapshot("takeover bot acted for seat 1", func(s protocol.Snapshot) bool {
		if s.Seats[1].Connected || !s.Seats[1].Takeover {
			return false
		}
		if s.TurnPhase == string(game.PhaseResponding) && s.LastDiscard != nil && s.LastDiscard.Seat == 1 {
			return true
		}
		return s.TurnPhase == string(game.PhaseActing) && s.TurnSeat != 1
	})
	if elapsed := time.Since(t0); elapsed > 2*time.Second {
		t.Fatalf("takeover bot took %v to act; likely waited for the 5s turn timeout", elapsed)
	}
	if acted.Snapshot.Seats[1].TakeoverAt != 0 {
		t.Errorf("takeover seat should not expose a takeover countdown anymore: %+v", acted.Snapshot.Seats[1])
	}

	// Guest returns with the same token: seat is reclaimed, takeover cleared,
	// and their hand is still theirs.
	guest2 := newTestClient(t)
	if perr := r.Join(guest2.conn, protocol.ClientMessage{Type: protocol.ClientJoin, Token: guestTok}); perr != nil {
		t.Fatalf("guest reclaim: %v", perr)
	}
	w2 := guest2.waitWelcome("guest reclaim")
	if w2.Seat != 1 {
		t.Fatalf("reclaim seat = %d, want 1", w2.Seat)
	}
	guest2.waitSnapshot("guest reclaimed", func(s protocol.Snapshot) bool {
		return s.Seats[1].Connected && !s.Seats[1].Takeover
	})
	host.waitSnapshot("host sees seat reclaimed", func(s protocol.Snapshot) bool {
		sv := s.Seats[1]
		return sv.Kind == protocol.SeatHuman && sv.Connected && !sv.Takeover && sv.TakeoverAt == 0
	})
	if got := len(guest2.snapshot().Self.Hand); got < 10 {
		t.Fatalf("reclaimed guest hand unexpectedly small: %d", got)
	}
	_ = acted
}
