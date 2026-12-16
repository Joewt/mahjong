package room

import (
	"crypto/sha256"
	"encoding/hex"
	mrand "math/rand"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"mahjong/internal/bot"
	"mahjong/internal/game"
	"mahjong/internal/protocol"
)

const maxNameRunes = 12

func hashToken(tok string) string {
	h := sha256.Sum256([]byte(tok))
	return hex.EncodeToString(h[:])
}

// normalizeName trims surrounding whitespace, rejects control characters and
// enforces 1..12 Unicode characters.
func normalizeName(name string) (string, *ProtoError) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", protoErr(protocol.ErrNameRequired, "请输入昵称")
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return "", protoErr(protocol.ErrInvalidName, "昵称不能包含控制字符")
		}
	}
	if utf8.RuneCountInString(name) > maxNameRunes {
		return "", protoErr(protocol.ErrInvalidName, "昵称长度需为 1-12 个字符")
	}
	return name, nil
}

// uniqueName returns base, or base with a numeric suffix (2, 3, ...) so that
// it is distinct from all occupied seats except ignoreSeat. The 12-character
// limit is preserved by truncating the base when a suffix is needed.
func uniqueName(base string, seats *[4]seatState, ignoreSeat int) string {
	used := make(map[string]bool, 4)
	for i := range seats {
		if i == ignoreSeat {
			continue
		}
		if seats[i].kind != occupantEmpty && seats[i].name != "" {
			used[seats[i].name] = true
		}
	}
	if !used[base] {
		return base
	}
	baseRunes := []rune(base)
	for n := 2; ; n++ {
		suffix := strconv.Itoa(n)
		maxBase := maxNameRunes - utf8.RuneCountInString(suffix)
		if maxBase < 1 {
			maxBase = 1
		}
		rs := baseRunes
		if len(rs) > maxBase {
			rs = rs[:maxBase]
		}
		cand := string(rs) + suffix
		if !used[cand] {
			return cand
		}
	}
}

func botSeatName(seat int) string {
	return "机器人" + strconv.Itoa(seat+1)
}

func (s *state) seatByToken(tokenHash string) int {
	if tokenHash == "" {
		return -1
	}
	for i := range s.seats {
		st := &s.seats[i]
		if st.kind == occupantHuman && st.tokenHash == tokenHash {
			return i
		}
	}
	return -1
}

func (s *state) newBotAgent(level bot.Level) *bot.Agent {
	return bot.NewAgent(level, mrand.New(mrand.NewSource(s.r.rng.Int63())))
}

func (s *state) connectedHumanCount() int {
	n := 0
	for i := range s.seats {
		if s.seats[i].kind == occupantHuman && s.seats[i].connected {
			n++
		}
	}
	return n
}

// ensureHostOnline transfers the host role to the next connected human
// (clockwise after the host seat) whenever the current host is offline and
// somebody else is online. If nobody is online the host keeps the role so it
// can be reclaimed on reconnect.
func (s *state) ensureHostOnline() {
	if s.hostSeat < 0 {
		for i := 0; i < 4; i++ {
			if s.seats[i].kind == occupantHuman && s.seats[i].connected {
				s.hostSeat = i
				return
			}
		}
		return
	}
	host := &s.seats[s.hostSeat]
	if host.kind == occupantHuman && host.connected {
		return
	}
	for k := 1; k <= 4; k++ {
		idx := (s.hostSeat + k) % 4
		st := &s.seats[idx]
		if st.kind == occupantHuman && st.connected {
			s.hostSeat = idx
			return
		}
	}
}

// createHost reserves seat 0 for the room creator (HTTP create). The creator
// connects their WebSocket afterwards using the returned identity token.
func (r *Room) createHost(name, token string) (tokenOut string, seat int, err error) {
	var perr *ProtoError
	ok := r.do(func() {
		s := r.s
		clean, nerr := normalizeName(name)
		if nerr != nil {
			perr = nerr
			return
		}
		if s.seats[0].kind != occupantEmpty {
			perr = protoErr(protocol.ErrInternal, "房间座位异常")
			return
		}
		tok := token
		if !validToken(tok) {
			gen, gerr := generateToken()
			if gerr != nil {
				perr = protoErr(protocol.ErrInternal, "无法生成身份令牌")
				return
			}
			tok = gen
		}
		s.seats[0] = seatState{
			kind:      occupantHuman,
			name:      uniqueName(clean, &s.seats, 0),
			tokenHash: hashToken(tok),
			connected: false,
		}
		s.hostSeat = 0
		s.totals[0] = 0
		s.bump()
		tokenOut = tok
		seat = 0
	})
	if !ok {
		return "", 0, protoErr(protocol.ErrRoomNotFound, "房间不存在或已关闭")
	}
	if perr != nil {
		return "", 0, perr
	}
	return tokenOut, seat, nil
}

// Join binds a WebSocket connection to the room: an existing human seat is
// reconnected by token, or a new human takes an empty seat (preferred) or
// replaces a robot while the room is still in the lobby. The actor sends the
// welcome and the first broadcast itself so message ordering is guaranteed.
func (r *Room) Join(conn Connection, msg protocol.ClientMessage) *ProtoError {
	var perr *ProtoError
	if !r.do(func() {
		s := r.s
		perr = s.join(conn, msg)
	}) {
		return protoErr(protocol.ErrRoomNotFound, "房间不存在或已关闭")
	}
	return perr
}

func (s *state) join(conn Connection, msg protocol.ClientMessage) *ProtoError {
	if conn == nil {
		return protoErr(protocol.ErrInternal, "连接无效")
	}
	tokenIn := strings.TrimSpace(msg.Token)
	tokenHash := ""
	if validToken(tokenIn) {
		tokenHash = hashToken(tokenIn)
	}

	seatIdx := s.seatByToken(tokenHash)
	tokenOut := tokenIn
	if seatIdx < 0 {
		// A brand-new human seat. Lock the door before asking for a nickname:
		// an invite link opened after the start only shows "already started".
		if s.phase != protocol.PhaseLobby {
			if s.phase == protocol.PhaseSettled {
				return protoErr(protocol.ErrRoomLocked, "本局已结算，等待房主再来一局")
			}
			return protoErr(protocol.ErrRoomLocked, "房间已开局，仅原座位可重连")
		}
		clean, nerr := normalizeName(msg.Name)
		if nerr != nil {
			return nerr
		}
		target := -1
		for i := 0; i < 4; i++ {
			if s.seats[i].kind == occupantEmpty {
				target = i
				break
			}
		}
		if target < 0 {
			for i := 0; i < 4; i++ {
				if s.seats[i].kind == occupantBot {
					target = i
					break
				}
			}
		}
		if target < 0 {
			return protoErr(protocol.ErrRoomFull, "房间已满（4 位真人）")
		}
		if !validToken(tokenOut) {
			gen, gerr := generateToken()
			if gerr != nil {
				return protoErr(protocol.ErrInternal, "无法生成身份令牌")
			}
			tokenOut = gen
			tokenHash = hashToken(tokenOut)
		}
		s.seats[target] = seatState{
			kind:      occupantHuman,
			name:      uniqueName(clean, &s.seats, target),
			tokenHash: tokenHash,
			connected: false,
		}
		s.bots[target] = nil
		s.autoAgents[target] = nil
		s.totals[target] = 0
		s.reqOrder[target] = nil
		s.reqSeen[target] = nil
		s.lastPhrase[target] = time.Time{}
		seatIdx = target
	}

	st := &s.seats[seatIdx]
	if st.conn != nil && st.conn.ID() != conn.ID() {
		old := st.conn
		old.Send(protocol.ClosedMessage{Type: protocol.ServerClosed, Code: "REPLACED", Message: "该身份已在其他窗口连接"})
		old.Close()
	}
	st.conn = conn
	st.connected = true
	st.disconnectedAt = time.Time{}
	st.takeover = false
	st.disconnectGen++
	s.ensureHostOnline()
	s.onHumanConnected()

	s.bump()
	welcome := protocol.WelcomeMessage{
		Type:     protocol.ServerWelcome,
		Version:  s.version,
		Token:    tokenOut,
		Seat:     seatIdx,
		Snapshot: s.snapshot(seatIdx),
	}
	if !conn.Send(welcome) {
		go conn.Close()
	}
	s.broadcastState()
	return nil
}

// Disconnect is called by the WebSocket read loop when a connection closes.
// Only the connection currently bound to a seat can disconnect it; a socket
// that was replaced or already removed is ignored.
func (r *Room) Disconnect(connID uint64) {
	r.do(func() { r.s.disconnect(connID) })
}

func (s *state) disconnect(connID uint64) {
	seatIdx := -1
	for i := range s.seats {
		st := &s.seats[i]
		if st.kind == occupantHuman && st.conn != nil && st.conn.ID() == connID {
			seatIdx = i
			break
		}
	}
	if seatIdx < 0 {
		return
	}
	st := &s.seats[seatIdx]
	st.conn = nil
	st.connected = false
	st.disconnectedAt = s.now()
	st.disconnectGen++
	gen := st.disconnectGen
	st.takeover = false

	s.ensureHostOnline()
	s.bump()
	s.afterConnectionLost()
	s.broadcastState()
	s.scheduleTakeover(seatIdx, gen)
}

func (s *state) scheduleTakeover(seat int, gen uint64) {
	r := s.r
	delay := s.cfg().TakeoverAfter
	time.AfterFunc(delay, func() {
		r.do(func() {
			s := r.s
			st := &s.seats[seat]
			if st.kind != occupantHuman || st.connected || st.disconnectGen != gen || st.takeover {
				return
			}
			st.takeover = true
			// If a decision is already pending for this seat, let the takeover
			// bot act on it as well (relevant when takeover delay is shorter
			// than the decision timeout, e.g. in tests).
			if s.phase == protocol.PhasePlaying && s.game != nil && s.game.Phase != game.PhaseEnded {
				now := s.now()
				pending := s.game.PendingSeats()
				botCap := s.cfg().BotTurnTimeout
				maxDeadline := now.Add(botCap).UnixMilli()
				if s.allPendingBotControlled(pending) && (s.deadlineAt == 0 || s.deadlineAt > maxDeadline) {
					s.deadlineAt = maxDeadline
					capMs := botCap.Milliseconds()
					if s.decisionTimeout == 0 || s.decisionTimeout > capMs {
						s.decisionTimeout = capMs
					}
					seq := s.decisionSeq
					time.AfterFunc(botCap, func() {
						r.do(func() { s.onDecisionTimeout(seq) })
					})
				}
				for _, p := range pending {
					if p != seat {
						continue
					}
					seq := s.decisionSeq
					delay := s.randomBotDelay()
					if delay > botCap {
						delay = botCap
					}
					time.AfterFunc(delay, func() {
						r.do(func() { s.onBotThink(seat, seq) })
					})
				}
			}
			s.bump()
			s.broadcastState()
		})
	})
}

// ---- inactivity cleanup ----

// scheduleCleanup starts the 30-minute no-connected-human destruction clock
// for a fresh room or after all humans have left. It invalidates any earlier
// cleanup callback via cleanupGen.
func (s *state) scheduleCleanup() {
	s.cleanupGen++
	if s.connectedHumanCount() > 0 {
		s.noHumansSince = time.Time{}
		return
	}
	if s.noHumansSince.IsZero() {
		s.noHumansSince = s.now()
	}
	gen := s.cleanupGen
	elapsed := s.now().Sub(s.noHumansSince)
	delay := s.cfg().CleanupAfter - elapsed
	if delay < 0 {
		delay = 0
	}
	r := s.r
	time.AfterFunc(delay, func() {
		r.do(func() {
			if s.cleanupGen != gen || s.connectedHumanCount() > 0 || s.noHumansSince.IsZero() {
				return
			}
			go r.manager.removeRoom(r, "房间长时间无人连接，已关闭")
		})
	})
}

// onHumanConnected cancels the cleanup clock and marks the room active.
func (s *state) onHumanConnected() {
	s.cleanupGen++
	s.noHumansSince = time.Time{}
}

// afterConnectionLost is called after a human disconnects (and host transfer
// has been handled). When the last connected human leaves, start the cleanup
// countdown.
func (s *state) afterConnectionLost() {
	if s.connectedHumanCount() > 0 {
		s.cleanupGen++
		s.noHumansSince = time.Time{}
		return
	}
	s.noHumansSince = s.now()
	s.scheduleCleanup()
}

// ---- quick phrases ----

func (s *state) handlePhrase(seat int, msg protocol.ClientMessage) {
	phrase, ok := protocol.PhraseByID(msg.ID)
	if !ok {
		s.sendError(seat, msg.RequestID, protocol.ErrBadRequest, "未知的快捷短语")
		return
	}
	now := s.now()
	if last := s.lastPhrase[seat]; !last.IsZero() && now.Sub(last) < s.cfg().PhraseCooldown {
		s.sendError(seat, msg.RequestID, protocol.ErrPhraseCooldown, "快捷短语发送太快，请稍后再试")
		return
	}
	s.lastPhrase[seat] = now
	s.bump()
	out := protocol.PhraseMessage{
		Type:     protocol.ServerPhrase,
		Version:  s.version,
		Seat:     seat,
		PhraseID: phrase.ID,
		Text:     phrase.Text,
		Emoji:    phrase.Emoji,
		At:       now.UnixMilli(),
	}
	s.broadcastRaw(out)
}

// ---- message delivery helpers ----

func (s *state) sendError(seat int, requestID, code, message string) {
	conn := s.seats[seat].conn
	if conn == nil {
		return
	}
	msg := protocol.ErrorMessage{
		Type:      protocol.ServerError,
		Code:      code,
		Message:   message,
		RequestID: requestID,
		Version:   s.version,
	}
	if !conn.Send(msg) {
		go conn.Close()
	}
}

// sendStateAck sends only the current projected snapshot to one seat without
// changing the version. Used for duplicate or stale actions.
func (s *state) sendStateAck(seat int, requestID string) {
	conn := s.seats[seat].conn
	if conn == nil {
		return
	}
	msg := protocol.StateMessage{
		Type:      protocol.ServerState,
		Version:   s.version,
		Snapshot:  s.snapshot(seat),
		RequestID: requestID,
	}
	if !conn.Send(msg) {
		go conn.Close()
	}
}

func (s *state) broadcastState() {
	for seat := 0; seat < 4; seat++ {
		st := &s.seats[seat]
		if st.kind != occupantHuman || st.conn == nil {
			continue
		}
		msg := protocol.StateMessage{
			Type:     protocol.ServerState,
			Version:  s.version,
			Snapshot: s.snapshot(seat),
		}
		if !st.conn.Send(msg) {
			go st.conn.Close()
		}
	}
	s.notifyObserver()
}

func (s *state) broadcastRaw(v any) {
	for seat := 0; seat < 4; seat++ {
		st := &s.seats[seat]
		if st.kind != occupantHuman || st.conn == nil {
			continue
		}
		if !st.conn.Send(v) {
			go st.conn.Close()
		}
	}
}
