package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"mahjong/internal/admin"
	"mahjong/internal/room"
	"mahjong/internal/store"
)

func TestVerifyTurnstileToken(t *testing.T) {
	t.Run("bypasses when unconfigured", func(t *testing.T) {
		ok, reason := VerifyTurnstileToken(context.Background(), "", "1.2.3.4", "create_room", TurnstileConfig{})
		if !ok || reason != "bypassed" {
			t.Fatalf("got (%v, %q), want (true, bypassed)", ok, reason)
		}
	})

	t.Run("fails closed when missing secret or hostnames", func(t *testing.T) {
		ok, reason := VerifyTurnstileToken(context.Background(), "tok", "1.2.3.4", "create_room", TurnstileConfig{
			SiteKey:   "site",
			Hostnames: []string{"mahjong.joe.top"},
		})
		if ok || reason != "missing_turnstile_secret" {
			t.Fatalf("got (%v, %q), want missing_turnstile_secret", ok, reason)
		}

		ok, reason = VerifyTurnstileToken(context.Background(), "tok", "1.2.3.4", "create_room", TurnstileConfig{
			SiteKey: "site",
			Secret:  "sec",
		})
		if ok || reason != "missing_turnstile_hostnames" {
			t.Fatalf("got (%v, %q), want missing_turnstile_hostnames", ok, reason)
		}
	})

	t.Run("verifies success, action, and hostname via siteverify", func(t *testing.T) {
		var respPayload map[string]any
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_ = r.ParseForm()
			if r.Form.Get("secret") != "sec" {
				t.Fatalf("secret mismatch: %q", r.Form.Get("secret"))
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(respPayload)
		}))
		defer srv.Close()

		cfg := TurnstileConfig{
			SiteKey:   "site",
			Secret:    "sec",
			Hostnames: []string{"mahjong.joe.top"},
			Endpoint:  srv.URL,
		}

		respPayload = map[string]any{
			"success":  true,
			"action":   "create_room",
			"hostname": "mahjong.joe.top",
		}
		if ok, reason := VerifyTurnstileToken(context.Background(), "good-token", "1.2.3.4", "create_room", cfg); !ok {
			t.Fatalf("expected ok, got (%v, %q)", ok, reason)
		}

		respPayload = map[string]any{
			"success":  true,
			"action":   "other",
			"hostname": "mahjong.joe.top",
		}
		if ok, reason := VerifyTurnstileToken(context.Background(), "tok", "1.2.3.4", "create_room", cfg); ok || reason != "action_mismatch" {
			t.Fatalf("got (%v, %q), want action_mismatch", ok, reason)
		}

		respPayload = map[string]any{
			"success":  true,
			"action":   "create_room",
			"hostname": "evil.example",
		}
		if ok, reason := VerifyTurnstileToken(context.Background(), "tok", "1.2.3.4", "create_room", cfg); ok || reason != "hostname_mismatch" {
			t.Fatalf("got (%v, %q), want hostname_mismatch", ok, reason)
		}
	})
}

func TestIPRateLimiter(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	lim := NewIPRateLimiter(2, time.Minute)
	lim.nowFn = func() time.Time { return now }

	if ok, _ := lim.Allow("1.2.3.4"); !ok {
		t.Fatal("hit 1 should pass")
	}
	if ok, _ := lim.Allow("1.2.3.4"); !ok {
		t.Fatal("hit 2 should pass")
	}
	if ok, wait := lim.Allow("1.2.3.4"); ok || wait <= 0 {
		t.Fatalf("hit 3 should block with positive wait, got (%v, %d)", ok, wait)
	}
	if ok, _ := lim.Allow("5.6.7.8"); !ok {
		t.Fatal("different IP should pass")
	}

	now = now.Add(61 * time.Second)
	if ok, _ := lim.Allow("1.2.3.4"); !ok {
		t.Fatal("hit after window should pass")
	}
}

func TestCreateRoomRespectsAdminTurnstileToggle(t *testing.T) {
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	admSt, err := admin.NewStore(st.DB())
	if err != nil {
		t.Fatal(err)
	}
	mgr := room.NewManager(room.TestConfig(), st)
	defer mgr.Shutdown()
	srv := New(mgr, st, Config{
		AdminStore: admSt,
		Turnstile: TurnstileConfig{
			SiteKey:   "site-key",
			Secret:    "secret-key",
			Hostnames: []string{"mahjong.joe.top"},
		},
	})
	h := srv.Handler()

	publicConfig := func() map[string]any {
		t.Helper()
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/public-config", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("public-config status = %d", rec.Code)
		}
		var body map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return body
	}
	createRoom := func() *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/api/rooms", strings.NewReader(`{"name":"甲"}`))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	// Default: verification is on and enforced, even for a request with no token.
	cfg := publicConfig()
	if cfg["turnstileEnabled"] != true || cfg["turnstileSiteKey"] != "site-key" {
		t.Fatalf("public config with verification on = %v", cfg)
	}
	if rec := createRoom(); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "TURNSTILE_FAILED") {
		t.Fatalf("create with verification on = %d %s, want 403 TURNSTILE_FAILED", rec.Code, rec.Body.String())
	}

	// Switch verification off from admin settings: no token required and the
	// public config hides both the switch and the site key.
	settings := admSt.GetSystemSettings()
	settings.TurnstileEnabled = false
	if _, err := admSt.UpdateSystemSettings(settings); err != nil {
		t.Fatal(err)
	}
	cfg = publicConfig()
	if cfg["turnstileEnabled"] != false || cfg["turnstileSiteKey"] != "" {
		t.Fatalf("public config with verification off = %v", cfg)
	}
	rec := createRoom()
	if rec.Code != http.StatusCreated {
		t.Fatalf("create with verification off = %d %s, want 201", rec.Code, rec.Body.String())
	}
	var created struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil || len(created.Code) != 6 {
		t.Fatalf("created room = %s (%v)", rec.Body.String(), err)
	}

	// Switch it back on: enforcement resumes immediately.
	settings.TurnstileEnabled = true
	if _, err := admSt.UpdateSystemSettings(settings); err != nil {
		t.Fatal(err)
	}
	cfg = publicConfig()
	if cfg["turnstileEnabled"] != true || cfg["turnstileSiteKey"] != "site-key" {
		t.Fatalf("public config after re-enable = %v", cfg)
	}
	if rec := createRoom(); rec.Code != http.StatusForbidden {
		t.Fatalf("create after re-enable = %d %s, want 403", rec.Code, rec.Body.String())
	}
}
