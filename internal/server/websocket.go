package server

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"

	"mahjong/internal/protocol"
	"mahjong/internal/room"
)

const (
	wsWriteWait    = 10 * time.Second
	wsPongWait     = 75 * time.Second
	wsPingPeriod   = 25 * time.Second
	wsMaxMessage   = 4096
	wsSendBuffer   = 256
	wsJoinDeadline = 10 * time.Second
)

var wsClientSeq atomic.Uint64

// wsClient adapts one gorilla WebSocket connection to room.Connection. Sends
// are non-blocking; a single writer goroutine owns all data writes. Close
// signals the writer to flush queued control messages (such as "replaced" or
// "room closed"), send a close frame and close the socket.
type wsClient struct {
	id        uint64
	conn      *websocket.Conn
	send      chan []byte
	closing   chan struct{}
	done      chan struct{}
	closeOnce sync.Once
}

var _ room.Connection = (*wsClient)(nil)

func newWSClient(conn *websocket.Conn) *wsClient {
	c := &wsClient{
		id:      wsClientSeq.Add(1),
		conn:    conn,
		send:    make(chan []byte, wsSendBuffer),
		closing: make(chan struct{}),
		done:    make(chan struct{}),
	}
	go c.writeLoop()
	return c
}

func (c *wsClient) ID() uint64 { return c.id }

// Send marshals v and enqueues it without blocking. It returns false if the
// client is closing or its buffer is full; the room then closes the client.
func (c *wsClient) Send(v any) bool {
	b, err := json.Marshal(v)
	if err != nil {
		return false
	}
	select {
	case <-c.closing:
		return false
	case <-c.done:
		return false
	default:
	}
	select {
	case c.send <- b:
		return true
	case <-c.closing:
		return false
	case <-c.done:
		return false
	default:
		return false
	}
}

// Close begins a graceful, bounded shutdown: no new messages are accepted,
// already queued messages are flushed, then a close frame is sent and the
// socket is closed. It is safe to call multiple times and from any goroutine.
func (c *wsClient) Close() {
	c.closeOnce.Do(func() { close(c.closing) })
}

func (c *wsClient) writeLoop() {
	defer close(c.done)
	for {
		select {
		case msg := <-c.send:
			if !c.writeText(msg, time.Now().Add(wsWriteWait)) {
				_ = c.conn.Close()
				return
			}
		case <-c.closing:
			c.drainAndClose()
			return
		}
	}
}

func (c *wsClient) writeText(msg []byte, deadline time.Time) bool {
	_ = c.conn.SetWriteDeadline(deadline)
	return c.conn.WriteMessage(websocket.TextMessage, msg) == nil
}

// drainAndClose flushes messages queued before Close (bounded by a short
// deadline) so notices such as REPLACED or ROOM_CLOSED reach the browser.
func (c *wsClient) drainAndClose() {
	deadline := time.Now().Add(300 * time.Millisecond)
	for {
		select {
		case msg := <-c.send:
			if !c.writeText(msg, deadline) {
				_ = c.conn.Close()
				return
			}
		default:
			_ = c.conn.WriteControl(websocket.CloseMessage,
				websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""),
				time.Now().Add(100*time.Millisecond))
			_ = c.conn.Close()
			return
		}
	}
}

func (c *wsClient) pingLoop() {
	ticker := time.NewTicker(wsPingPeriod)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			select {
			case <-c.closing:
				return
			case <-c.done:
				return
			default:
			}
			if err := c.conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(wsWriteWait)); err != nil {
				c.Close()
				return
			}
		case <-c.closing:
			return
		case <-c.done:
			return
		}
	}
}

// serve reads post-join messages until the socket fails or the client leaves.
func (c *wsClient) serve(r *room.Room) {
	defer func() {
		r.Disconnect(c.id)
		c.Close()
	}()
	c.conn.SetReadLimit(wsMaxMessage)
	_ = c.conn.SetReadDeadline(time.Now().Add(wsPongWait))
	c.conn.SetPongHandler(func(string) error {
		return c.conn.SetReadDeadline(time.Now().Add(wsPongWait))
	})
	// Gorilla delivers pong handlers only while a read is in progress, which
	// is always the case here. The ping loop sends pings from another goroutine.
	for {
		_, data, err := c.conn.ReadMessage()
		if err != nil {
			return
		}
		_ = c.conn.SetReadDeadline(time.Now().Add(wsPongWait))
		var msg protocol.ClientMessage
		if err := json.Unmarshal(data, &msg); err != nil {
			c.Send(protocol.ErrorMessage{
				Type:    protocol.ServerError,
				Code:    protocol.ErrBadRequest,
				Message: "消息格式不正确",
				Version: 0,
			})
			continue
		}
		r.HandleMessage(c.id, msg)
		if msg.Type == protocol.ClientLeave {
			return
		}
	}
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	if !s.originAllowed(r) {
		http.Error(w, "origin not allowed", http.StatusForbidden)
		return
	}
	upgrader := websocket.Upgrader{
		ReadBufferSize:  4096,
		WriteBufferSize: 4096,
		// Origin was validated above against the forwarded Host / allowlist.
		CheckOrigin: func(*http.Request) bool { return true },
	}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	client := newWSClient(conn)

	// The first frame must be a join request. Until it succeeds the socket is
	// not bound to any seat and the room never sees it.
	conn.SetReadLimit(wsMaxMessage)
	_ = conn.SetReadDeadline(time.Now().Add(wsJoinDeadline))
	_, data, err := conn.ReadMessage()
	if err != nil {
		client.Send(protocol.ErrorMessage{Type: protocol.ServerError, Code: protocol.ErrBadRequest, Message: "连接超时或未发送加入请求", Version: 0})
		client.Close()
		return
	}
	var msg protocol.ClientMessage
	if err := json.Unmarshal(data, &msg); err != nil || msg.Type != protocol.ClientJoin {
		client.Send(protocol.ErrorMessage{Type: protocol.ServerError, Code: protocol.ErrBadRequest, Message: "第一条消息必须是 join", Version: 0})
		client.Close()
		return
	}
	code := strings.ToUpper(strings.TrimSpace(msg.Code))
	if code == "" {
		client.Send(protocol.ErrorMessage{Type: protocol.ServerError, Code: protocol.ErrBadRequest, Message: "缺少房间码", Version: 0})
		client.Close()
		return
	}
	rm, ok := s.manager.Lookup(code)
	if !ok {
		client.Send(protocol.ErrorMessage{Type: protocol.ServerError, Code: protocol.ErrRoomNotFound, Message: "房间不存在或已关闭", Version: 0})
		client.Close()
		return
	}
	if perr := rm.Join(client, msg); perr != nil {
		client.Send(protocol.ErrorMessage{Type: protocol.ServerError, Code: perr.Code, Message: perr.Message, Version: 0})
		client.Close()
		return
	}
	// From here the room owns the connection lifecycle: it may already have
	// queued welcome/state messages and may later call Close (replace/room
	// closure). The read loop cleans up the seat when the socket ends.
	go client.pingLoop()
	client.serve(rm)
}
