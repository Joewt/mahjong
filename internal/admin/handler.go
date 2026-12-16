package admin

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"mahjong/internal/protocol"
	"mahjong/internal/room"
	"mahjong/internal/store"
)

const maxAdminBodyBytes = 16 * 1024

// Config holds authentication and timing baseline config for the Admin HTTP handler.
type Config struct {
	Username           string
	PasswordHash       string
	SessionSecret      string
	CFAccessTeamDomain string
	CFAccessAUD        string
	Defaults           room.ConfigDefaultsJSON
}

// Handler serves all /admin/api/* endpoints with Zero Trust JWT + Admin session auth.
type Handler struct {
	cfg      Config
	verifier *AccessVerifier
	adminSt  *Store
	roomMgr  *room.Manager
	histSt   store.Store
}

// NewHandler constructs an Admin API HTTP handler.
func NewHandler(cfg Config, adminSt *Store, roomMgr *room.Manager, histSt store.Store) *Handler {
	if strings.TrimSpace(cfg.Username) == "" {
		cfg.Username = "admin"
	}
	return &Handler{
		cfg: cfg,
		verifier: &AccessVerifier{
			TeamDomain: cfg.CFAccessTeamDomain,
			AUD:        cfg.CFAccessAUD,
		},
		adminSt: adminSt,
		roomMgr: roomMgr,
		histSt:  histSt,
	}
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("X-Frame-Options", "DENY")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func writeErr(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, map[string]any{"code": code, "message": msg})
}

func readJSONBody[T any](w http.ResponseWriter, r *http.Request) (T, bool) {
	var zero T
	r.Body = http.MaxBytesReader(w, r.Body, maxAdminBodyBytes)
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		return zero, false
	}
	if strings.TrimSpace(string(raw)) == "" {
		return zero, true
	}
	var out T
	if err := json.Unmarshal(raw, &out); err != nil {
		return zero, false
	}
	return out, true
}

func isHTTPS(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	return strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

func clientIP(r *http.Request) string {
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

func parseIntParam(raw string, fallback, min, max int) int {
	if raw == "" {
		return fallback
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		return fallback
	}
	if n < min {
		return min
	}
	if n > max {
		return max
	}
	return n
}

func validRoomCode(raw string) (string, bool) {
	code := strings.ToUpper(strings.TrimSpace(raw))
	if len(code) != room.CodeLength {
		return "", false
	}
	for i := 0; i < len(code); i++ {
		if strings.IndexByte(room.CodeAlphabet, code[i]) < 0 {
			return "", false
		}
	}
	return code, true
}

func validateTimingOverrides(raw room.TimingOverrides, defs room.ConfigDefaultsJSON) (room.TimingOverrides, string) {
	type bound struct {
		val   *int64
		label string
		min   int64
		max   int64
	}
	checks := []bound{
		{raw.TurnTimeoutMs, "真人出牌超时", 5_000, 300_000},
		{raw.BotTurnTimeoutMs, "机器人决策上限", 1_000, 60_000},
		{raw.ResponseTimeoutMs, "碰杠响应超时", 3_000, 60_000},
		{raw.TakeoverAfterMs, "掉线托管等待", 10_000, 600_000},
		{raw.CleanupAfterMs, "空房销毁等待", 60_000, 86_400_000},
		{raw.BotDelayMinMs, "机器人最小思考延迟", 0, 30_000},
		{raw.BotDelayMaxMs, "机器人最大思考延迟", 0, 30_000},
		{raw.DealDelayMs, "开局发牌缓冲", 0, 10_000},
		{raw.ResultDelayMs, "结算切局停顿", 500, 30_000},
		{raw.PhraseCooldownMs, "快捷短语冷却", 0, 30_000},
	}
	for _, c := range checks {
		if c.val == nil {
			continue
		}
		if *c.val < c.min || *c.val > c.max {
			return raw, c.label + "超出允许范围（" + strconv.FormatInt(c.min, 10) + " ~ " + strconv.FormatInt(c.max, 10) + " ms）"
		}
	}
	effMin := defs.BotDelayMinMs
	if raw.BotDelayMinMs != nil {
		effMin = *raw.BotDelayMinMs
	}
	effMax := defs.BotDelayMaxMs
	if raw.BotDelayMaxMs != nil {
		effMax = *raw.BotDelayMaxMs
	}
	if effMax < effMin {
		return raw, "机器人最大思考延迟不能小于最小思考延迟"
	}
	return raw, ""
}

func truncateRunes(s string, max int) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	runes := []rune(s)
	return string(runes[:max])
}

// ServeHTTP dispatches /admin/api/* requests.
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	accessCheck := h.verifier.Verify(r)
	if !accessCheck.OK {
		writeErr(w, http.StatusForbidden, "ACCESS_DENIED", "Cloudflare Zero Trust 验证失败（"+accessCheck.Reason+"）")
		return
	}

	authState, err := h.adminSt.GetAuthState()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "REGISTRY_ERROR", "无法读取管理员状态")
		return
	}

	configuredUser := strings.TrimSpace(h.cfg.Username)
	effectiveHash := strings.TrimSpace(authState.PasswordHashOverride)
	if effectiveHash == "" {
		effectiveHash = strings.TrimSpace(h.cfg.PasswordHash)
	}
	sessionSecret := strings.TrimSpace(h.cfg.SessionSecret)
	secureCookie := isHTTPS(r)
	ip := clientIP(r)

	var rawCookie string
	if c, cerr := r.Cookie(SessionCookieName); cerr == nil {
		rawCookie = c.Value
	}
	session, hasSession := VerifySessionToken(rawCookie, sessionSecret, authState.SessionEpoch, time.Now())

	path := r.URL.Path
	method := strings.ToUpper(r.Method)

	if path == "/admin/api/auth/me" {
		if method != http.MethodGet {
			writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
			return
		}
		var username any
		var expiresAt any
		if hasSession {
			username = session.Sub
			expiresAt = session.Exp * 1000
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"access": map[string]any{
				"mode":  accessCheck.Mode,
				"email": accessCheck.Email,
			},
			"configured":    effectiveHash != "" && sessionSecret != "",
			"authenticated": hasSession,
			"username":      username,
			"expiresAt":     expiresAt,
		})
		return
	}

	if path == "/admin/api/auth/login" {
		if method != http.MethodPost {
			writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
			return
		}
		if effectiveHash == "" || sessionSecret == "" {
			writeErr(w, http.StatusServiceUnavailable, "ADMIN_NOT_CONFIGURED", "尚未配置管理员密码与会话密钥")
			return
		}
		body, ok := readJSONBody[struct {
			Username *string `json:"username"`
			Password *string `json:"password"`
		}](w, r)
		if !ok || body.Username == nil || body.Password == nil {
			writeErr(w, http.StatusBadRequest, "BAD_REQUEST", "请填写用户名和密码")
			return
		}
		username := strings.TrimSpace(*body.Username)
		password := *body.Password
		rateKey := ip + "|" + strings.ToLower(username)
		if allowed, retrySec := h.adminSt.CheckLoginRateLimit(rateKey); !allowed {
			writeErr(w, http.StatusTooManyRequests, "RATE_LIMITED", "登录尝试过于频繁，请在 "+strconv.Itoa(retrySec)+" 秒后再试")
			return
		}
		userMatch := TimingSafeEqualStr(username, configuredUser)
		passMatch := VerifyPassword(password, effectiveHash)
		if !userMatch || !passMatch {
			h.adminSt.RecordLoginResult(rateKey, false)
			reason := "bad_username"
			if userMatch {
				reason = "bad_password"
			}
			logUser := username
			if logUser == "" {
				logUser = "(empty)"
			}
			h.adminSt.AppendAuditLog(AuditLogInput{
				AdminUser:   logUser,
				AccessEmail: accessCheck.Email,
				IP:          ip,
				Action:      "login_failed",
				Target:      "admin_auth",
				Detail:      map[string]any{"reason": reason},
			})
			writeErr(w, http.StatusUnauthorized, "INVALID_CREDENTIALS", "用户名或密码错误")
			return
		}

		h.adminSt.RecordLoginResult(rateKey, true)
		nowSec := time.Now().Unix()
		tok, err := SignSessionToken(SessionPayload{
			Sub:   configuredUser,
			Iat:   nowSec,
			Exp:   nowSec + SessionTTLSec,
			Epoch: authState.SessionEpoch,
		}, sessionSecret)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "INTERNAL_ERROR", "会话签发失败")
			return
		}
		h.adminSt.AppendAuditLog(AuditLogInput{
			AdminUser:   configuredUser,
			AccessEmail: accessCheck.Email,
			IP:          ip,
			Action:      "login_success",
			Target:      "admin_auth",
			Detail:      map[string]any{"mode": accessCheck.Mode},
		})
		http.SetCookie(w, BuildSessionCookie(tok, SessionTTLSec, secureCookie))
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":        true,
			"username":  configuredUser,
			"expiresAt": (nowSec + SessionTTLSec) * 1000,
		})
		return
	}

	if path == "/admin/api/auth/logout" {
		if method != http.MethodPost {
			writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
			return
		}
		if hasSession {
			h.adminSt.AppendAuditLog(AuditLogInput{
				AdminUser:   session.Sub,
				AccessEmail: accessCheck.Email,
				IP:          ip,
				Action:      "logout",
				Target:      "admin_auth",
			})
		}
		http.SetCookie(w, BuildSessionCookie("", 0, secureCookie))
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}

	if !hasSession {
		writeErr(w, http.StatusUnauthorized, "UNAUTHORIZED", "请先登录后台账号")
		return
	}

	if path == "/admin/api/auth/logout-all" {
		if method != http.MethodPost {
			writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
			return
		}
		nextEpoch, err := h.adminSt.BumpSessionEpoch()
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "INTERNAL_ERROR", "无法注销其他会话")
			return
		}
		h.adminSt.AppendAuditLog(AuditLogInput{
			AdminUser:   session.Sub,
			AccessEmail: accessCheck.Email,
			IP:          ip,
			Action:      "logout_all",
			Target:      "admin_auth",
			Detail:      map[string]any{"sessionEpoch": nextEpoch},
		})
		http.SetCookie(w, BuildSessionCookie("", 0, secureCookie))
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}

	if path == "/admin/api/auth/change-password" {
		if method != http.MethodPost {
			writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
			return
		}
		body, ok := readJSONBody[struct {
			CurrentPassword *string `json:"currentPassword"`
			NewPassword     *string `json:"newPassword"`
		}](w, r)
		if !ok || body.CurrentPassword == nil || body.NewPassword == nil {
			writeErr(w, http.StatusBadRequest, "BAD_REQUEST", "请填写原密码与新密码")
			return
		}
		if len(*body.NewPassword) < 8 || len(*body.NewPassword) > 128 {
			writeErr(w, http.StatusBadRequest, "WEAK_PASSWORD", "新密码长度需为 8-128 个字符")
			return
		}
		if !VerifyPassword(*body.CurrentPassword, effectiveHash) {
			h.adminSt.AppendAuditLog(AuditLogInput{
				AdminUser:   session.Sub,
				AccessEmail: accessCheck.Email,
				IP:          ip,
				Action:      "change_password_failed",
				Target:      "admin_auth",
			})
			writeErr(w, http.StatusBadRequest, "BAD_PASSWORD", "当前密码不正确")
			return
		}
		nextHash, err := HashPassword(*body.NewPassword, 100_000)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "INTERNAL_ERROR", "密码加密失败")
			return
		}
		nextEpoch, err := h.adminSt.UpdatePasswordOverride(nextHash)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "INTERNAL_ERROR", "保存新密码失败")
			return
		}
		nowSec := time.Now().Unix()
		refreshed, err := SignSessionToken(SessionPayload{
			Sub:   session.Sub,
			Iat:   nowSec,
			Exp:   nowSec + SessionTTLSec,
			Epoch: nextEpoch,
		}, sessionSecret)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "INTERNAL_ERROR", "刷新会话失败")
			return
		}
		h.adminSt.AppendAuditLog(AuditLogInput{
			AdminUser:   session.Sub,
			AccessEmail: accessCheck.Email,
			IP:          ip,
			Action:      "change_password",
			Target:      "admin_auth",
			Detail:      map[string]any{"sessionEpoch": nextEpoch},
		})
		http.SetCookie(w, BuildSessionCookie(refreshed, SessionTTLSec, secureCookie))
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":        true,
			"expiresAt": (nowSec + SessionTTLSec) * 1000,
		})
		return
	}

	if path == "/admin/api/overview" {
		if method != http.MethodGet {
			writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
			return
		}
		stats, err := h.adminSt.GetDashboardStats()
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取总览统计失败")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"stats":    stats,
			"defaults": h.cfg.Defaults,
		})
		return
	}

	if path == "/admin/api/rooms" {
		if method != http.MethodGet {
			writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
			return
		}
		q := r.URL.Query()
		status := q.Get("status")
		if status == "" {
			status = "active"
		}
		items, total, err := h.adminSt.ListRooms(
			status,
			q.Get("q"),
			parseIntParam(q.Get("limit"), 50, 1, 200),
			parseIntParam(q.Get("offset"), 0, 0, 100_000),
		)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取房间列表失败")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": total})
		return
	}

	if strings.HasPrefix(path, "/admin/api/rooms/") {
		rest := strings.Trim(path[len("/admin/api/rooms/"):], "/")
		parts := strings.Split(rest, "/")
		if len(parts) == 0 || parts[0] == "" {
			writeErr(w, http.StatusBadRequest, "BAD_REQUEST", "房间码格式不正确")
			return
		}
		decoded, derr := url.PathUnescape(parts[0])
		if derr != nil {
			writeErr(w, http.StatusBadRequest, "BAD_REQUEST", "房间码编码格式不正确")
			return
		}
		code, ok := validRoomCode(decoded)
		if !ok {
			writeErr(w, http.StatusBadRequest, "BAD_REQUEST", "房间码格式不正确")
			return
		}

		if len(parts) == 1 {
			if method != http.MethodGet {
				writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
				return
			}
			inspect := room.AdminRoomInspect{
				Exists:  false,
				Code:    code,
				Matches: []protocol.MatchHistory{},
			}
			if rObj, found := h.roomMgr.Lookup(code); found {
				if live, alive := rObj.AdminInspect(); alive {
					inspect = live
				}
			}
			if h.histSt != nil {
				if matches, herr := h.histSt.HistoryByRoom(r.Context(), code, ""); herr == nil && matches != nil {
					inspect.Matches = matches
				}
			}
			writeJSON(w, http.StatusOK, inspect)
			return
		}

		if len(parts) == 2 {
			action := parts[1]
			switch action {
			case "close":
				if method != http.MethodPost {
					writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
					return
				}
				body, _ := readJSONBody[struct {
					Reason string `json:"reason"`
				}](w, r)
				reason := strings.TrimSpace(body.Reason)
				if reason == "" {
					reason = "房间已被管理员解散"
				}
				if !h.roomMgr.AdminForceClose(code, reason) {
					writeErr(w, http.StatusNotFound, "ROOM_NOT_FOUND", "房间不存在或已关闭")
					return
				}
				h.adminSt.AppendAuditLog(AuditLogInput{
					AdminUser:   session.Sub,
					AccessEmail: accessCheck.Email,
					IP:          ip,
					Action:      "room_force_close",
					Target:      code,
					Detail:      map[string]any{"reason": reason},
				})
				writeJSON(w, http.StatusOK, map[string]any{"ok": true})
				return

			case "end-match":
				if method != http.MethodPost {
					writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
					return
				}
				rObj, found := h.roomMgr.Lookup(code)
				if !found {
					writeErr(w, http.StatusBadRequest, "ACTION_FAILED", "房间不存在或已关闭")
					return
				}
				if err := rObj.AdminForceEndMatch("管理员(" + session.Sub + ")"); err != nil {
					writeErr(w, http.StatusBadRequest, "ACTION_FAILED", err.Error())
					return
				}
				h.adminSt.AppendAuditLog(AuditLogInput{
					AdminUser:   session.Sub,
					AccessEmail: accessCheck.Email,
					IP:          ip,
					Action:      "room_force_end_match",
					Target:      code,
				})
				writeJSON(w, http.StatusOK, map[string]any{"ok": true})
				return

			case "kick":
				if method != http.MethodPost {
					writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
					return
				}
				body, ok := readJSONBody[struct {
					Seat   *int   `json:"seat"`
					Reason string `json:"reason"`
				}](w, r)
				if !ok || body.Seat == nil || *body.Seat < 0 || *body.Seat > 3 {
					writeErr(w, http.StatusBadRequest, "BAD_REQUEST", "座位号无效（需为 0~3）")
					return
				}
				rObj, found := h.roomMgr.Lookup(code)
				if !found {
					writeErr(w, http.StatusBadRequest, "ACTION_FAILED", "踢出失败")
					return
				}
				reason := strings.TrimSpace(body.Reason)
				if reason == "" {
					reason = "已被管理员移出房间"
				}
				if !rObj.AdminKickSeat(*body.Seat, reason) {
					writeErr(w, http.StatusBadRequest, "ACTION_FAILED", "该座位当前无在线真人玩家")
					return
				}
				h.adminSt.AppendAuditLog(AuditLogInput{
					AdminUser:   session.Sub,
					AccessEmail: accessCheck.Email,
					IP:          ip,
					Action:      "room_kick_seat",
					Target:      code + "#seat" + strconv.Itoa(*body.Seat),
					Detail:      map[string]any{"seat": *body.Seat, "reason": reason},
				})
				writeJSON(w, http.StatusOK, map[string]any{"ok": true})
				return

			case "announce":
				if method != http.MethodPost {
					writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
					return
				}
				body, ok := readJSONBody[struct {
					Text string `json:"text"`
				}](w, r)
				text := strings.TrimSpace(body.Text)
				if !ok || text == "" || utf8.RuneCountInString(text) > 120 {
					writeErr(w, http.StatusBadRequest, "BAD_REQUEST", "通知内容需在 1-120 字之间")
					return
				}
				rObj, found := h.roomMgr.Lookup(code)
				if !found {
					writeErr(w, http.StatusNotFound, "ROOM_NOT_FOUND", "房间不存在或已关闭")
					return
				}
				recipients, alive := rObj.AdminBroadcastNotice(text)
				if !alive {
					writeErr(w, http.StatusNotFound, "ROOM_NOT_FOUND", "房间不存在或已关闭")
					return
				}
				h.adminSt.AppendAuditLog(AuditLogInput{
					AdminUser:   session.Sub,
					AccessEmail: accessCheck.Email,
					IP:          ip,
					Action:      "room_notice",
					Target:      code,
					Detail:      map[string]any{"text": text, "recipients": recipients},
				})
				writeJSON(w, http.StatusOK, map[string]any{"ok": true, "recipients": recipients})
				return
			}
		}

		writeErr(w, http.StatusNotFound, "NOT_FOUND", "接口不存在")
		return
	}

	if path == "/admin/api/matches" {
		if method != http.MethodGet {
			writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
			return
		}
		q := r.URL.Query()
		status := q.Get("status")
		if status == "" {
			status = "all"
		}
		items, total, err := h.adminSt.ListMatches(
			status,
			q.Get("q"),
			parseIntParam(q.Get("limit"), 50, 1, 200),
			parseIntParam(q.Get("offset"), 0, 0, 100_000),
		)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取战绩列表失败")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": total})
		return
	}

	if strings.HasPrefix(path, "/admin/api/matches/") {
		if method != http.MethodGet {
			writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
			return
		}
		rawCode := path[len("/admin/api/matches/"):]
		decoded, derr := url.PathUnescape(rawCode)
		if derr != nil {
			writeErr(w, http.StatusBadRequest, "BAD_REQUEST", "房间码编码格式不正确")
			return
		}
		code, ok := validRoomCode(decoded)
		if !ok {
			writeErr(w, http.StatusBadRequest, "BAD_REQUEST", "房间码格式不正确")
			return
		}
		matches := []protocol.MatchHistory{}
		if h.histSt != nil {
			if rows, herr := h.histSt.HistoryByRoom(r.Context(), code, ""); herr == nil && rows != nil {
				matches = rows
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"room": code, "matches": matches})
		return
	}

	if path == "/admin/api/settings" {
		if method == http.MethodGet {
			settings := h.adminSt.GetSystemSettings()
			writeJSON(w, http.StatusOK, map[string]any{"settings": settings, "defaults": h.cfg.Defaults})
			return
		}
		if method == http.MethodPut {
			body, ok := readJSONBody[struct {
				Announcement        *string               `json:"announcement"`
				AnnouncementEnabled *bool                 `json:"announcementEnabled"`
				TurnstileEnabled    *bool                 `json:"turnstileEnabled"`
				MaintenanceMode     *bool                 `json:"maintenanceMode"`
				MaintenanceMessage  *string               `json:"maintenanceMessage"`
				Timing              *room.TimingOverrides `json:"timing"`
			}](w, r)
			if !ok {
				writeErr(w, http.StatusBadRequest, "BAD_REQUEST", "请求格式不正确")
				return
			}
			cur := h.adminSt.GetSystemSettings()
			if body.Announcement != nil {
				cur.Announcement = truncateRunes(*body.Announcement, 300)
			}
			if body.AnnouncementEnabled != nil {
				cur.AnnouncementEnabled = *body.AnnouncementEnabled
			}
			if body.TurnstileEnabled != nil {
				cur.TurnstileEnabled = *body.TurnstileEnabled
			}
			if body.MaintenanceMode != nil {
				cur.MaintenanceMode = *body.MaintenanceMode
			}
			if body.MaintenanceMessage != nil && strings.TrimSpace(*body.MaintenanceMessage) != "" {
				cur.MaintenanceMessage = truncateRunes(*body.MaintenanceMessage, 200)
			}
			if body.Timing != nil {
				validTiming, msg := validateTimingOverrides(*body.Timing, h.cfg.Defaults)
				if msg != "" {
					writeErr(w, http.StatusBadRequest, "INVALID_TIMING", msg)
					return
				}
				cur.Timing = validTiming
			}
			saved, err := h.adminSt.UpdateSystemSettings(cur)
			if err != nil {
				writeErr(w, http.StatusInternalServerError, "INTERNAL_ERROR", "保存系统配置失败")
				return
			}
			var detail map[string]any
			if b, merr := json.Marshal(saved); merr == nil {
				_ = json.Unmarshal(b, &detail)
			}
			h.adminSt.AppendAuditLog(AuditLogInput{
				AdminUser:   session.Sub,
				AccessEmail: accessCheck.Email,
				IP:          ip,
				Action:      "settings_update",
				Target:      "system_config",
				Detail:      detail,
			})
			writeJSON(w, http.StatusOK, map[string]any{"settings": saved, "defaults": h.cfg.Defaults})
			return
		}
		writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
		return
	}

	if path == "/admin/api/settings/reset" {
		if method != http.MethodPost {
			writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
			return
		}
		saved, err := h.adminSt.ResetSystemSettings()
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "INTERNAL_ERROR", "恢复默认配置失败")
			return
		}
		h.adminSt.AppendAuditLog(AuditLogInput{
			AdminUser:   session.Sub,
			AccessEmail: accessCheck.Email,
			IP:          ip,
			Action:      "settings_reset",
			Target:      "system_config",
		})
		writeJSON(w, http.StatusOK, map[string]any{"settings": saved, "defaults": h.cfg.Defaults})
		return
	}

	if path == "/admin/api/audit-logs" {
		if method != http.MethodGet {
			writeErr(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "请求方法不支持")
			return
		}
		q := r.URL.Query()
		items, total, err := h.adminSt.ListAuditLogs(
			q.Get("action"),
			parseIntParam(q.Get("limit"), 50, 1, 200),
			parseIntParam(q.Get("offset"), 0, 0, 100_000),
		)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "INTERNAL_ERROR", "读取审计日志失败")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": total})
		return
	}

	writeErr(w, http.StatusNotFound, "NOT_FOUND", "后台接口不存在")
}
