package protocol

// History response and match shapes. Token hashes are never included.

// HistoryResponse is returned by GET /api/history.
type HistoryResponse struct {
	Room    string         `json:"room"`
	Matches []MatchHistory `json:"matches"`
}

// MatchHistory is one persisted match with its players and completed rounds.
type MatchHistory struct {
	ID          int64             `json:"id"`
	RoomCode    string            `json:"roomCode"`
	StartedAt   string            `json:"startedAt"`
	EndedAt     string            `json:"endedAt,omitempty"`
	EndedBy     string            `json:"endedBy,omitempty"`
	Status      string            `json:"status"` // in_progress | finished
	MySeat      *int              `json:"mySeat"`
	Players     []HistoryPlayer   `json:"players"`
	Rounds      []RoundResultView `json:"rounds"`
	FinalScores [4]int            `json:"finalScores"`
	// Carryover = FinalScores - the sum of persisted round deltas (kong points
	// kept from a round that was unfinished when the host ended the match).
	Carryover [4]int `json:"carryover"`
}

// HistoryPlayer is one player line in history. IsMe is set when the request
// included a token that belongs to this seat.
type HistoryPlayer struct {
	Seat       int    `json:"seat"`
	Name       string `json:"name"`
	IsBot      bool   `json:"isBot"`
	BotLevel   string `json:"botLevel,omitempty"`
	FinalScore int    `json:"finalScore"`
	IsMe       bool   `json:"isMe"`
}

// RoomPreview is returned by GET /api/rooms/{code}.
type RoomPreview struct {
	Exists     bool   `json:"exists"`
	Phase      string `json:"phase"`
	Locked     bool   `json:"locked"`
	HumanCount int    `json:"humanCount"`
	HostName   string `json:"hostName,omitempty"`
}

// CreateRoomRequest is the body of POST /api/rooms.
type CreateRoomRequest struct {
	Name           string `json:"name"`
	Token          string `json:"token,omitempty"`
	TurnstileToken string `json:"turnstileToken,omitempty"`
}

// CreateRoomResponse is the body returned by POST /api/rooms.
type CreateRoomResponse struct {
	Code  string `json:"code"`
	Token string `json:"token"`
	Seat  int    `json:"seat"`
}
