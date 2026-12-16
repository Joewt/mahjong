// Package protocol defines the JSON view models and WebSocket messages shared
// between the server and the browser client. Snapshot projection lives in the
// room package; this package only describes shapes.
package protocol

import "time"

// Room phases as seen by clients.
const (
	PhaseLobby    = "lobby"
	PhasePlaying  = "playing"
	PhaseRoundEnd = "round_end"
	PhaseSettled  = "settled"
)

// Seat kinds.
const (
	SeatEmpty = "empty"
	SeatHuman = "human"
	SeatBot   = "bot"
)

// Client -> server message types.
const (
	ClientJoin        = "join"
	ClientAction      = "action"
	ClientStart       = "start"
	ClientEndMatch    = "end_match"
	ClientAgain       = "again"
	ClientAddBot      = "add_bot"
	ClientRemoveBot   = "remove_bot"
	ClientSetBotLevel = "set_bot_level"
	ClientPhrase      = "phrase"
	ClientLeave       = "leave"
)

// Server -> client message types.
const (
	ServerWelcome = "welcome"
	ServerState   = "state"
	ServerError   = "error"
	ServerPhrase  = "phrase"
	ServerNotice  = "notice"
	ServerClosed  = "closed"
)

// Error codes shared with the frontend.
const (
	ErrRoomNotFound   = "ROOM_NOT_FOUND"
	ErrRoomLocked     = "ROOM_LOCKED"
	ErrRoomFull       = "ROOM_FULL"
	ErrInvalidName    = "INVALID_NAME"
	ErrNameRequired   = "NAME_REQUIRED"
	ErrNotHost        = "NOT_HOST"
	ErrBadRequest     = "BAD_REQUEST"
	ErrInvalidAction  = "INVALID_ACTION"
	ErrStaleAction    = "STALE_ACTION"
	ErrNotYourTurn    = "NOT_YOUR_TURN"
	ErrTileNotInHand  = "TILE_NOT_IN_HAND"
	ErrCannotWin      = "CANNOT_WIN"
	ErrCannotPeng     = "CANNOT_PENG"
	ErrCannotGang     = "CANNOT_GANG"
	ErrWallEmpty      = "WALL_EMPTY"
	ErrPhraseCooldown = "PHRASE_COOLDOWN"
	ErrInternal       = "INTERNAL_ERROR"
)

// ClientMessage is the union of all browser-to-server messages.
type ClientMessage struct {
	Type      string `json:"type"`
	RequestID string `json:"requestId,omitempty"`
	// join
	Code  string `json:"code,omitempty"`
	Name  string `json:"name,omitempty"`
	Token string `json:"token,omitempty"`
	// action
	Action string `json:"action,omitempty"`
	Tile   *int   `json:"tile,omitempty"`
	// host operations
	Seat  *int   `json:"seat,omitempty"`
	Level string `json:"level,omitempty"`
	// phrase
	ID string `json:"id,omitempty"`
}

// StateMessage broadcasts a complete seat-projected snapshot. Every state
// mutation increments Version; RequestID is echoed only on a direct ack for a
// duplicate/stale request so clients can correlate it.
type StateMessage struct {
	Type      string   `json:"type"`
	Version   int64    `json:"version"`
	Snapshot  Snapshot `json:"snapshot"`
	RequestID string   `json:"requestId,omitempty"`
}

// WelcomeMessage is sent once after a successful join/reconnect.
type WelcomeMessage struct {
	Type     string   `json:"type"`
	Version  int64    `json:"version"`
	Token    string   `json:"token"`
	Seat     int      `json:"seat"`
	Snapshot Snapshot `json:"snapshot"`
}

// ErrorMessage reports a rejected request. It never contains hidden tiles.
type ErrorMessage struct {
	Type      string `json:"type"`
	Code      string `json:"code"`
	Message   string `json:"message"`
	RequestID string `json:"requestId,omitempty"`
	Version   int64  `json:"version"`
}

// PhraseMessage is a broadcast quick phrase (not persisted).
type PhraseMessage struct {
	Type     string `json:"type"`
	Version  int64  `json:"version"`
	Seat     int    `json:"seat"`
	PhraseID string `json:"phraseId"`
	Text     string `json:"text"`
	Emoji    string `json:"emoji"`
	At       int64  `json:"at"`
}

// ClosedMessage tells a connection that it will be closed (e.g. replaced by a
// newer connection using the same identity token, or the room was destroyed).
type ClosedMessage struct {
	Type    string `json:"type"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

// NoticeMessage delivers an admin broadcast notice to active room clients.
type NoticeMessage struct {
	Type string `json:"type"`
	Text string `json:"text"`
	At   int64  `json:"at"`
}

// NowMillis returns the current Unix time in milliseconds.
func NowMillis() int64 { return time.Now().UnixMilli() }
