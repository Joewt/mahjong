// Package server exposes the HTTP API, the WebSocket gateway and the embedded
// React frontend. It is a thin transport layer: all room rules live in the
// room actor, all persistence in the store.
package server

import (
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"mahjong/internal/admin"
	"mahjong/internal/protocol"
	"mahjong/internal/room"
	"mahjong/internal/store"
)

// distFS embeds the production frontend built by Vite into this directory.
// The committed placeholder index.html is replaced by `pnpm build`.
//
//go:embed all:dist
var distFS embed.FS

// Config configures optional server behaviour.
type Config struct {
	// AllowedOrigins lists extra browser origins accepted for WebSocket
	// upgrades (same-host origins are always accepted). Useful for a Vite dev
	// server on another port.
	AllowedOrigins []string
	// Static, when non-nil, overrides the embedded frontend filesystem (tests).
	Static fs.FS
	// AdminStore supplies runtime announcements, maintenance mode, and timing overrides.
	AdminStore *admin.Store
	// AdminHandler serves /admin/api/* endpoints when non-nil.
	AdminHandler http.Handler
	// Turnstile configures Cloudflare Turnstile verification on room creation.
	Turnstile TurnstileConfig
	// CreateRoomLimiter rate-limits POST /api/rooms per client IP when non-nil.
	CreateRoomLimiter *IPRateLimiter
}

// Server is the HTTP+WebSocket transport.
type Server struct {
	manager *room.Manager
	store   store.Store
	cfg     Config
	handler http.Handler
}

// New builds a Server around an existing room manager and store.
func New(manager *room.Manager, st store.Store, cfg Config) *Server {
	s := &Server{manager: manager, store: st, cfg: cfg}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.handleHealth)
	mux.HandleFunc("POST /api/rooms", s.handleCreateRoom)
	mux.HandleFunc("GET /api/rooms/{code}", s.handlePreviewRoom)
	mux.HandleFunc("GET /api/history", s.handleHistory)
	mux.HandleFunc("GET /api/phrases", s.handlePhrases)
	mux.HandleFunc("GET /api/public-config", s.handlePublicConfig)
	mux.HandleFunc("GET /ws", s.handleWS)
	// Method fallbacks so wrong verbs receive a JSON 405 rather than 404/SPA.
	notAllowed := func(w http.ResponseWriter, r *http.Request) {
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
	}
	mux.HandleFunc("/healthz", notAllowed)
	mux.HandleFunc("/api/rooms", notAllowed)
	mux.HandleFunc("/api/rooms/{code}", notAllowed)
	mux.HandleFunc("/api/history", notAllowed)
	mux.HandleFunc("/api/phrases", notAllowed)
	mux.HandleFunc("/api/public-config", notAllowed)
	mux.HandleFunc("/ws", notAllowed)
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeAPIError(w, http.StatusNotFound, "NOT_FOUND", "接口不存在")
	})
	if cfg.AdminHandler != nil {
		mux.Handle("/admin/api/", cfg.AdminHandler)
		mux.Handle("/admin/api", cfg.AdminHandler)
	}
	mux.Handle("/", s.staticHandler())
	s.handler = securityHeaders(mux)
	return s
}

// Handler returns the root HTTP handler.
func (s *Server) Handler() http.Handler { return s.handler }

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "same-origin")
		w.Header().Set("X-Frame-Options", "DENY")
		next.ServeHTTP(w, r)
	})
}

type apiError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func writeJSONWithCache(w http.ResponseWriter, status int, v any, cacheControl string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", cacheControl)
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	writeJSONWithCache(w, status, v, "no-store")
}

func writeAPIError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, apiError{Code: code, Message: message})
}

func decodeBody(w http.ResponseWriter, r *http.Request, dst any) error {
	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(dst); err != nil {
		return err
	}
	// Reject trailing garbage after the first JSON value.
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return errors.New("请求体包含多余内容")
	}
	return nil
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status": "ok",
		"rooms":  s.manager.RoomCount(),
		"time":   time.Now().UTC().Format(time.RFC3339),
	})
}

func requestClientIP(r *http.Request) string {
	if cf := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cf != "" {
		return cf
	}
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		if first, _, ok := strings.Cut(xff, ","); ok {
			if s := strings.TrimSpace(first); s != "" {
				return s
			}
		} else {
			return xff
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil && host != "" {
		return host
	}
	return r.RemoteAddr
}

func (s *Server) handleCreateRoom(w http.ResponseWriter, r *http.Request) {
	var req protocol.CreateRoomRequest
	if err := decodeBody(w, r, &req); err != nil {
		writeAPIError(w, http.StatusBadRequest, protocol.ErrBadRequest, "请求格式不正确")
		return
	}
	clientIP := requestClientIP(r)
	if s.cfg.CreateRoomLimiter != nil {
		if allowed, _ := s.cfg.CreateRoomLimiter.Allow(clientIP); !allowed {
			writeAPIError(w, http.StatusTooManyRequests, "RATE_LIMITED", "创建房间过于频繁，请稍后再试")
			return
		}
	}
	// Operational settings are read once so the Turnstile switch, maintenance
	// mode and timing overrides all reflect the same admin update.
	settings := admin.DefaultSystemSettings()
	hasSettings := s.cfg.AdminStore != nil
	if hasSettings {
		settings = s.cfg.AdminStore.GetSystemSettings()
	}
	if settings.TurnstileEnabled {
		if ok, _ := VerifyTurnstileToken(r.Context(), req.TurnstileToken, clientIP, "create_room", s.cfg.Turnstile); !ok {
			writeAPIError(w, http.StatusForbidden, "TURNSTILE_FAILED", "人机验证未通过或已过期，请重新验证后再试")
			return
		}
	}

	var cfgOverride *room.Config
	if hasSettings {
		if settings.MaintenanceMode {
			msg := strings.TrimSpace(settings.MaintenanceMessage)
			if msg == "" {
				msg = "系统维护中，暂不可创建新房间"
			}
			writeAPIError(w, http.StatusServiceUnavailable, "MAINTENANCE", msg)
			return
		}
		ov := room.ApplyTimingOverrides(s.manager.DefaultConfig(), settings.Timing)
		cfgOverride = &ov
	}

	code, token, seat, err := s.manager.CreateRoomWithConfig(req.Name, req.Token, cfgOverride)
	if err != nil {
		status := http.StatusInternalServerError
		var pe *room.ProtoError
		if errors.As(err, &pe) {
			switch pe.Code {
			case protocol.ErrNameRequired, protocol.ErrInvalidName, protocol.ErrBadRequest:
				status = http.StatusBadRequest
			}
			writeAPIError(w, status, pe.Code, pe.Message)
			return
		}
		writeAPIError(w, status, protocol.ErrInternal, "创建房间失败")
		return
	}
	writeJSON(w, http.StatusCreated, protocol.CreateRoomResponse{Code: code, Token: token, Seat: seat})
}

func (s *Server) handlePreviewRoom(w http.ResponseWriter, r *http.Request) {
	code := strings.ToUpper(strings.TrimSpace(r.PathValue("code")))
	pv := s.manager.Preview(code)
	if !pv.Exists {
		writeAPIError(w, http.StatusNotFound, protocol.ErrRoomNotFound, "房间不存在或已关闭")
		return
	}
	writeJSON(w, http.StatusOK, pv)
}

func (s *Server) handleHistory(w http.ResponseWriter, r *http.Request) {
	roomCode := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("room")))
	if roomCode == "" {
		writeAPIError(w, http.StatusBadRequest, protocol.ErrBadRequest, "缺少房间码")
		return
	}
	if len(roomCode) != room.CodeLength {
		writeAPIError(w, http.StatusBadRequest, protocol.ErrBadRequest, "房间码格式不正确")
		return
	}
	tokenHash := ""
	if tok := strings.TrimSpace(r.URL.Query().Get("token")); tok != "" {
		h := sha256.Sum256([]byte(tok))
		tokenHash = hex.EncodeToString(h[:])
	}
	if s.store == nil {
		writeJSON(w, http.StatusOK, protocol.HistoryResponse{Room: roomCode, Matches: []protocol.MatchHistory{}})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	matches, err := s.store.HistoryByRoom(ctx, roomCode, tokenHash)
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, protocol.ErrInternal, "读取历史战绩失败")
		return
	}
	if matches == nil {
		matches = []protocol.MatchHistory{}
	}
	writeJSON(w, http.StatusOK, protocol.HistoryResponse{Room: roomCode, Matches: matches})
}

func (s *Server) handlePhrases(w http.ResponseWriter, r *http.Request) {
	writeJSONWithCache(w, http.StatusOK, map[string]any{"phrases": protocol.Phrases}, "public, max-age=3600")
}

func (s *Server) handlePublicConfig(w http.ResponseWriter, r *http.Request) {
	siteKey := strings.TrimSpace(s.cfg.Turnstile.SiteKey)
	payload := map[string]any{
		"announcement":        "",
		"announcementEnabled": false,
		"turnstileEnabled":    true,
		"maintenanceMode":     false,
		"maintenanceMessage":  "",
		"turnstileSiteKey":    siteKey,
	}
	if s.cfg.AdminStore != nil {
		settings := s.cfg.AdminStore.GetSystemSettings()
		payload["announcement"] = settings.Announcement
		payload["announcementEnabled"] = settings.AnnouncementEnabled
		payload["turnstileEnabled"] = settings.TurnstileEnabled
		payload["maintenanceMode"] = settings.MaintenanceMode
		payload["maintenanceMessage"] = settings.MaintenanceMessage
		// Hide the site key while verification is switched off so older cached
		// frontends also stop rendering the Turnstile widget immediately.
		if !settings.TurnstileEnabled {
			payload["turnstileSiteKey"] = ""
		}
		writeJSONWithCache(w, http.StatusOK, payload, "public, max-age=15, stale-while-revalidate=60")
		return
	}
	writeJSONWithCache(w, http.StatusOK, payload, "public, max-age=60")
}

// ---- static frontend ----

func (s *Server) staticHandler() http.Handler {
	var sub fs.FS
	if s.cfg.Static != nil {
		sub = s.cfg.Static
	} else {
		var err error
		sub, err = fs.Sub(distFS, "dist")
		if err != nil {
			sub = nil
		}
	}
	fileServer := http.FileServer(http.FS(sub))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if sub == nil {
			http.Error(w, "frontend not built", http.StatusServiceUnavailable)
			return
		}
		clean := path.Clean("/" + r.URL.Path)
		name := strings.TrimPrefix(clean, "/")
		if name != "" && name != "index.html" {
			if f, err := sub.Open(name); err == nil {
				info, serr := f.Stat()
				_ = f.Close()
				if serr == nil && !info.IsDir() && !strings.HasSuffix(name, ".html") {
					if strings.HasPrefix(name, "assets/") {
						w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
					}
					fileServer.ServeHTTP(w, r)
					return
				}
			} else {
				// A missing file with an extension is a genuine 404, not an
				// SPA route.
				if path.Ext(name) != "" {
					http.NotFound(w, r)
					return
				}
			}
		}
		// Serve index.html for "/" and client-side routes (/r/CODE, /history).
		index, err := fs.ReadFile(sub, "index.html")
		if err != nil {
			http.Error(w, "frontend not built", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.WriteHeader(http.StatusOK)
		if r.Method == http.MethodGet {
			_, _ = w.Write(index)
		}
	})
}

// ---- WebSocket origin check ----

func (s *Server) originAllowed(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		// Non-browser clients (tests, scripts) have no Origin header.
		return true
	}
	for _, allowed := range s.cfg.AllowedOrigins {
		if allowed == "*" || strings.EqualFold(allowed, origin) {
			return true
		}
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	// Behind Caddy the browser origin host equals the forwarded Host header.
	return strings.EqualFold(u.Host, r.Host)
}
