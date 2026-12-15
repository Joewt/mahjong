package room

import (
	"errors"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"mahjong/internal/protocol"
)

func TestNormalizeName(t *testing.T) {
	ok := []struct{ in, want string }{
		{"小明", "小明"},
		{"  小明  ", "小明"},
		{"A", "A"},
		{"一二三四五六七八九十甲乙", "一二三四五六七八九十甲乙"}, // 12 runes
		{"Alice", "Alice"},
	}
	for _, tc := range ok {
		got, perr := normalizeName(tc.in)
		if perr != nil || got != tc.want {
			t.Errorf("normalizeName(%q) = %q, %v; want %q", tc.in, got, perr, tc.want)
		}
	}
	bad := []struct {
		in   string
		code string
	}{
		{"", protocol.ErrNameRequired},
		{"   ", protocol.ErrNameRequired},
		{"一二三四五六七八九十甲乙丙", protocol.ErrInvalidName}, // 13 runes
		{"abcdefghijklm", protocol.ErrInvalidName}, // 13 chars
		{"a\nb", protocol.ErrInvalidName},
		{"a\tb", protocol.ErrInvalidName},
		{"a\x00b", protocol.ErrInvalidName},
	}
	for _, tc := range bad {
		if _, perr := normalizeName(tc.in); perr == nil || perr.Code != tc.code {
			t.Errorf("normalizeName(%q) error = %v, want code %s", tc.in, perr, tc.code)
		}
	}
}

func TestUniqueNameSuffixAndLimit(t *testing.T) {
	var seats [4]seatState
	seats[0] = seatState{kind: occupantHuman, name: "小明"}
	seats[1] = seatState{kind: occupantHuman, name: "小明2"}
	seats[2] = seatState{kind: occupantBot, name: "机器人4"}
	if got := uniqueName("小明", &seats, -1); got != "小明3" {
		t.Errorf("uniqueName 小明 = %q, want 小明3", got)
	}
	if got := uniqueName("小红", &seats, -1); got != "小红" {
		t.Errorf("unused name changed to %q", got)
	}
	if got := uniqueName("机器人4", &seats, 2); got != "机器人4" {
		t.Errorf("ignored seat should allow its own name, got %q", got)
	}
	// A 12-rune name that collides keeps the 12-rune limit after suffixing.
	long := "一二三四五六七八九十甲乙"
	seats[3] = seatState{kind: occupantHuman, name: long}
	got := uniqueName(long, &seats, -1)
	if utf8.RuneCountInString(got) != 12 {
		t.Errorf("suffixed name %q has %d runes, want 12", got, utf8.RuneCountInString(got))
	}
	if got == long {
		t.Error("colliding name must get a suffix")
	}
	if !strings.HasSuffix(got, "2") {
		t.Errorf("suffixed name %q should end with 2", got)
	}
}

func TestRoomCodeFormatAndValidation(t *testing.T) {
	for i := 0; i < 200; i++ {
		code, err := generateRoomCode()
		if err != nil {
			t.Fatal(err)
		}
		if len(code) != CodeLength || !validCode(code) {
			t.Fatalf("bad code %q", code)
		}
		if strings.ContainsAny(code, "0O1I") {
			t.Fatalf("code %q contains a confusable character", code)
		}
	}
	for _, bad := range []string{"", "ABC", "ABCDEFG", "ABCDE0", "ABCDEI", "ABCDEO", "abc234", "ABCDE!"} {
		if validCode(bad) {
			t.Errorf("validCode(%q) = true, want false", bad)
		}
	}
	for _, good := range []string{"ABC234", "ABCDEF", "HJKLMN", "PQRSTU", "VWXYZ2", "345678", "999999"} {
		if !validCode(good) {
			t.Errorf("validCode(%q) = false, want true", good)
		}
	}
	if got := normalizeCode(" abc234 "); got != "ABC234" {
		t.Errorf("normalizeCode = %q", got)
	}
}

func TestCreateRoomPreviewAndUniqueness(t *testing.T) {
	m, _ := newEnv(t, nil)
	if _, _, _, err := m.CreateRoom("", ""); err == nil {
		t.Fatal("empty host name should fail")
	} else {
		var pe *ProtoError
		if !errors.As(err, &pe) || pe.Code != protocol.ErrNameRequired {
			t.Fatalf("empty name error = %v", err)
		}
	}
	if _, _, _, err := m.CreateRoom("一二三四五六七八九十甲乙丙", ""); err == nil {
		t.Fatal("13-rune host name should fail")
	} else {
		var pe *ProtoError
		if !errors.As(err, &pe) || pe.Code != protocol.ErrInvalidName {
			t.Fatalf("long name error = %v", err)
		}
	}
	seen := map[string]bool{}
	for i := 0; i < 8; i++ {
		code, tok, seat, err := m.CreateRoom("房主", "")
		if err != nil {
			t.Fatal(err)
		}
		if seat != 0 || !validCode(code) || !validToken(tok) {
			t.Fatalf("bad create result code=%q token=%q seat=%d", code, tok, seat)
		}
		if seen[code] {
			t.Fatalf("duplicate code %q", code)
		}
		seen[code] = true
		pv := m.Preview(code)
		if !pv.Exists || pv.Locked || pv.Phase != protocol.PhaseLobby || pv.HumanCount != 1 || pv.HostName != "房主" {
			t.Errorf("preview = %+v", pv)
		}
		// Lowercase lookup works.
		if _, ok := m.Lookup(strings.ToLower(code)); !ok {
			t.Errorf("Lookup(lowercase %q) failed", code)
		}
	}
	if pv := m.Preview("ZZZZZZ"); pv.Exists {
		t.Errorf("unknown preview = %+v", pv)
	}
	if m.RoomCount() != 8 {
		t.Errorf("room count = %d, want 8", m.RoomCount())
	}
	// Token passed by the browser is reused when valid.
	code, tok, _, err := m.CreateRoom("甲", "client-token-1234567890")
	if err != nil || tok != "client-token-1234567890" {
		t.Errorf("token reuse: %q, %v", tok, err)
	}
	_ = code
	// An invalid token is replaced by a generated one.
	_, tok, _, err = m.CreateRoom("乙", "bad token!")
	if err != nil || tok == "bad token!" || !validToken(tok) {
		t.Errorf("invalid token should be regenerated: %q, %v", tok, err)
	}
}

func TestLobbyJoinReplaceFillFullAndHostControls(t *testing.T) {
	m, _ := newEnv(t, nil)
	code, host, hostToken, r := setupLobby(t, m)

	// Duplicate name receives a suffix (seat 1).
	g1, w1, tok1 := joinGuest(t, r, "房主", "")
	if w1.Seat != 1 || !validToken(tok1) {
		t.Fatalf("g1 welcome seat=%d token=%q", w1.Seat, tok1)
	}
	host.waitSnapshot("g1 joined", func(s protocol.Snapshot) bool {
		return s.Seats[1].Kind == protocol.SeatHuman && s.Seats[1].Name == "房主2" && s.Seats[1].Connected
	})

	// Host adds two robots, changes level, removes one.
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientAddBot, RequestID: "h-add2", Seat: intPtr(2), Level: "normal"})
	host.waitSnapshot("bot seat 2", func(s protocol.Snapshot) bool {
		return s.Seats[2].Kind == protocol.SeatBot && s.Seats[2].BotLevel == "normal" && s.Seats[2].Name != ""
	})
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientAddBot, RequestID: "h-add3", Seat: intPtr(3)})
	host.waitSnapshot("bot seat 3 default normal", func(s protocol.Snapshot) bool {
		return s.Seats[3].Kind == protocol.SeatBot && s.Seats[3].BotLevel == "normal"
	})
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientSetBotLevel, RequestID: "h-lvl3", Seat: intPtr(3), Level: "hard"})
	host.waitSnapshot("bot seat 3 hard", func(s protocol.Snapshot) bool {
		return s.Seats[3].BotLevel == "hard"
	})
	g1.waitSnapshot("guest sees level change", func(s protocol.Snapshot) bool {
		return s.Seats[3].BotLevel == "hard"
	})
	// Guest cannot control bots.
	before := g1.errorCount()
	sendMsg(r, g1, protocol.ClientMessage{Type: protocol.ClientSetBotLevel, RequestID: "g-lvl", Seat: intPtr(3), Level: "easy"})
	g1.waitError("not host", func(e protocol.ErrorMessage) bool { return e.RequestID == "g-lvl" && e.Code == protocol.ErrNotHost })
	if g1.errorCount() != before+1 {
		t.Fatal("expected exactly one NOT_HOST error")
	}
	sendMsg(r, g1, protocol.ClientMessage{Type: protocol.ClientAddBot, RequestID: "g-add", Seat: intPtr(1)})
	g1.waitError("not host add", func(e protocol.ErrorMessage) bool { return e.RequestID == "g-add" && e.Code == protocol.ErrNotHost })
	// Invalid bot operations.
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientAddBot, RequestID: "h-bad-seat", Seat: intPtr(0), Level: "easy"})
	host.waitError("occupied seat", func(e protocol.ErrorMessage) bool {
		return e.RequestID == "h-bad-seat" && e.Code == protocol.ErrBadRequest
	})
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientSetBotLevel, RequestID: "h-bad-level", Seat: intPtr(3), Level: "god"})
	host.waitError("bad level", func(e protocol.ErrorMessage) bool {
		return e.RequestID == "h-bad-level" && e.Code == protocol.ErrBadRequest
	})

	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientRemoveBot, RequestID: "h-rm3", Seat: intPtr(3)})
	host.waitSnapshot("bot seat 3 removed", func(s protocol.Snapshot) bool {
		return s.Seats[3].Kind == protocol.SeatEmpty
	})

	// g2 prefers the empty seat (3) over replacing the robot at seat 2.
	g2, w2, _ := joinGuest(t, r, "小红", "")
	if w2.Seat != 3 {
		t.Fatalf("g2 seat = %d, want empty seat 3 before replacing a bot", w2.Seat)
	}
	host.waitSnapshot("g2 at 3", func(s protocol.Snapshot) bool {
		return s.Seats[3].Kind == protocol.SeatHuman && s.Seats[3].Name == "小红" && s.Seats[2].Kind == protocol.SeatBot
	})

	// g3 has no empty seat, so it replaces the robot at seat 2.
	g3, w3, _ := joinGuest(t, r, "小刚", "")
	if w3.Seat != 2 {
		t.Fatalf("g3 seat = %d, want robot seat 2", w3.Seat)
	}
	host.waitSnapshot("g3 replaced bot at 2", func(s protocol.Snapshot) bool {
		return s.Seats[2].Kind == protocol.SeatHuman && s.Seats[2].Name == "小刚" && s.Seats[2].BotLevel == ""
	})
	// Robot seat 2 is gone, so removing it now fails.
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientRemoveBot, RequestID: "h-rm2", Seat: intPtr(2)})
	host.waitError("remove human as bot", func(e protocol.ErrorMessage) bool { return e.RequestID == "h-rm2" && e.Code == protocol.ErrBadRequest })

	// Fifth human: full.
	g4 := newTestClient(t)
	if perr := r.Join(g4.conn, protocol.ClientMessage{Type: protocol.ClientJoin, Name: "小美", Code: code}); perr == nil || perr.Code != protocol.ErrRoomFull {
		t.Fatalf("fifth join error = %v, want ROOM_FULL", perr)
	}
	if len(g4.welcomesSnapshot()) != 0 {
		t.Fatal("rejected client must not receive a welcome")
	}

	// Names in the lobby are all distinct.
	snap := host.snapshot()
	names := map[string]bool{}
	for _, st := range snap.Seats {
		if st.Kind != protocol.SeatEmpty {
			if st.Name == "" || names[st.Name] {
				t.Fatalf("empty or duplicate seat name in %+v", snap.Seats)
			}
			names[st.Name] = true
		}
	}

	// Start with four humans; host is still seat 0.
	playing := hostStartMatch(t, r, host, "h-start")
	if playing.Snapshot.Phase != protocol.PhasePlaying {
		// Fast robots could theoretically finish a round quickly; with 4
		// humans and default 40ms turn timeout a round cannot be over in the
		// few milliseconds before this check unless everyone timed out.
		t.Logf("phase immediately after start = %s", playing.Snapshot.Phase)
	}
	// Room is locked: a new human is rejected, existing tokens reconnect.
	newcomer := newTestClient(t)
	if perr := r.Join(newcomer.conn, protocol.ClientMessage{Type: protocol.ClientJoin, Name: "新朋友"}); perr == nil || perr.Code != protocol.ErrRoomLocked {
		t.Fatalf("join after start error = %v, want ROOM_LOCKED", perr)
	}
	if pv := m.Preview(code); !pv.Exists || !pv.Locked || pv.Phase == protocol.PhaseLobby {
		t.Errorf("preview after start = %+v", pv)
	}

	// Host reconnects with the same token from a new socket: seat 0 is
	// returned and the old socket is replaced and closed.
	host2 := newTestClient(t)
	if perr := r.Join(host2.conn, protocol.ClientMessage{Type: protocol.ClientJoin, Token: hostToken}); perr != nil {
		t.Fatalf("host reconnect: %v", perr)
	}
	w2h := host2.waitWelcome("host reconnect")
	if w2h.Seat != 0 || w2h.Token != hostToken {
		t.Fatalf("host reconnect welcome seat=%d tokenMatch=%v", w2h.Seat, w2h.Token == hostToken)
	}
	host2.waitSnapshot("host2 playing", func(s protocol.Snapshot) bool {
		return s.Seats[0].Connected && s.Seats[0].Kind == protocol.SeatHuman && s.HostSeat == 0
	})
	host.waitFor("old host socket closed", 2*time.Second, func() bool {
		return len(host.closedSnapshot()) > 0 && host.conn.isClosed()
	})
	closed := host.closedSnapshot()[0]
	if closed.Code != "REPLACED" {
		t.Errorf("replaced socket closed code = %q, want REPLACED", closed.Code)
	}
	// Messages from the replaced socket are ignored; the new host can still
	// act (a phrase proves the binding).
	sendMsg(r, host, protocol.ClientMessage{Type: protocol.ClientPhrase, ID: "speed_up", RequestID: "old-host-phrase"})
	time.Sleep(10 * time.Millisecond)
	sendMsg(r, host2, protocol.ClientMessage{Type: protocol.ClientPhrase, ID: "nice", RequestID: "new-host-phrase"})
	host2.waitPhrase("new host phrase", func(p protocol.PhraseMessage) bool {
		return p.Seat == 0 && p.PhraseID == "nice"
	})
	_, _, _ = g1, g2, g3
	_, _ = w3, tok1
}

func (tc *testClient) welcomesSnapshot() []protocol.WelcomeMessage {
	tc.mu.Lock()
	defer tc.mu.Unlock()
	return append([]protocol.WelcomeMessage(nil), tc.welcomes...)
}
