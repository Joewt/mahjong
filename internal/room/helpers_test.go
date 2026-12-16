package room

import (
	"encoding/json"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"mahjong/internal/core"
	"mahjong/internal/game"
	"mahjong/internal/protocol"
	"mahjong/internal/store"
	"mahjong/internal/testutil"
)

var connIDCounter uint64

func nextConnID() uint64 { return atomic.AddUint64(&connIDCounter, 1) }

type fakeConn struct {
	id     uint64
	ch     chan any
	closed chan struct{}
	once   sync.Once
}

func newFakeConn() *fakeConn {
	return &fakeConn{
		id:     nextConnID(),
		ch:     make(chan any, 4096),
		closed: make(chan struct{}),
	}
}

func (c *fakeConn) ID() uint64 { return c.id }

func (c *fakeConn) Send(v any) bool {
	select {
	case <-c.closed:
		return false
	default:
	}
	select {
	case c.ch <- v:
		return true
	default:
		return false
	}
}

func (c *fakeConn) Close() {
	c.once.Do(func() { close(c.closed) })
}

func (c *fakeConn) isClosed() bool {
	select {
	case <-c.closed:
		return true
	default:
		return false
	}
}

type testClient struct {
	t          *testing.T
	conn       *fakeConn
	mu         sync.Mutex
	latest     *protocol.StateMessage
	states     []protocol.StateMessage
	errors     []protocol.ErrorMessage
	phrases    []protocol.PhraseMessage
	welcomes   []protocol.WelcomeMessage
	closedMsgs []protocol.ClosedMessage
	notify     chan struct{}
	stop       chan struct{}
	stopOnce   sync.Once
}

func newTestClient(t *testing.T) *testClient {
	tc := &testClient{
		t:      t,
		conn:   newFakeConn(),
		notify: make(chan struct{}, 1),
		stop:   make(chan struct{}),
	}
	go tc.loop()
	t.Cleanup(tc.shutdown)
	return tc
}

func (tc *testClient) shutdown() {
	tc.stopOnce.Do(func() { close(tc.stop) })
}

func (tc *testClient) loop() {
	for {
		select {
		case m := <-tc.conn.ch:
			tc.handle(m)
		case <-tc.stop:
			return
		}
	}
}

func (tc *testClient) signal() {
	select {
	case tc.notify <- struct{}{}:
	default:
	}
}

func (tc *testClient) handle(m any) {
	tc.mu.Lock()
	switch v := m.(type) {
	case protocol.WelcomeMessage:
		tc.welcomes = append(tc.welcomes, v)
		st := protocol.StateMessage{Type: protocol.ServerState, Version: v.Version, Snapshot: v.Snapshot}
		if tc.latest == nil || st.Version >= tc.latest.Version {
			cp := st
			tc.latest = &cp
		}
	case protocol.StateMessage:
		tc.states = append(tc.states, v)
		if tc.latest == nil || v.Version >= tc.latest.Version {
			cp := v
			tc.latest = &cp
		}
	case protocol.ErrorMessage:
		tc.errors = append(tc.errors, v)
	case protocol.PhraseMessage:
		tc.phrases = append(tc.phrases, v)
	case protocol.ClosedMessage:
		tc.closedMsgs = append(tc.closedMsgs, v)
	}
	tc.mu.Unlock()
	tc.signal()
}

func (tc *testClient) waitFor(desc string, timeout time.Duration, check func() bool) {
	tc.t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		if check() {
			return
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			tc.t.Fatalf("timed out waiting for %s", desc)
		}
		timer := time.NewTimer(remaining)
		select {
		case <-tc.notify:
			timer.Stop()
		case <-timer.C:
			tc.t.Fatalf("timed out waiting for %s", desc)
		}
	}
}

func (tc *testClient) waitWelcome(desc string) protocol.WelcomeMessage {
	tc.t.Helper()
	var out protocol.WelcomeMessage
	tc.waitFor("welcome: "+desc, 3*time.Second, func() bool {
		tc.mu.Lock()
		defer tc.mu.Unlock()
		if len(tc.welcomes) > 0 {
			out = tc.welcomes[len(tc.welcomes)-1]
			return true
		}
		return false
	})
	return out
}

func (tc *testClient) waitSnapshot(desc string, pred func(protocol.Snapshot) bool) protocol.StateMessage {
	tc.t.Helper()
	var out protocol.StateMessage
	tc.waitFor("snapshot: "+desc, 5*time.Second, func() bool {
		tc.mu.Lock()
		defer tc.mu.Unlock()
		if tc.latest != nil && pred(tc.latest.Snapshot) {
			out = *tc.latest
			return true
		}
		return false
	})
	return out
}

// waitSeen scans every state message received so far (including states that
// were already superseded in the latest pointer), which is essential for
// short-lived phases such as round_end. It returns the newest match.
func (tc *testClient) waitSeen(desc string, pred func(protocol.Snapshot) bool) protocol.StateMessage {
	tc.t.Helper()
	var out protocol.StateMessage
	tc.waitFor("state ever: "+desc, 10*time.Second, func() bool {
		tc.mu.Lock()
		defer tc.mu.Unlock()
		for i := len(tc.states) - 1; i >= 0; i-- {
			if pred(tc.states[i].Snapshot) {
				out = tc.states[i]
				return true
			}
		}
		return false
	})
	return out
}

func (tc *testClient) waitError(desc string, pred func(protocol.ErrorMessage) bool) protocol.ErrorMessage {
	tc.t.Helper()
	var out protocol.ErrorMessage
	tc.waitFor("error: "+desc, 3*time.Second, func() bool {
		tc.mu.Lock()
		defer tc.mu.Unlock()
		for _, e := range tc.errors {
			if pred(e) {
				out = e
				return true
			}
		}
		return false
	})
	return out
}

func (tc *testClient) waitPhrase(desc string, pred func(protocol.PhraseMessage) bool) protocol.PhraseMessage {
	tc.t.Helper()
	var out protocol.PhraseMessage
	tc.waitFor("phrase: "+desc, 3*time.Second, func() bool {
		tc.mu.Lock()
		defer tc.mu.Unlock()
		for _, p := range tc.phrases {
			if pred(p) {
				out = p
				return true
			}
		}
		return false
	})
	return out
}

func (tc *testClient) snapshot() protocol.Snapshot {
	tc.t.Helper()
	tc.mu.Lock()
	defer tc.mu.Unlock()
	if tc.latest == nil {
		tc.t.Fatal("no snapshot received yet")
	}
	return tc.latest.Snapshot
}

func (tc *testClient) errorCount() int {
	tc.mu.Lock()
	defer tc.mu.Unlock()
	return len(tc.errors)
}

func (tc *testClient) errorsSnapshot() []protocol.ErrorMessage {
	tc.mu.Lock()
	defer tc.mu.Unlock()
	return append([]protocol.ErrorMessage(nil), tc.errors...)
}

func (tc *testClient) closedSnapshot() []protocol.ClosedMessage {
	tc.mu.Lock()
	defer tc.mu.Unlock()
	return append([]protocol.ClosedMessage(nil), tc.closedMsgs...)
}

// eventually polls fn until it returns true or times out (for conditions not
// tied to a client notification channel, e.g. manager lookup).
func eventually(t *testing.T, desc string, timeout time.Duration, fn func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if fn() {
			return
		}
		time.Sleep(2 * time.Millisecond)
	}
	if !fn() {
		t.Fatalf("timed out waiting for %s", desc)
	}
}

func newEnv(t *testing.T, mutate func(*Config)) (*Manager, *store.SQLite) {
	t.Helper()
	cfg := TestConfig()
	if mutate != nil {
		mutate(&cfg)
	}
	st, err := store.Open(filepath.Join(t.TempDir(), "room-test.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	m := NewManager(cfg, st)
	t.Cleanup(func() {
		m.Shutdown()
		_ = st.Close()
	})
	return m, st
}

// setupLobby creates a room with host "房主" already connected.
func setupLobby(t *testing.T, m *Manager) (code string, host *testClient, hostToken string, r *Room) {
	t.Helper()
	code, hostToken, seat, err := m.CreateRoom("房主", "")
	if err != nil {
		t.Fatalf("CreateRoom: %v", err)
	}
	if seat != 0 {
		t.Fatalf("host seat = %d, want 0", seat)
	}
	r, ok := m.Lookup(code)
	if !ok {
		t.Fatal("room not found after creation")
	}
	host = newTestClient(t)
	if perr := r.Join(host.conn, protocol.ClientMessage{Type: protocol.ClientJoin, Code: code, Token: hostToken}); perr != nil {
		t.Fatalf("host join: %v", perr)
	}
	host.waitWelcome("host")
	host.waitSnapshot("host lobby", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhaseLobby && s.HostSeat == 0 && s.Seats[0].Kind == protocol.SeatHuman && s.Seats[0].Connected
	})
	return code, host, hostToken, r
}

func joinGuest(t *testing.T, r *Room, name, token string) (*testClient, protocol.WelcomeMessage, string) {
	t.Helper()
	tc := newTestClient(t)
	if perr := r.Join(tc.conn, protocol.ClientMessage{Type: protocol.ClientJoin, Name: name, Token: token}); perr != nil {
		t.Fatalf("join %q: %v", name, perr)
	}
	w := tc.waitWelcome(name)
	tc.waitSnapshot("joined "+name, func(s protocol.Snapshot) bool {
		if token != "" {
			return s.Seats[w.Seat].Kind == protocol.SeatHuman && s.Seats[w.Seat].Connected
		}
		return s.Seats[w.Seat].Kind == protocol.SeatHuman && s.Seats[w.Seat].Connected && w.Token != ""
	})
	return tc, w, w.Token
}

func sendMsg(r *Room, tc *testClient, msg protocol.ClientMessage) {
	r.HandleMessage(tc.conn.ID(), msg)
}

func intPtr(v int) *int { return &v }

func actionMsg(reqID, action string, tile *int) protocol.ClientMessage {
	return protocol.ClientMessage{Type: protocol.ClientAction, RequestID: reqID, Action: action, Tile: tile}
}

func hostStartMatch(t *testing.T, r *Room, host *testClient, reqID string) protocol.StateMessage {
	t.Helper()
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientStart, RequestID: reqID})
	return host.waitSnapshot("playing after start", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhasePlaying || s.Phase == protocol.PhaseRoundEnd || s.Phase == protocol.PhaseSettled
	})
}

// frozenGameConfig is used by rigged-state tests: robots never get a chance
// to act before the test injects its deterministic game, and decision timers
// are long unless a test overrides them.
func frozenGameConfig() func(*Config) {
	return func(c *Config) {
		c.BotDelayMin = 5 * time.Second
		c.BotDelayMax = 5 * time.Second
		c.TurnTimeout = 5 * time.Second
		c.BotTurnTimeout = 5 * time.Second
		c.ResponseTimeout = 5 * time.Second
		c.ResultDelay = 5 * time.Second
		c.DealDelay = 0
		c.TakeoverAfter = 5 * time.Second
		c.CleanupAfter = 5 * time.Second
	}
}

// pengRigHands is a deterministic 13-tile-per-seat setup used by several
// tests: host (seat 0) receives 5p as the opening draw and can discard it;
// seat 1 holds a pair of 5p and may peng.
func pengRigHands(t *testing.T) [4][]core.Tile {
	t.Helper()
	return [4][]core.Tile{
		testutil.Tiles(t, "123m 456m 789s 11m 9p 8p"),
		testutil.Tiles(t, "55p 123m 456m 789s E 9s"),
		testutil.Tiles(t, "234m 567m 345s 678s 2p"),
		testutil.Tiles(t, "345m 678m 456s 789s 3p"),
	}
}

// replaceGame swaps the current round state for a deterministic game after
// the room has started a real match (so seats, bots and the match row exist).
func replaceGame(t *testing.T, r *Room, g *game.State) {
	t.Helper()
	if !r.do(func() {
		s := r.s
		s.phase = protocol.PhasePlaying
		s.game = g
		s.dealer = g.Dealer
		s.roundNo = g.RoundNo
		s.roundResult = nil
		s.settlement = nil
		s.lastEvent = g.LastEvent
		s.pendingDealDelay = false
		s.setupDecisionLocked()
		s.bump()
		s.broadcastState()
	}) {
		t.Fatal("room stopped while replacing game")
	}
}

func snapshotJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
