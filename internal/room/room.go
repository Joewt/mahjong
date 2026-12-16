package room

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	mrand "math/rand"
	"strings"
	"sync"
	"time"

	"mahjong/internal/bot"
	"mahjong/internal/core"
	"mahjong/internal/game"
	"mahjong/internal/protocol"
	"mahjong/internal/store"
)

// ProtoError is a user-facing error with a stable protocol code.
type ProtoError struct {
	Code    string
	Message string
}

func (e *ProtoError) Error() string { return e.Message }

func protoErr(code, msg string) *ProtoError { return &ProtoError{Code: code, Message: msg} }

// Connection is the room's view of one browser WebSocket. Implementations
// must make Send non-blocking and Close safe to call from any goroutine.
type Connection interface {
	ID() uint64
	Send(v any) bool
	Close()
}

// Manager owns the room registry and shared configuration/store.
type Manager struct {
	cfg   Config
	store store.Store

	observerMu sync.RWMutex
	observer   RoomObserver

	mu     sync.Mutex
	rooms  map[string]*Room
	closed bool
}

// NewManager creates a room manager. st may be nil in low-level unit tests,
// in which case persistence is skipped; production always passes a store.
func NewManager(cfg Config, st store.Store) *Manager {
	return &Manager{
		cfg:   cfg.norm(),
		store: st,
		rooms: make(map[string]*Room),
	}
}

// DefaultConfig returns the manager's baseline room timing configuration.
func (m *Manager) DefaultConfig() Config {
	return m.cfg
}

// SetObserver installs a lifecycle observer notified when rooms change or close.
func (m *Manager) SetObserver(obs RoomObserver) {
	m.observerMu.Lock()
	m.observer = obs
	m.observerMu.Unlock()
}

func (m *Manager) getObserver() RoomObserver {
	m.observerMu.RLock()
	obs := m.observer
	m.observerMu.RUnlock()
	return obs
}

// CodeAlphabet excludes the easily confused characters 0, O, 1 and I.
const CodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

// CodeLength is the fixed room code length.
const CodeLength = 6

func generateRoomCode() (string, error) {
	out := make([]byte, CodeLength)
	// 256 is a multiple of 32, so mapping a random byte with %32 onto the
	// 32-character alphabet is unbiased.
	for i := 0; i < CodeLength; i++ {
		var one [1]byte
		for {
			if _, err := rand.Read(one[:]); err != nil {
				return "", err
			}
			// 256 is a multiple of 32, so byte%32 is unbiased.
			if int(one[0]%32) < len(CodeAlphabet) {
				out[i] = CodeAlphabet[int(one[0]%32)]
				break
			}
		}
	}
	return string(out), nil
}

func normalizeCode(code string) string {
	return strings.ToUpper(strings.TrimSpace(code))
}

func validCode(code string) bool {
	if len(code) != CodeLength {
		return false
	}
	for i := 0; i < len(code); i++ {
		if strings.IndexByte(CodeAlphabet, code[i]) < 0 {
			return false
		}
	}
	return true
}

// CreateRoom allocates a fresh room with default timings and host seat 0 reserved.
func (m *Manager) CreateRoom(name, token string) (code, tokenOut string, seat int, err error) {
	return m.CreateRoomWithConfig(name, token, nil)
}

// CreateRoomWithConfig allocates a fresh room with optional per-room timing overrides.
func (m *Manager) CreateRoomWithConfig(name, token string, cfgOverride *Config) (code, tokenOut string, seat int, err error) {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return "", "", 0, protoErr(protocol.ErrInternal, "服务器正在关闭")
	}
	roomCfg := m.cfg
	if cfgOverride != nil {
		roomCfg = cfgOverride.norm()
	}
	var created *Room
	var codeOut, tokOut string
	var hostSeat int
	var createErr error
	for attempt := 0; attempt < 100; attempt++ {
		c, gerr := generateRoomCode()
		if gerr != nil {
			m.mu.Unlock()
			return "", "", 0, protoErr(protocol.ErrInternal, "无法生成房间码")
		}
		if _, exists := m.rooms[c]; exists {
			continue
		}
		r := newRoomWithConfig(m, c, roomCfg)
		tok, hs, herr := r.createHost(name, token)
		if herr != nil {
			r.terminate("创建失败")
			if pe, ok := herr.(*ProtoError); ok {
				m.mu.Unlock()
				return "", "", 0, pe
			}
			m.mu.Unlock()
			return "", "", 0, herr
		}
		m.rooms[c] = r
		created = r
		codeOut, tokOut, hostSeat, createErr = c, tok, hs, nil
		break
	}
	m.mu.Unlock()
	if created == nil {
		return "", "", 0, protoErr(protocol.ErrInternal, "暂时无法分配房间码")
	}
	if sum, ok := created.AdminSummary(); ok {
		if obs := m.getObserver(); obs != nil {
			obs.OnRoomUpdated(sum)
		}
	}
	return codeOut, tokOut, hostSeat, createErr
}

// Lookup returns the room for a code (case-insensitive), if it still exists.
func (m *Manager) Lookup(code string) (*Room, bool) {
	code = normalizeCode(code)
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.rooms[code]
	return r, ok
}

// RoomCount returns the number of live rooms.
func (m *Manager) RoomCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.rooms)
}

// removeRoom detaches r from the registry and stops its actor. It is safe to
// call multiple times.
func (m *Manager) removeRoom(r *Room, reason string) {
	removed := false
	m.mu.Lock()
	if cur, ok := m.rooms[r.code]; ok && cur == r {
		delete(m.rooms, r.code)
		removed = true
	}
	m.mu.Unlock()
	r.terminate(reason)
	if removed {
		if obs := m.getObserver(); obs != nil {
			obs.OnRoomClosed(r.code, reason)
		}
	}
}

// Shutdown stops all room actors. Connections receive a closed message.
func (m *Manager) Shutdown() {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.closed = true
	rooms := make([]*Room, 0, len(m.rooms))
	for _, r := range m.rooms {
		rooms = append(rooms, r)
	}
	m.rooms = make(map[string]*Room)
	m.mu.Unlock()
	for _, r := range rooms {
		r.terminate("服务器关闭，房间已解散")
	}
}

// Room is one actor-serialised room.
type Room struct {
	manager *Manager
	code    string
	cfg     Config
	store   store.Store
	rng     *mrand.Rand

	s      *state // owned by the actor goroutine
	cmds   chan func()
	stopCh chan struct{}
	done   chan struct{}
	once   sync.Once
}

var _ = core.NumTiles // keep imports stable during refactors

func newRoom(m *Manager, code string) *Room {
	return newRoomWithConfig(m, code, m.cfg)
}

func newRoomWithConfig(m *Manager, code string, cfg Config) *Room {
	cfg = cfg.norm()
	var rng *mrand.Rand
	if cfg.Seed != 0 {
		rng = mrand.New(mrand.NewSource(cfg.Seed + int64(len(code))*7919 + int64(code[0])*31))
	} else {
		rng = core.NewCryptoRand()
	}
	r := &Room{
		manager: m,
		code:    code,
		cfg:     cfg,
		store:   m.store,
		rng:     rng,
		cmds:    make(chan func(), 256),
		stopCh:  make(chan struct{}),
		done:    make(chan struct{}),
	}
	r.s = newRoomState(r)
	go r.loop()
	// Start the inactivity cleanup clock for a freshly created room.
	r.do(func() {
		s := r.s
		s.scheduleCleanup()
	})
	return r
}

func (r *Room) loop() {
	defer close(r.done)
	for {
		select {
		case fn := <-r.cmds:
			fn()
		case <-r.stopCh:
			return
		}
	}
}

// do runs fn on the actor goroutine and waits for it to finish. It returns
// false if the room has been stopped.
func (r *Room) do(fn func()) bool {
	done := make(chan struct{})
	select {
	case r.cmds <- func() {
		defer close(done)
		fn()
	}:
	case <-r.stopCh:
		return false
	}
	select {
	case <-done:
		return true
	case <-r.stopCh:
		return false
	}
}

// terminate invalidates timers, closes connections and stops the actor. It
// must not be called from the actor goroutine.
func (r *Room) terminate(reason string) {
	r.once.Do(func() {
		var conns []Connection
		r.do(func() {
			s := r.s
			s.decisionSeq++
			s.roundSeq++
			s.cleanupGen++
			for i := 0; i < 4; i++ {
				s.seats[i].disconnectGen++
				if c := s.seats[i].conn; c != nil {
					conns = append(conns, c)
					s.seats[i].conn = nil
					s.seats[i].connected = false
				}
				s.bots[i] = nil
				s.autoAgents[i] = nil
			}
		})
		msg := protocol.ClosedMessage{Type: protocol.ServerClosed, Code: "ROOM_CLOSED", Message: reason}
		for _, c := range conns {
			c.Send(msg)
			c.Close()
		}
		close(r.stopCh)
		<-r.done
	})
}

// ProtoErrorf creates a protocol error (helper for other files).
func ProtoErrorf(code, format string, args ...any) *ProtoError {
	return &ProtoError{Code: code, Message: fmt.Sprintf(format, args...)}
}

// token generation and validation

func generateToken() (string, error) {
	var b [24]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b[:]), nil
}

func validToken(tok string) bool {
	if len(tok) < 16 || len(tok) > 128 {
		return false
	}
	for i := 0; i < len(tok); i++ {
		c := tok[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' {
			continue
		}
		return false
	}
	return true
}

// state is the complete in-memory room state; only the actor touches it.
type state struct {
	r *Room

	version  int64
	phase    string // protocol.PhaseLobby / Playing / RoundEnd / Settled
	seats    [4]seatState
	hostSeat int
	created  time.Time

	// Match/round state.
	match       *matchState
	game        *game.State
	dealer      int
	roundNo     int
	totals      [4]int
	roundResult *protocol.RoundResultView
	settlement  *protocol.SettlementView
	lastEvent   *game.Event
	bots        [4]*bot.Agent
	autoAgents  [4]*bot.Agent

	// Timing/decision state.
	roundSeq         uint64
	decisionSeq      uint64
	deadlineAt       int64
	decisionTimeout  int64 // milliseconds
	pendingDealDelay bool

	// Request idempotency per seat (bounded recent set).
	reqOrder [4][]string
	reqSeen  [4]map[string]bool

	// Quick phrase cooldown per seat.
	lastPhrase [4]time.Time

	// Disconnect takeover and cleanup generations.
	disconnectGen  [4]uint64
	noHumansSince  time.Time
	cleanupGen     uint64
	lastSummarySig string
}

type occupantKind int

const (
	occupantEmpty occupantKind = iota
	occupantHuman
	occupantBot
)

type seatState struct {
	kind           occupantKind
	name           string
	tokenHash      string
	botLevel       bot.Level
	connected      bool
	disconnectedAt time.Time
	takeover       bool
	conn           Connection
	disconnectGen  uint64
}

type matchState struct {
	id        int64
	startedAt time.Time
	rounds    []protocol.RoundResultView
}

func newRoomState(r *Room) *state {
	now := r.cfg.Now()
	return &state{
		r:        r,
		version:  0,
		phase:    protocol.PhaseLobby,
		hostSeat: -1,
		created:  now,
		dealer:   -1,
	}
}

func (s *state) cfg() Config { return s.r.cfg }

func (s *state) now() time.Time { return s.r.cfg.Now() }

func (s *state) timeString(t time.Time) string {
	return t.UTC().Format(time.RFC3339Nano)
}

func (s *state) bump() { s.version++ }

// helpers for safe errors
func errorCode(err error) (string, string, bool) {
	if err == nil {
		return "", "", false
	}
	var pe *ProtoError
	if errors.As(err, &pe) {
		return pe.Code, pe.Message, true
	}
	return protocol.ErrInternal, err.Error(), false
}

// bot delay in [min,max]
func (s *state) randomBotDelay() time.Duration {
	minD, maxD := s.cfg().BotDelayMin, s.cfg().BotDelayMax
	if maxD <= minD {
		return minD
	}
	span := int64(maxD - minD)
	return minD + time.Duration(s.r.rng.Int63n(span+1))
}
