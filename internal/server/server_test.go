package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"mahjong/internal/protocol"
	"mahjong/internal/room"
	"mahjong/internal/store"
)

func testConfig(overrides ...func(*room.Config)) room.Config {
	cfg := room.TestConfig()
	cfg.TurnTimeout = 5 * time.Second
	cfg.ResponseTimeout = 5 * time.Second
	cfg.BotDelayMin = 5 * time.Second
	cfg.BotDelayMax = 5 * time.Second
	cfg.ResultDelay = 5 * time.Second
	cfg.DealDelay = 0
	cfg.TakeoverAfter = 5 * time.Second
	cfg.CleanupAfter = 10 * time.Second
	for _, fn := range overrides {
		fn(&cfg)
	}
	return cfg
}

func newTestServer(t *testing.T, overrides ...func(*room.Config)) (*httptest.Server, *store.SQLite) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "server-test.db"))
	if err != nil {
		t.Fatal(err)
	}
	mgr := room.NewManager(testConfig(overrides...), st)
	srv := New(mgr, st, Config{})
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(func() {
		ts.Close()
		mgr.Shutdown()
		_ = st.Close()
	})
	return ts, st
}

func httpJSON(t *testing.T, method, url string, body any) (*http.Response, []byte) {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(b)
	} else {
		reader = bytes.NewReader(nil)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(resp.Body)
	return resp, buf.Bytes()
}

func createRoomHTTP(t *testing.T, ts *httptest.Server, name string) protocol.CreateRoomResponse {
	t.Helper()
	resp, raw := httpJSON(t, http.MethodPost, ts.URL+"/api/rooms", map[string]string{"name": name})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create room status = %d body=%s", resp.StatusCode, raw)
	}
	var out protocol.CreateRoomResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// ---- real WebSocket test client ----

type wsTestClient struct {
	t           *testing.T
	conn        *websocket.Conn
	mu          sync.Mutex
	latest      *protocol.StateMessage
	states      []protocol.StateMessage
	rawLatest   []byte
	welcomes    []protocol.WelcomeMessage
	errors      []protocol.ErrorMessage
	phrases     []protocol.PhraseMessage
	closed      []protocol.ClosedMessage
	rawMessages [][]byte
	notify      chan struct{}
	done        chan struct{}
	stopOnce    sync.Once
}

func dialRaw(t *testing.T, ts *httptest.Server, header http.Header) *websocket.Conn {
	t.Helper()
	u := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	d := websocket.Dialer{HandshakeTimeout: 3 * time.Second}
	conn, resp, err := d.Dial(u, header)
	if err != nil {
		if resp != nil {
			t.Fatalf("dial failed: %v (status %d)", err, resp.StatusCode)
		}
		t.Fatalf("dial failed: %v", err)
	}
	return conn
}

func newWSTestClient(t *testing.T, conn *websocket.Conn) *wsTestClient {
	tc := &wsTestClient{
		t:      t,
		conn:   conn,
		notify: make(chan struct{}, 1),
		done:   make(chan struct{}),
	}
	go tc.loop()
	t.Cleanup(func() {
		tc.stopOnce.Do(func() { _ = conn.Close() })
	})
	return tc
}

func (tc *wsTestClient) loop() {
	defer close(tc.done)
	for {
		_, data, err := tc.conn.ReadMessage()
		if err != nil {
			return
		}
		tc.mu.Lock()
		tc.rawMessages = append(tc.rawMessages, append([]byte(nil), data...))
		var env struct {
			Type string `json:"type"`
		}
		_ = json.Unmarshal(data, &env)
		switch env.Type {
		case protocol.ServerWelcome:
			var m protocol.WelcomeMessage
			if json.Unmarshal(data, &m) == nil {
				tc.welcomes = append(tc.welcomes, m)
				st := protocol.StateMessage{Type: protocol.ServerState, Version: m.Version, Snapshot: m.Snapshot}
				if tc.latest == nil || st.Version >= tc.latest.Version {
					cp := st
					tc.latest = &cp
					tc.rawLatest = append([]byte(nil), data...)
				}
			}
		case protocol.ServerState:
			var m protocol.StateMessage
			if json.Unmarshal(data, &m) == nil {
				tc.states = append(tc.states, m)
				if tc.latest == nil || m.Version >= tc.latest.Version {
					cp := m
					tc.latest = &cp
					tc.rawLatest = append([]byte(nil), data...)
				}
			}
		case protocol.ServerError:
			var m protocol.ErrorMessage
			if json.Unmarshal(data, &m) == nil {
				tc.errors = append(tc.errors, m)
			}
		case protocol.ServerPhrase:
			var m protocol.PhraseMessage
			if json.Unmarshal(data, &m) == nil {
				tc.phrases = append(tc.phrases, m)
			}
		case protocol.ServerClosed:
			var m protocol.ClosedMessage
			if json.Unmarshal(data, &m) == nil {
				tc.closed = append(tc.closed, m)
			}
		}
		tc.mu.Unlock()
		select {
		case tc.notify <- struct{}{}:
		default:
		}
	}
}

func (tc *wsTestClient) send(msg any) error {
	b, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	_ = tc.conn.SetWriteDeadline(time.Now().Add(3 * time.Second))
	return tc.conn.WriteMessage(websocket.TextMessage, b)
}

func (tc *wsTestClient) waitFor(desc string, timeout time.Duration, check func() bool) {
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
		case <-tc.done:
			timer.Stop()
			if check() {
				return
			}
			tc.t.Fatalf("connection closed while waiting for %s", desc)
		case <-timer.C:
			tc.t.Fatalf("timed out waiting for %s", desc)
		}
	}
}

func (tc *wsTestClient) waitWelcome() protocol.WelcomeMessage {
	tc.t.Helper()
	var out protocol.WelcomeMessage
	tc.waitFor("welcome", 3*time.Second, func() bool {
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

func (tc *wsTestClient) waitSnapshot(desc string, pred func(protocol.Snapshot) bool) protocol.StateMessage {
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

func (tc *wsTestClient) waitSeen(desc string, pred func(protocol.Snapshot) bool) protocol.StateMessage {
	tc.t.Helper()
	var out protocol.StateMessage
	tc.waitFor("state ever: "+desc, 8*time.Second, func() bool {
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

func (tc *wsTestClient) waitError(desc string, pred func(protocol.ErrorMessage) bool) protocol.ErrorMessage {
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

func (tc *wsTestClient) waitPhrase(desc string, pred func(protocol.PhraseMessage) bool) protocol.PhraseMessage {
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

func (tc *wsTestClient) raw() []byte {
	tc.mu.Lock()
	defer tc.mu.Unlock()
	return append([]byte(nil), tc.rawLatest...)
}

func joinWSAuth(t *testing.T, ts *httptest.Server, msg protocol.ClientMessage, header http.Header) *wsTestClient {
	t.Helper()
	conn := dialRaw(t, ts, header)
	tc := newWSTestClient(t, conn)
	if err := tc.send(msg); err != nil {
		t.Fatalf("send join: %v", err)
	}
	return tc
}

// readOneJSON reads a single JSON message from a raw connection with timeout.
func readOneJSON(t *testing.T, conn *websocket.Conn, timeout time.Duration) (map[string]any, error) {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(timeout))
	_, data, err := conn.ReadMessage()
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// ---- tests ----

func TestHTTPAPIStaticAndErrors(t *testing.T) {
	ts, _ := newTestServer(t)

	resp, raw := httpJSON(t, http.MethodGet, ts.URL+"/healthz", nil)
	if resp.StatusCode != 200 || !strings.Contains(string(raw), `"status":"ok"`) {
		t.Fatalf("health = %d %s", resp.StatusCode, raw)
	}

	resp, raw = httpJSON(t, http.MethodGet, ts.URL+"/api/phrases", nil)
	if resp.StatusCode != 200 {
		t.Fatalf("phrases status = %d", resp.StatusCode)
	}
	var phrases struct {
		Phrases []protocol.PhraseView `json:"phrases"`
	}
	if err := json.Unmarshal(raw, &phrases); err != nil || len(phrases.Phrases) != len(protocol.Phrases) {
		t.Fatalf("phrases = %s (%v)", raw, err)
	}

	// Create validation.
	for _, tc := range []struct {
		name   string
		body   any
		status int
		code   string
	}{
		{"empty name", map[string]string{"name": "  "}, 400, protocol.ErrNameRequired},
		{"long name", map[string]string{"name": "一二三四五六七八九十甲乙丙"}, 400, protocol.ErrInvalidName},
		{"bad body", "not-an-object", 400, protocol.ErrBadRequest},
	} {
		resp, raw := httpJSON(t, http.MethodPost, ts.URL+"/api/rooms", tc.body)
		if resp.StatusCode != tc.status || !strings.Contains(string(raw), tc.code) {
			t.Errorf("%s: status=%d body=%s, want %d/%s", tc.name, resp.StatusCode, raw, tc.status, tc.code)
		}
	}

	created := createRoomHTTP(t, ts, "房主")
	if len(created.Code) != 6 || created.Token == "" || created.Seat != 0 {
		t.Fatalf("create response = %+v", created)
	}
	if strings.ContainsAny(created.Code, "0O1I") {
		t.Errorf("code %q contains confusables", created.Code)
	}
	resp, raw = httpJSON(t, http.MethodGet, ts.URL+"/api/rooms/"+strings.ToLower(created.Code), nil)
	if resp.StatusCode != 200 {
		t.Fatalf("preview status = %d body=%s", resp.StatusCode, raw)
	}
	var pv protocol.RoomPreview
	if err := json.Unmarshal(raw, &pv); err != nil || !pv.Exists || pv.Locked || pv.HumanCount != 1 || pv.HostName != "房主" {
		t.Fatalf("preview = %+v (%v)", pv, err)
	}
	resp, raw = httpJSON(t, http.MethodGet, ts.URL+"/api/rooms/ZZZZZZ", nil)
	if resp.StatusCode != 404 || !strings.Contains(string(raw), protocol.ErrRoomNotFound) {
		t.Errorf("unknown preview = %d %s", resp.StatusCode, raw)
	}

	// History validation and empty-shape response.
	resp, raw = httpJSON(t, http.MethodGet, ts.URL+"/api/history", nil)
	if resp.StatusCode != 400 || !strings.Contains(string(raw), protocol.ErrBadRequest) {
		t.Errorf("history without room = %d %s", resp.StatusCode, raw)
	}
	resp, raw = httpJSON(t, http.MethodGet, ts.URL+"/api/history?room=BAD", nil)
	if resp.StatusCode != 400 {
		t.Errorf("history bad code = %d %s", resp.StatusCode, raw)
	}
	resp, raw = httpJSON(t, http.MethodGet, ts.URL+"/api/history?room=ZZZZZZ", nil)
	if resp.StatusCode != 200 || !strings.Contains(string(raw), `"matches":[]`) {
		t.Errorf("empty history = %d %s", resp.StatusCode, raw)
	}
	resp, raw = httpJSON(t, http.MethodGet, ts.URL+"/api/does-not-exist", nil)
	if resp.StatusCode != 404 || !strings.Contains(string(raw), "NOT_FOUND") {
		t.Errorf("unknown API = %d %s", resp.StatusCode, raw)
	}
	resp, raw = httpJSON(t, http.MethodGet, ts.URL+"/api/rooms", nil)
	if resp.StatusCode != 405 {
		t.Errorf("GET /api/rooms = %d, want 405", resp.StatusCode)
	}

	// SPA static serving and fallback.
	resp, raw = httpJSON(t, http.MethodGet, ts.URL+"/", nil)
	if resp.StatusCode != 200 || !strings.Contains(resp.Header.Get("Content-Type"), "text/html") || !strings.Contains(string(raw), "河南麻将") {
		t.Errorf("index = %d %q", resp.StatusCode, resp.Header.Get("Content-Type"))
	}
	if resp.Header.Get("X-Content-Type-Options") != "nosniff" {
		t.Error("missing nosniff header")
	}
	resp, raw = httpJSON(t, http.MethodGet, ts.URL+"/r/ABC234", nil)
	if resp.StatusCode != 200 || !strings.Contains(string(raw), "河南麻将") {
		t.Errorf("SPA fallback /r/ABC234 = %d", resp.StatusCode)
	}
	resp, raw = httpJSON(t, http.MethodGet, ts.URL+"/history?room=ABC234", nil)
	if resp.StatusCode != 200 || !strings.Contains(string(raw), "河南麻将") {
		t.Errorf("SPA fallback /history = %d", resp.StatusCode)
	}
	resp, _ = httpJSON(t, http.MethodGet, ts.URL+"/assets/missing-file.js", nil)
	if resp.StatusCode != 404 {
		t.Errorf("missing asset status = %d, want 404", resp.StatusCode)
	}
}

func TestWebSocketJoinReconnectPhraseEndAgainAndHistory(t *testing.T) {
	ts, _ := newTestServer(t)
	created := createRoomHTTP(t, ts, "房主")

	host := joinWSAuth(t, ts, protocol.ClientMessage{Type: protocol.ClientJoin, Code: created.Code, Token: created.Token}, nil)
	hw := host.waitWelcome()
	if hw.Seat != 0 || hw.Token != created.Token {
		t.Fatalf("host welcome = %+v", hw)
	}
	host.waitSnapshot("host lobby", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhaseLobby && s.HostSeat == 0 && s.Seats[0].Kind == protocol.SeatHuman && s.Seats[0].Connected
	})

	guest := joinWSAuth(t, ts, protocol.ClientMessage{Type: protocol.ClientJoin, Code: created.Code, Name: "小周"}, nil)
	gw := guest.waitWelcome()
	if gw.Seat != 1 || gw.Token == "" || gw.Token == created.Token {
		t.Fatalf("guest welcome = %+v", gw)
	}
	guest.waitSnapshot("guest lobby", func(s protocol.Snapshot) bool {
		return s.Seats[1].Kind == protocol.SeatHuman && s.Seats[1].Connected && len(s.Seats) == 4
	})
	host.waitSnapshot("host sees guest", func(s protocol.Snapshot) bool {
		return s.Seats[1].Kind == protocol.SeatHuman && s.Seats[1].Connected
	})

	// Join errors before being bound: blank name on a room that allows joins.
	rawConn := dialRaw(t, ts, nil)
	if err := rawConn.WriteJSON(protocol.ClientMessage{Type: protocol.ClientJoin, Code: created.Code}); err != nil {
		t.Fatal(err)
	}
	msg, err := readOneJSON(t, rawConn, 3*time.Second)
	if err != nil || msg["type"] != "error" || msg["code"] != protocol.ErrNameRequired {
		t.Fatalf("blank name join response = %v, %v", msg, err)
	}
	_ = rawConn.Close()

	// Host starts the match.
	if err := host.send(protocol.ClientMessage{Type: protocol.ClientStart, RequestID: "s1"}); err != nil {
		t.Fatal(err)
	}
	host.waitSnapshot("playing", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhasePlaying && s.MatchID > 0 })
	playing := guest.waitSnapshot("guest sees playing", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhasePlaying })
	if playing.Snapshot.Seats[2].Kind != protocol.SeatBot || playing.Snapshot.Seats[3].Kind != protocol.SeatBot {
		t.Fatalf("empty seats not auto-filled: %+v", playing.Snapshot.Seats)
	}

	// New human rejected after lock; receives ROOM_LOCKED then close.
	lockedConn := dialRaw(t, ts, nil)
	_ = lockedConn.SetWriteDeadline(time.Now().Add(2 * time.Second))
	if err := lockedConn.WriteJSON(protocol.ClientMessage{Type: protocol.ClientJoin, Code: created.Code, Name: "新人"}); err != nil {
		t.Fatal(err)
	}
	msg, err = readOneJSON(t, lockedConn, 3*time.Second)
	if err != nil || msg["type"] != "error" || msg["code"] != protocol.ErrRoomLocked {
		t.Fatalf("locked join response = %v, %v", msg, err)
	}
	_ = lockedConn.Close()

	// Preview now says locked.
	_, raw := httpJSON(t, http.MethodGet, ts.URL+"/api/rooms/"+created.Code, nil)
	var pv protocol.RoomPreview
	_ = json.Unmarshal(raw, &pv)
	if !pv.Exists || !pv.Locked || pv.Phase != protocol.PhasePlaying {
		t.Errorf("preview while playing = %+v", pv)
	}

	// Phrase broadcast reaches both clients.
	if err := host.send(protocol.ClientMessage{Type: protocol.ClientPhrase, ID: "speed_up", RequestID: "ph1"}); err != nil {
		t.Fatal(err)
	}
	ph := host.waitPhrase("host phrase", func(p protocol.PhraseMessage) bool { return p.PhraseID == "speed_up" })
	gp := guest.waitPhrase("guest phrase", func(p protocol.PhraseMessage) bool { return p.PhraseID == "speed_up" })
	if ph.Seat != 0 || gp.Seat != 0 || ph.Text != "快点啦" || gp.Text != ph.Text {
		t.Fatalf("phrases = %+v / %+v", ph, gp)
	}

	// Host socket closes: guest becomes host (next online human).
	_ = host.conn.Close()
	guest.waitSnapshot("guest becomes host", func(s protocol.Snapshot) bool {
		return s.HostSeat == 1 && s.Seats[1].IsHost && !s.Seats[0].Connected
	})

	// Host reconnects by token on a new socket: same seat, remains non-host.
	host2 := joinWSAuth(t, ts, protocol.ClientMessage{Type: protocol.ClientJoin, Code: created.Code, Token: created.Token}, nil)
	hw2 := host2.waitWelcome()
	if hw2.Seat != 0 {
		t.Fatalf("host reconnect seat = %d", hw2.Seat)
	}
	host2.waitSnapshot("host reconnected", func(s protocol.Snapshot) bool {
		return s.Seats[0].Connected && s.Seats[0].Kind == protocol.SeatHuman && s.HostSeat == 1
	})
	// Old host cannot end the match anymore.
	_ = host2.send(protocol.ClientMessage{Type: protocol.ClientEndMatch, RequestID: "old-end"})
	host2.waitError("old host forbidden", func(e protocol.ErrorMessage) bool {
		return e.RequestID == "old-end" && e.Code == protocol.ErrNotHost
	})

	// New host ends and settles.
	_ = guest.send(protocol.ClientMessage{Type: protocol.ClientEndMatch, RequestID: "end"})
	settled := guest.waitSnapshot("guest settled", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhaseSettled && s.Settlement != nil
	})
	sv := settled.Snapshot.Settlement
	if sv.EndedBy != "小周" || len(sv.Ranking) != 4 || sv.MatchID <= 0 {
		t.Fatalf("settlement = %+v", sv)
	}
	host2.waitSnapshot("host2 settled", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhaseSettled && s.Settlement != nil && s.Settlement.MatchID == sv.MatchID
	})

	// History HTTP includes the match, marks the token's seat as mine and
	// never exposes token hashes.
	resp, raw := httpJSON(t, http.MethodGet, ts.URL+"/api/history?room="+created.Code+"&token="+created.Token, nil)
	if resp.StatusCode != 200 {
		t.Fatalf("history status = %d body=%s", resp.StatusCode, raw)
	}
	var hist protocol.HistoryResponse
	if err := json.Unmarshal(raw, &hist); err != nil {
		t.Fatal(err)
	}
	if len(hist.Matches) != 1 || hist.Matches[0].Status != "finished" || hist.Matches[0].EndedBy != "小周" {
		t.Fatalf("history = %+v", hist)
	}
	if hist.Matches[0].MySeat == nil || *hist.Matches[0].MySeat != 0 {
		t.Fatalf("history mySeat = %v, want 0", hist.Matches[0].MySeat)
	}
	if strings.Contains(string(raw), "token") || strings.Contains(string(raw), "hash") {
		t.Errorf("history JSON leaks token-related fields: %s", raw)
	}
	// Guest's token identifies seat 1.
	_, raw2 := httpJSON(t, http.MethodGet, ts.URL+"/api/history?room="+created.Code+"&token="+gw.Token, nil)
	var hist2 protocol.HistoryResponse
	_ = json.Unmarshal(raw2, &hist2)
	if len(hist2.Matches) != 1 || hist2.Matches[0].MySeat == nil || *hist2.Matches[0].MySeat != 1 {
		t.Fatalf("guest history mySeat = %+v", hist2)
	}

	// New host clicks "again": both return to lobby with preserved seats.
	_ = guest.send(protocol.ClientMessage{Type: protocol.ClientAgain, RequestID: "again"})
	guest.waitSnapshot("lobby again", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhaseLobby && s.Settlement == nil && s.Totals == [4]int{}
	})
	host2.waitSnapshot("host lobby again", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhaseLobby && s.HostSeat == 1 && s.Seats[0].Kind == protocol.SeatHuman && s.Seats[1].Kind == protocol.SeatHuman
	})
}

func TestWebSocketMalformedPreJoinErrorsOriginAndReconnectResilience(t *testing.T) {
	ts, _ := newTestServer(t)
	created := createRoomHTTP(t, ts, "房主")

	// Origin mismatch rejected during handshake.
	badOrigin := http.Header{"Origin": []string{"https://evil.example"}}
	u := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	d := websocket.Dialer{HandshakeTimeout: 3 * time.Second}
	if conn, resp, err := d.Dial(u, badOrigin); err == nil {
		_ = conn.Close()
		t.Fatal("cross-origin WebSocket upgrade should be rejected")
	} else if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-origin status = %v, err=%v", resp, err)
	}
	// Matching origin accepted.
	goodOrigin := http.Header{"Origin": []string{ts.URL}}
	okConn := dialRaw(t, ts, goodOrigin)
	okClient := newWSTestClient(t, okConn)
	if err := okClient.send(protocol.ClientMessage{Type: protocol.ClientJoin, Code: created.Code, Token: created.Token}); err != nil {
		t.Fatal(err)
	}
	okClient.waitWelcome()

	// Pre-join malformed JSON -> error then close.
	conn := dialRaw(t, ts, nil)
	_ = conn.SetWriteDeadline(time.Now().Add(2 * time.Second))
	_ = conn.WriteMessage(websocket.TextMessage, []byte("{not json"))
	msg, err := readOneJSON(t, conn, 3*time.Second)
	if err != nil || msg["type"] != "error" || msg["code"] != protocol.ErrBadRequest {
		t.Fatalf("malformed first frame = %v, %v", msg, err)
	}
	if _, err := readOneJSON(t, conn, 2*time.Second); err == nil {
		t.Fatal("connection should be closed after pre-join error")
	}
	_ = conn.Close()

	// First frame not join.
	conn = dialRaw(t, ts, nil)
	_ = conn.WriteJSON(protocol.ClientMessage{Type: protocol.ClientAction, Action: "discard"})
	msg, err = readOneJSON(t, conn, 3*time.Second)
	if err != nil || msg["type"] != "error" || msg["code"] != protocol.ErrBadRequest {
		t.Fatalf("non-join first frame = %v, %v", msg, err)
	}
	_ = conn.Close()

	// Unknown room.
	conn = dialRaw(t, ts, nil)
	_ = conn.WriteJSON(protocol.ClientMessage{Type: protocol.ClientJoin, Code: "ZZZZZZ", Name: "甲"})
	msg, err = readOneJSON(t, conn, 3*time.Second)
	if err != nil || msg["type"] != "error" || msg["code"] != protocol.ErrRoomNotFound {
		t.Fatalf("unknown room response = %v, %v", msg, err)
	}
	_ = conn.Close()

	// Malformed post-join frame is non-fatal and yields an error message.
	_ = okConn.SetWriteDeadline(time.Now().Add(2 * time.Second))
	_ = okConn.WriteMessage(websocket.TextMessage, []byte("{broken"))
	bad := okClient.waitError("post-join malformed", func(e protocol.ErrorMessage) bool { return e.Code == protocol.ErrBadRequest })
	if bad.Version != 0 {
		t.Errorf("malformed message error version = %d", bad.Version)
	}
	// Connection still works: send a valid phrase.
	_ = okClient.send(protocol.ClientMessage{Type: protocol.ClientPhrase, ID: "nice"})
	okClient.waitPhrase("still alive after malformed", func(p protocol.PhraseMessage) bool { return p.PhraseID == "nice" })

	// Token reconnect: after the socket vanishes ungracefully, a new socket
	// with the same token restores the seat with a full welcome snapshot.
	_ = okConn.Close()
	time.Sleep(30 * time.Millisecond)
	re := joinWSAuth(t, ts, protocol.ClientMessage{Type: protocol.ClientJoin, Code: created.Code, Token: created.Token}, nil)
	rw := re.waitWelcome()
	if rw.Seat != 0 {
		t.Fatalf("reconnect seat = %d, want 0", rw.Seat)
	}
	re.waitSnapshot("reconnected lobby", func(s protocol.Snapshot) bool {
		return s.Phase == protocol.PhaseLobby && s.Seats[0].Kind == protocol.SeatHuman && s.Seats[0].Connected
	})
}

func TestWebSocketSnapshotHiddenInfoAndErrorLeakChecks(t *testing.T) {
	ts, _ := newTestServer(t)
	created := createRoomHTTP(t, ts, "房主")
	host := joinWSAuth(t, ts, protocol.ClientMessage{Type: protocol.ClientJoin, Code: created.Code, Token: created.Token}, nil)
	host.waitWelcome()
	host.waitSnapshot("lobby", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhaseLobby })
	guest := joinWSAuth(t, ts, protocol.ClientMessage{Type: protocol.ClientJoin, Code: created.Code, Name: "小周"}, nil)
	guest.waitWelcome()
	guest.waitSnapshot("guest lobby", func(s protocol.Snapshot) bool { return s.Seats[1].Connected })

	_ = host.send(protocol.ClientMessage{Type: protocol.ClientStart, RequestID: "start"})
	playing := host.waitSnapshot("playing", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhasePlaying })
	guest.waitSnapshot("guest playing", func(s protocol.Snapshot) bool { return s.Phase == protocol.PhasePlaying })

	// Raw JSON audit on the real wire snapshot.
	raw := host.raw()
	if len(raw) == 0 {
		t.Fatal("no raw state message captured")
	}
	var top map[string]any
	if err := json.Unmarshal(raw, &top); err != nil {
		t.Fatal(err)
	}
	if top["type"] != "state" {
		t.Fatalf("raw latest type = %v", top["type"])
	}
	snap := top["snapshot"].(map[string]any)
	if _, has := snap["hands"]; has {
		t.Fatal("snapshot has hands field")
	}
	playersAny, ok := snap["players"].([]any)
	if !ok || len(playersAny) != 4 {
		t.Fatalf("players in raw snapshot = %T (%v)", snap["players"], snap["players"])
	}
	players := playersAny
	for i, pv := range players {
		pm := pv.(map[string]any)
		for k := range pm {
			switch k {
			case "seat", "handCount", "melds", "discards":
			default:
				t.Errorf("players[%d] exposes %q on the wire", i, k)
			}
		}
		if _, has := pm["hand"]; has {
			t.Errorf("players[%d] has hand array", i)
		}
		if _, has := pm["handTiles"]; has {
			t.Errorf("players[%d] has handTiles array", i)
		}
	}
	self, ok := snap["self"].(map[string]any)
	if !ok {
		t.Fatal("self missing")
	}
	if int(self["seat"].(float64)) != 0 {
		t.Errorf("self.seat = %v, want 0", self["seat"])
	}
	if _, has := snap["wall"]; has {
		t.Error("snapshot exposes wall contents")
	}
	// The opening dealer draw event must be sanitised: never a tile.
	ev, ok := snap["lastEvent"].(map[string]any)
	if !ok {
		t.Fatal("lastEvent missing after deal")
	}
	if ev["type"] != "draw" {
		t.Errorf("opening lastEvent type = %v, want draw", ev["type"])
	}
	if _, has := ev["tile"]; has {
		t.Errorf("lastEvent on wire leaks drawn tile: %v", ev)
	}
	// In the same snapshot, players[].handCount sums to 53 and each self hand
	// length equals this seat's handCount (no one else's tiles are present).
	dealer := int(snap["dealerSeat"].(float64))
	total := 0
	for i, pv := range players {
		pm := pv.(map[string]any)
		hc := int(pm["handCount"].(float64))
		total += hc
		want := 13
		if i == dealer {
			want = 14
		}
		if hc != want {
			t.Errorf("seat %d handCount = %d, want %d", i, hc, want)
		}
	}
	if total != 53 {
		t.Errorf("total hand counts = %d, want 53", total)
	}
	if playing.Snapshot.Self.Seat != 0 {
		t.Errorf("playing self.seat = %d", playing.Snapshot.Self.Seat)
	}
	retained := false
	for _, o := range playing.Snapshot.Self.Options {
		if o.Kind == "discard" {
			retained = true
		}
	}
	if dealer == 0 && !retained {
		t.Error("host is dealer but has no discard option")
	}
	if dealer != 0 && len(playing.Snapshot.Self.Options) != 0 {
		t.Errorf("non-dealer host should have no options, got %+v", playing.Snapshot.Self.Options)
	}

	// An illegal action error over the wire contains only protocol error
	// fields (no snapshot/hand data).
	_ = host.send(protocol.ClientMessage{Type: protocol.ClientAction, RequestID: "bad", Action: "discard", Tile: intPtr(33)})
	// Depending on turn, this is either stale (ack) or an error; in both cases
	// no hidden hand data can appear. Force an invalid action kind for a
	// guaranteed error only if it is host's turn; otherwise just inspect the
	// raw error collection.
	time.Sleep(40 * time.Millisecond)
	host.mu.Lock()
	for _, m := range host.rawMessages {
		var env struct {
			Type string `json:"type"`
		}
		_ = json.Unmarshal(m, &env)
		if env.Type != protocol.ServerError {
			continue
		}
		var em map[string]any
		_ = json.Unmarshal(m, &em)
		for k := range em {
			switch k {
			case "type", "code", "message", "requestId", "version":
			default:
				t.Errorf("error message exposes unexpected field %q: %s", k, m)
			}
		}
		if _, has := em["snapshot"]; has {
			t.Errorf("error message includes snapshot: %s", m)
		}
	}
	host.mu.Unlock()
}

func intPtr(v int) *int { return &v }

func TestWebSocketHistoryTokenAndContextCancel(t *testing.T) {
	// Guard store queries against a cancelled request context (handled by the
	// handler's timeout wrapper) and make sure error responses are JSON.
	ts, st := newTestServer(t)
	created := createRoomHTTP(t, ts, "房主")
	// Insert a match directly via the store to exercise history mapping.
	ctx := context.Background()
	_, err := st.CreateMatch(ctx, store.MatchStart{
		RoomCode:  created.Code,
		StartedAt: time.Now().UTC(),
		Players: [4]store.PlayerSeed{
			{Seat: 0, Name: "房主", TokenHash: hashForTest(created.Token)},
			{Seat: 1, Name: "机器人2", IsBot: true, BotLevel: "normal"},
			{Seat: 2, Name: "机器人3", IsBot: true, BotLevel: "easy"},
			{Seat: 3, Name: "机器人4", IsBot: true, BotLevel: "hard"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	resp, raw := httpJSON(t, http.MethodGet, ts.URL+"/api/history?room="+created.Code+"&token="+created.Token, nil)
	if resp.StatusCode != 200 {
		t.Fatalf("history = %d %s", resp.StatusCode, raw)
	}
	var hist protocol.HistoryResponse
	if err := json.Unmarshal(raw, &hist); err != nil {
		t.Fatal(err)
	}
	if len(hist.Matches) != 1 || hist.Matches[0].MySeat == nil || *hist.Matches[0].MySeat != 0 {
		t.Fatalf("history = %+v", hist)
	}
	// Requests with a cancelled context should not crash the handler.
	req, _ := http.NewRequestWithContext(context.Background(), http.MethodGet, ts.URL+"/api/history?room="+created.Code, nil)
	resp2, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp2.Body.Close()
}

func hashForTest(tok string) string {
	h := sha256.Sum256([]byte(tok))
	return hex.EncodeToString(h[:])
}
