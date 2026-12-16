package admin

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"mahjong/internal/protocol"
	"mahjong/internal/room"
)

const (
	maxLoginFails         = 5
	loginLockDuration     = 10 * time.Minute
	loginAttemptRetention = 24 * time.Hour
	maxAuditRows          = 2000
	settingsCacheTTL      = 15 * time.Second
	defaultMaintenanceMsg = "系统维护中，暂不可创建新房间；进行中的牌局可继续完成。"
)

// SystemSettings holds runtime announcement, Turnstile switch, maintenance switch, and timing overrides.
type SystemSettings struct {
	Announcement        string               `json:"announcement"`
	AnnouncementEnabled bool                 `json:"announcementEnabled"`
	TurnstileEnabled    bool                 `json:"turnstileEnabled"`
	MaintenanceMode     bool                 `json:"maintenanceMode"`
	MaintenanceMessage  string               `json:"maintenanceMessage"`
	Timing              room.TimingOverrides `json:"timing"`
}

// DefaultSystemSettings returns default operational settings. Turnstile is
// enabled by default so existing deployments keep their human verification.
func DefaultSystemSettings() SystemSettings {
	return SystemSettings{
		Announcement:        "",
		AnnouncementEnabled: false,
		TurnstileEnabled:    true,
		MaintenanceMode:     false,
		MaintenanceMessage:  defaultMaintenanceMsg,
		Timing:              room.TimingOverrides{},
	}
}

// RoomIndexItem matches the Worker RoomIndexItem shape for AdminRooms.
type RoomIndexItem struct {
	Code           string `json:"code"`
	Phase          string `json:"phase"`
	HostName       string `json:"hostName"`
	HumanCount     int    `json:"humanCount"`
	ConnectedCount int    `json:"connectedCount"`
	BotCount       int    `json:"botCount"`
	RoundNo        int    `json:"roundNo"`
	CreatedAt      string `json:"createdAt"`
	UpdatedAt      string `json:"updatedAt"`
	ClosedAt       string `json:"closedAt"`
	CloseReason    string `json:"closeReason"`
}

// MatchIndexItem matches the Worker MatchIndexItem shape for AdminMatches.
type MatchIndexItem struct {
	MatchKey     string                   `json:"matchKey"`
	RoomCode     string                   `json:"roomCode"`
	LocalMatchID int64                    `json:"localMatchId"`
	Status       string                   `json:"status"`
	StartedAt    string                   `json:"startedAt"`
	EndedAt      string                   `json:"endedAt"`
	EndedBy      string                   `json:"endedBy"`
	RoundCount   int                      `json:"roundCount"`
	Players      []protocol.HistoryPlayer `json:"players"`
	Totals       []int                    `json:"totals"`
	UpdatedAt    string                   `json:"updatedAt"`
}

// AuditLogItem represents one Admin audit record.
type AuditLogItem struct {
	ID          int64          `json:"id"`
	At          string         `json:"at"`
	AdminUser   string         `json:"adminUser"`
	AccessEmail string         `json:"accessEmail"`
	IP          string         `json:"ip"`
	Action      string         `json:"action"`
	Target      string         `json:"target"`
	Detail      map[string]any `json:"detail"`
}

// AuditLogInput supplies fields when recording a new audit log entry.
type AuditLogInput struct {
	AdminUser   string
	AccessEmail string
	IP          string
	Action      string
	Target      string
	Detail      map[string]any
}

// DailySeriesPoint is one daily bucket on the 7-day trend chart.
type DailySeriesPoint struct {
	Date    string `json:"date"`
	Rooms   int    `json:"rooms"`
	Matches int    `json:"matches"`
}

// DashboardStats matches the AdminOverview statistics shape.
type DashboardStats struct {
	ActiveRooms     int                `json:"activeRooms"`
	LobbyRooms      int                `json:"lobbyRooms"`
	PlayingRooms    int                `json:"playingRooms"`
	SettledRooms    int                `json:"settledRooms"`
	ClosedRooms     int                `json:"closedRooms"`
	TotalRooms      int                `json:"totalRooms"`
	TodayRooms      int                `json:"todayRooms"`
	OnlineHumans    int                `json:"onlineHumans"`
	ActiveBots      int                `json:"activeBots"`
	TotalMatches    int                `json:"totalMatches"`
	FinishedMatches int                `json:"finishedMatches"`
	TotalRounds     int                `json:"totalRounds"`
	Series7d        []DailySeriesPoint `json:"series7d"`
	RecentRooms     []RoomIndexItem    `json:"recentRooms"`
	RecentAudits    []AuditLogItem     `json:"recentAudits"`
	Settings        SystemSettings     `json:"settings"`
}

// AuthState stores password override and session epoch for logout-all invalidation.
type AuthState struct {
	PasswordHashOverride string
	SessionEpoch         int64
}

// Store persists Admin state inside the unified SQLite database and observes live rooms.
type Store struct {
	db    *sql.DB
	nowFn func() time.Time

	cacheMu      sync.Mutex
	cachedSet    *SystemSettings
	cacheExpires time.Time
}

var _ room.RoomObserver = (*Store)(nil)

// NewStore initializes admin tables in db and returns a Store.
func NewStore(db *sql.DB) (*Store, error) {
	if db == nil {
		return nil, fmt.Errorf("admin store: nil db")
	}
	s := &Store{db: db, nowFn: time.Now}
	if err := s.initSchema(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *Store) initSchema() error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, err := s.db.ExecContext(ctx, `
		CREATE TABLE IF NOT EXISTS rooms_index (
			code TEXT PRIMARY KEY,
			phase TEXT NOT NULL,
			host_name TEXT NOT NULL DEFAULT '',
			human_count INTEGER NOT NULL DEFAULT 0,
			connected_count INTEGER NOT NULL DEFAULT 0,
			bot_count INTEGER NOT NULL DEFAULT 0,
			round_no INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			closed_at TEXT NOT NULL DEFAULT '',
			close_reason TEXT NOT NULL DEFAULT ''
		);
		CREATE INDEX IF NOT EXISTS idx_rooms_phase_updated ON rooms_index(phase, updated_at DESC);

		CREATE TABLE IF NOT EXISTS system_config (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			config_json TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS admin_auth_state (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			password_hash_override TEXT NOT NULL DEFAULT '',
			session_epoch INTEGER NOT NULL DEFAULT 1,
			updated_at TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS audit_logs (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			at TEXT NOT NULL,
			admin_user TEXT NOT NULL,
			access_email TEXT NOT NULL,
			ip TEXT NOT NULL,
			action TEXT NOT NULL,
			target TEXT NOT NULL,
			detail_json TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_logs(id DESC);

		CREATE TABLE IF NOT EXISTS login_attempts (
			key TEXT PRIMARY KEY,
			fail_count INTEGER NOT NULL DEFAULT 0,
			locked_until INTEGER NOT NULL DEFAULT 0,
			updated_at INTEGER NOT NULL
		);
	`)
	return err
}

// MarkAllActiveRoomsClosedOnBoot closes stale non-closed room rows left by a prior process.
func (s *Store) MarkAllActiveRoomsClosedOnBoot() {
	nowISO := s.nowFn().UTC().Format(time.RFC3339Nano)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, _ = s.db.ExecContext(ctx,
		`UPDATE rooms_index
		 SET phase = 'closed', closed_at = ?, close_reason = '服务重启', updated_at = ?
		 WHERE phase <> 'closed'`,
		nowISO, nowISO,
	)
}

// OnRoomUpdated implements room.RoomObserver.
func (s *Store) OnRoomUpdated(sum room.RoomSummary) {
	nowISO := s.nowFn().UTC().Format(time.RFC3339Nano)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, _ = s.db.ExecContext(ctx,
		`INSERT INTO rooms_index(
			code, phase, host_name, human_count, connected_count, bot_count,
			round_no, created_at, updated_at, closed_at, close_reason
		) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, '', '')
		ON CONFLICT(code) DO UPDATE SET
			phase = excluded.phase,
			host_name = excluded.host_name,
			human_count = excluded.human_count,
			connected_count = excluded.connected_count,
			bot_count = excluded.bot_count,
			round_no = excluded.round_no,
			updated_at = excluded.updated_at,
			closed_at = '',
			close_reason = ''`,
		sum.Code, sum.Phase, sum.HostName, sum.HumanCount, sum.ConnectedCount, sum.BotCount,
		sum.RoundNo, nowISO, nowISO,
	)
}

// OnRoomClosed implements room.RoomObserver.
func (s *Store) OnRoomClosed(code, reason string) {
	nowISO := s.nowFn().UTC().Format(time.RFC3339Nano)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	res, err := s.db.ExecContext(ctx,
		`UPDATE rooms_index
		 SET phase = 'closed', connected_count = 0, closed_at = ?, close_reason = ?, updated_at = ?
		 WHERE code = ?`,
		nowISO, reason, nowISO, code,
	)
	if err == nil {
		if rows, _ := res.RowsAffected(); rows == 0 {
			_, _ = s.db.ExecContext(ctx,
				`INSERT INTO rooms_index(
					code, phase, host_name, human_count, connected_count, bot_count,
					round_no, created_at, updated_at, closed_at, close_reason
				) VALUES(?, 'closed', '', 0, 0, 0, 0, ?, ?, ?, ?)`,
				code, nowISO, nowISO, nowISO, reason,
			)
		}
	}
}

// InvalidateSettingsCache drops the cached SystemSettings copy.
func (s *Store) InvalidateSettingsCache() {
	s.cacheMu.Lock()
	s.cachedSet = nil
	s.cacheExpires = time.Time{}
	s.cacheMu.Unlock()
}

// GetSystemSettings returns operational settings with a 15-second in-memory cache.
func (s *Store) GetSystemSettings() SystemSettings {
	now := s.nowFn()
	s.cacheMu.Lock()
	if s.cachedSet != nil && now.Before(s.cacheExpires) {
		val := *s.cachedSet
		s.cacheMu.Unlock()
		return val
	}
	s.cacheMu.Unlock()

	def := DefaultSystemSettings()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var raw string
	err := s.db.QueryRowContext(ctx, `SELECT config_json FROM system_config WHERE id = 1`).Scan(&raw)
	if err == nil && raw != "" {
		// Unmarshal over the defaults so configs saved before a field existed
		// (for example turnstileEnabled) inherit the safe default (enabled).
		parsed := def
		if json.Unmarshal([]byte(raw), &parsed) == nil {
			if strings.TrimSpace(parsed.MaintenanceMessage) == "" {
				parsed.MaintenanceMessage = def.MaintenanceMessage
			}
			def = parsed
		}
	}

	s.cacheMu.Lock()
	copyVal := def
	s.cachedSet = &copyVal
	s.cacheExpires = now.Add(settingsCacheTTL)
	s.cacheMu.Unlock()
	return def
}

// UpdateSystemSettings persists new operational settings and invalidates cache.
func (s *Store) UpdateSystemSettings(next SystemSettings) (SystemSettings, error) {
	if strings.TrimSpace(next.MaintenanceMessage) == "" {
		next.MaintenanceMessage = defaultMaintenanceMsg
	}
	raw, err := json.Marshal(next)
	if err != nil {
		return next, err
	}
	nowISO := s.nowFn().UTC().Format(time.RFC3339Nano)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, err = s.db.ExecContext(ctx,
		`INSERT INTO system_config(id, config_json, updated_at) VALUES(1, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at`,
		string(raw), nowISO,
	)
	if err != nil {
		return next, err
	}
	s.InvalidateSettingsCache()
	return next, nil
}

// ResetSystemSettings restores default operational settings.
func (s *Store) ResetSystemSettings() (SystemSettings, error) {
	return s.UpdateSystemSettings(DefaultSystemSettings())
}

// GetAuthState reads admin password override and active session epoch.
func (s *Store) GetAuthState() (AuthState, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var st AuthState
	err := s.db.QueryRowContext(ctx, `SELECT password_hash_override, session_epoch FROM admin_auth_state WHERE id = 1`).
		Scan(&st.PasswordHashOverride, &st.SessionEpoch)
	if err == sql.ErrNoRows {
		return AuthState{PasswordHashOverride: "", SessionEpoch: 1}, nil
	}
	if err != nil {
		return AuthState{}, err
	}
	if st.SessionEpoch <= 0 {
		st.SessionEpoch = 1
	}
	return st, nil
}

// UpdatePasswordOverride persists a new password hash and bumps session epoch.
func (s *Store) UpdatePasswordOverride(hash string) (int64, error) {
	cur, err := s.GetAuthState()
	if err != nil {
		return 0, err
	}
	nextEpoch := cur.SessionEpoch + 1
	nowISO := s.nowFn().UTC().Format(time.RFC3339Nano)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, err = s.db.ExecContext(ctx,
		`INSERT INTO admin_auth_state(id, password_hash_override, session_epoch, updated_at)
		 VALUES(1, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET
		   password_hash_override = excluded.password_hash_override,
		   session_epoch = excluded.session_epoch,
		   updated_at = excluded.updated_at`,
		hash, nextEpoch, nowISO,
	)
	return nextEpoch, err
}

// BumpSessionEpoch invalidates all active admin sessions.
func (s *Store) BumpSessionEpoch() (int64, error) {
	cur, err := s.GetAuthState()
	if err != nil {
		return 0, err
	}
	nextEpoch := cur.SessionEpoch + 1
	nowISO := s.nowFn().UTC().Format(time.RFC3339Nano)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, err = s.db.ExecContext(ctx,
		`INSERT INTO admin_auth_state(id, password_hash_override, session_epoch, updated_at)
		 VALUES(1, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET
		   session_epoch = excluded.session_epoch,
		   updated_at = excluded.updated_at`,
		cur.PasswordHashOverride, nextEpoch, nowISO,
	)
	return nextEpoch, err
}

// CheckLoginRateLimit returns whether login is allowed or seconds remaining on lockout.
func (s *Store) CheckLoginRateLimit(key string) (bool, int) {
	nowMs := s.nowFn().UnixMilli()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var failCount int
	var lockedUntil int64
	err := s.db.QueryRowContext(ctx, `SELECT fail_count, locked_until FROM login_attempts WHERE key = ?`, key).
		Scan(&failCount, &lockedUntil)
	if err != nil {
		return true, 0
	}
	if lockedUntil > nowMs {
		sec := int((lockedUntil - nowMs + 999) / 1000)
		if sec < 1 {
			sec = 1
		}
		return false, sec
	}
	return true, 0
}

// RecordLoginResult records a successful or failed login attempt for brute-force protection.
func (s *Store) RecordLoginResult(key string, success bool) {
	now := s.nowFn()
	nowMs := now.UnixMilli()
	cutoffMs := now.Add(-loginAttemptRetention).UnixMilli()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, _ = s.db.ExecContext(ctx, `DELETE FROM login_attempts WHERE updated_at < ? AND locked_until <= ?`, cutoffMs, nowMs)
	if success {
		_, _ = s.db.ExecContext(ctx, `DELETE FROM login_attempts WHERE key = ?`, key)
		return
	}
	var failCount int
	var lockedUntil int64
	err := s.db.QueryRowContext(ctx, `SELECT fail_count, locked_until FROM login_attempts WHERE key = ?`, key).
		Scan(&failCount, &lockedUntil)
	nextCount := 1
	if err == nil && lockedUntil <= nowMs {
		nextCount = failCount + 1
	}
	nextLocked := int64(0)
	storedCount := nextCount
	if nextCount >= maxLoginFails {
		nextLocked = now.Add(loginLockDuration).UnixMilli()
		storedCount = 0
	}
	_, _ = s.db.ExecContext(ctx,
		`INSERT INTO login_attempts(key, fail_count, locked_until, updated_at) VALUES(?, ?, ?, ?)
		 ON CONFLICT(key) DO UPDATE SET
		   fail_count = excluded.fail_count,
		   locked_until = excluded.locked_until,
		   updated_at = excluded.updated_at`,
		key, storedCount, nextLocked, nowMs,
	)
}

// AppendAuditLog writes an audit entry and caps retained rows at maxAuditRows.
func (s *Store) AppendAuditLog(in AuditLogInput) {
	nowISO := s.nowFn().UTC().Format(time.RFC3339Nano)
	detailBytes := []byte("{}")
	if in.Detail != nil {
		if b, err := json.Marshal(in.Detail); err == nil {
			detailBytes = b
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, _ = s.db.ExecContext(ctx,
		`INSERT INTO audit_logs(at, admin_user, access_email, ip, action, target, detail_json) VALUES(?, ?, ?, ?, ?, ?, ?)`,
		nowISO, in.AdminUser, in.AccessEmail, in.IP, in.Action, in.Target, string(detailBytes),
	)
	_, _ = s.db.ExecContext(ctx,
		`DELETE FROM audit_logs WHERE id <= (SELECT COALESCE(MAX(id), 0) - ? FROM audit_logs)`,
		maxAuditRows,
	)
}

// ListAuditLogs lists paginated audit logs optionally filtered by action.
func (s *Store) ListAuditLogs(action string, limit, offset int) ([]AuditLogItem, int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	action = strings.TrimSpace(action)
	var total int
	var rows *sql.Rows
	var err error
	if action != "" {
		if err = s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM audit_logs WHERE action = ?`, action).Scan(&total); err != nil {
			return nil, 0, err
		}
		rows, err = s.db.QueryContext(ctx,
			`SELECT id, at, admin_user, access_email, ip, action, target, detail_json
			 FROM audit_logs WHERE action = ? ORDER BY id DESC LIMIT ? OFFSET ?`,
			action, limit, offset,
		)
	} else {
		if err = s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM audit_logs`).Scan(&total); err != nil {
			return nil, 0, err
		}
		rows, err = s.db.QueryContext(ctx,
			`SELECT id, at, admin_user, access_email, ip, action, target, detail_json
			 FROM audit_logs ORDER BY id DESC LIMIT ? OFFSET ?`,
			limit, offset,
		)
	}
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	items := make([]AuditLogItem, 0)
	for rows.Next() {
		var item AuditLogItem
		var detailJSON string
		if err := rows.Scan(&item.ID, &item.At, &item.AdminUser, &item.AccessEmail, &item.IP, &item.Action, &item.Target, &detailJSON); err != nil {
			return nil, 0, err
		}
		item.Detail = map[string]any{}
		if detailJSON != "" {
			_ = json.Unmarshal([]byte(detailJSON), &item.Detail)
		}
		items = append(items, item)
	}
	return items, total, rows.Err()
}

// ListRooms queries rooms_index with status and search filters.
func (s *Store) ListRooms(status, q string, limit, offset int) ([]RoomIndexItem, int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	var clauses []string
	var args []any
	switch strings.TrimSpace(status) {
	case "", "active":
		clauses = append(clauses, "phase <> 'closed'")
	case "all":
	default:
		clauses = append(clauses, "phase = ?")
		args = append(args, strings.TrimSpace(status))
	}
	if qq := strings.TrimSpace(q); qq != "" {
		like := "%" + strings.ToUpper(qq) + "%"
		clauses = append(clauses, "(UPPER(code) LIKE ? OR UPPER(host_name) LIKE ?)")
		args = append(args, like, like)
	}
	where := ""
	if len(clauses) > 0 {
		where = "WHERE " + strings.Join(clauses, " AND ")
	}

	var total int
	if err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM rooms_index "+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	queryArgs := append(append([]any{}, args...), limit, offset)
	rows, err := s.db.QueryContext(ctx,
		`SELECT code, phase, host_name, human_count, connected_count, bot_count,
		        round_no, created_at, updated_at, closed_at, close_reason
		 FROM rooms_index `+where+` ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
		queryArgs...,
	)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	items := make([]RoomIndexItem, 0)
	for rows.Next() {
		var r RoomIndexItem
		if err := rows.Scan(
			&r.Code, &r.Phase, &r.HostName, &r.HumanCount, &r.ConnectedCount, &r.BotCount,
			&r.RoundNo, &r.CreatedAt, &r.UpdatedAt, &r.ClosedAt, &r.CloseReason,
		); err != nil {
			return nil, 0, err
		}
		items = append(items, r)
	}
	return items, total, rows.Err()
}

// ListMatches queries persisted matches and their players from the unified SQLite tables.
func (s *Store) ListMatches(status, q string, limit, offset int) ([]MatchIndexItem, int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	var clauses []string
	var args []any
	st := strings.TrimSpace(status)
	if st != "" && st != "all" {
		clauses = append(clauses, "m.status = ?")
		args = append(args, st)
	}
	if qq := strings.TrimSpace(q); qq != "" {
		like := "%" + strings.ToUpper(qq) + "%"
		clauses = append(clauses, "(UPPER(m.room_code) LIKE ? OR EXISTS (SELECT 1 FROM match_players mp WHERE mp.match_id = m.id AND UPPER(mp.name) LIKE ?))")
		args = append(args, like, like)
	}
	where := ""
	if len(clauses) > 0 {
		where = "WHERE " + strings.Join(clauses, " AND ")
	}

	var total int
	if err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM matches m "+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	queryArgs := append(append([]any{}, args...), limit, offset)
	rows, err := s.db.QueryContext(ctx,
		`SELECT m.id, m.room_code, m.status, m.started_at, COALESCE(m.ended_at,''), COALESCE(m.ended_by,''),
		        (SELECT COUNT(*) FROM rounds r WHERE r.match_id = m.id) AS round_count
		 FROM matches m `+where+` ORDER BY m.id DESC LIMIT ? OFFSET ?`,
		queryArgs...,
	)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	items := make([]MatchIndexItem, 0)
	for rows.Next() {
		var m MatchIndexItem
		if err := rows.Scan(&m.LocalMatchID, &m.RoomCode, &m.Status, &m.StartedAt, &m.EndedAt, &m.EndedBy, &m.RoundCount); err != nil {
			return nil, 0, err
		}
		m.MatchKey = fmt.Sprintf("%s#%d", m.RoomCode, m.LocalMatchID)
		if m.EndedAt != "" {
			m.UpdatedAt = m.EndedAt
		} else {
			m.UpdatedAt = m.StartedAt
		}
		m.Totals = make([]int, 4)
		m.Players = make([]protocol.HistoryPlayer, 0, 4)
		items = append(items, m)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}

	for idx := range items {
		pRows, err := s.db.QueryContext(ctx,
			`SELECT seat, name, is_bot, COALESCE(bot_level,''), final_score
			 FROM match_players WHERE match_id = ? ORDER BY seat ASC`,
			items[idx].LocalMatchID,
		)
		if err != nil {
			return nil, 0, err
		}
		for pRows.Next() {
			var hp protocol.HistoryPlayer
			var isBot int
			if err := pRows.Scan(&hp.Seat, &hp.Name, &isBot, &hp.BotLevel, &hp.FinalScore); err != nil {
				pRows.Close()
				return nil, 0, err
			}
			hp.IsBot = isBot != 0
			items[idx].Players = append(items[idx].Players, hp)
			if hp.Seat >= 0 && hp.Seat < 4 {
				items[idx].Totals[hp.Seat] = hp.FinalScore
			}
		}
		if err := pRows.Err(); err != nil {
			pRows.Close()
			return nil, 0, err
		}
		pRows.Close()
	}

	return items, total, nil
}

// GetDashboardStats computes live overview counts, 7-day trend series, recent rooms, and audits.
func (s *Store) GetDashboardStats() (DashboardStats, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	now := s.nowFn().UTC()
	todayStr := now.Format("2006-01-02")
	days := make([]string, 7)
	dayMap := make(map[string]*DailySeriesPoint, 7)
	series := make([]DailySeriesPoint, 7)
	for i := 0; i < 7; i++ {
		d := now.AddDate(0, 0, i-6).Format("2006-01-02")
		days[i] = d
		series[i] = DailySeriesPoint{Date: d}
		dayMap[d] = &series[i]
	}

	stats := DashboardStats{
		RecentRooms:  make([]RoomIndexItem, 0, 8),
		RecentAudits: make([]AuditLogItem, 0, 8),
		Settings:     s.GetSystemSettings(),
	}

	rRows, err := s.db.QueryContext(ctx,
		`SELECT code, phase, host_name, human_count, connected_count, bot_count,
		        round_no, created_at, updated_at, closed_at, close_reason
		 FROM rooms_index ORDER BY updated_at DESC`,
	)
	if err != nil {
		return stats, err
	}
	defer rRows.Close()

	for rRows.Next() {
		var r RoomIndexItem
		if err := rRows.Scan(
			&r.Code, &r.Phase, &r.HostName, &r.HumanCount, &r.ConnectedCount, &r.BotCount,
			&r.RoundNo, &r.CreatedAt, &r.UpdatedAt, &r.ClosedAt, &r.CloseReason,
		); err != nil {
			return stats, err
		}
		stats.TotalRooms++
		if len(r.CreatedAt) >= 10 {
			dateKey := r.CreatedAt[:10]
			if dateKey == todayStr {
				stats.TodayRooms++
			}
			if pt, ok := dayMap[dateKey]; ok {
				pt.Rooms++
			}
		}
		if r.Phase == "closed" {
			stats.ClosedRooms++
			continue
		}
		stats.OnlineHumans += r.ConnectedCount
		stats.ActiveBots += r.BotCount
		switch r.Phase {
		case protocol.PhaseLobby:
			stats.LobbyRooms++
		case protocol.PhasePlaying, protocol.PhaseRoundEnd:
			stats.PlayingRooms++
		case protocol.PhaseSettled:
			stats.SettledRooms++
		}
		if len(stats.RecentRooms) < 8 {
			stats.RecentRooms = append(stats.RecentRooms, r)
		}
	}
	if err := rRows.Err(); err != nil {
		return stats, err
	}
	stats.ActiveRooms = stats.LobbyRooms + stats.PlayingRooms + stats.SettledRooms

	mRows, err := s.db.QueryContext(ctx, `SELECT status, started_at FROM matches`)
	if err != nil {
		return stats, err
	}
	defer mRows.Close()
	for mRows.Next() {
		var status, startedAt string
		if err := mRows.Scan(&status, &startedAt); err != nil {
			return stats, err
		}
		stats.TotalMatches++
		if status == "finished" {
			stats.FinishedMatches++
		}
		if len(startedAt) >= 10 {
			if pt, ok := dayMap[startedAt[:10]]; ok {
				pt.Matches++
			}
		}
	}
	if err := mRows.Err(); err != nil {
		return stats, err
	}

	_ = s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM rounds`).Scan(&stats.TotalRounds)

	audits, _, err := s.ListAuditLogs("", 8, 0)
	if err == nil {
		stats.RecentAudits = audits
	}
	stats.Series7d = series
	return stats, nil
}
