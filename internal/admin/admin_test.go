package admin

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"mahjong/internal/room"
	"mahjong/internal/store"
)

func TestPasswordAndSessionAuth(t *testing.T) {
	hash, err := HashPassword("StrongPass!123", 10_000)
	if err != nil {
		t.Fatalf("HashPassword: %v", err)
	}
	if !VerifyPassword("StrongPass!123", hash) {
		t.Fatal("VerifyPassword should succeed for matching password")
	}
	if VerifyPassword("WrongPass", hash) {
		t.Fatal("VerifyPassword should reject wrong password")
	}

	now := time.Unix(1_700_000_000, 0)
	tok, err := SignSessionToken(SessionPayload{
		Sub:   "admin",
		Iat:   now.Unix(),
		Exp:   now.Unix() + 3600,
		Epoch: 2,
	}, "super-secret-key")
	if err != nil {
		t.Fatalf("SignSessionToken: %v", err)
	}

	got, ok := VerifySessionToken(tok, "super-secret-key", 2, now.Add(10*time.Second))
	if !ok || got.Sub != "admin" {
		t.Fatalf("VerifySessionToken failed: ok=%v got=%+v", ok, got)
	}
	if _, ok := VerifySessionToken(tok, "super-secret-key", 3, now.Add(10*time.Second)); ok {
		t.Fatal("VerifySessionToken must reject bumped epoch")
	}
	if _, ok := VerifySessionToken(tok, "wrong-secret", 2, now.Add(10*time.Second)); ok {
		t.Fatal("VerifySessionToken must reject wrong secret")
	}
}

func TestAccessJWTVerification(t *testing.T) {
	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("rsa.GenerateKey: %v", err)
	}
	jwksJSON, _ := json.Marshal(jwksPayload{
		Keys: []jwkKey{{
			Kty: "RSA",
			Kid: "kid-1",
			N:   base64.RawURLEncoding.EncodeToString(priv.PublicKey.N.Bytes()),
			E:   base64.RawURLEncoding.EncodeToString(big.NewInt(int64(priv.PublicKey.E)).Bytes()),
		}},
	})

	now := time.Unix(1_700_000_000, 0)
	verifier := &AccessVerifier{
		TeamDomain: "https://example.cloudflareaccess.com",
		AUD:        "aud-123",
		FetchJWKS:  func(string) ([]byte, error) { return jwksJSON, nil },
		Now:        func() time.Time { return now },
	}

	hdr, _ := json.Marshal(map[string]string{"alg": "RS256", "kid": "kid-1"})
	pay, _ := json.Marshal(map[string]any{
		"iss":   "https://example.cloudflareaccess.com",
		"aud":   []string{"aud-123"},
		"exp":   now.Unix() + 600,
		"email": "joe@example.com",
		"sub":   "user-1",
	})
	signingInput := base64.RawURLEncoding.EncodeToString(hdr) + "." + base64.RawURLEncoding.EncodeToString(pay)
	sum := sha256.Sum256([]byte(signingInput))
	sig, err := rsa.SignPKCS1v15(rand.Reader, priv, crypto.SHA256, sum[:])
	if err != nil {
		t.Fatalf("rsa.SignPKCS1v15: %v", err)
	}
	jwt := signingInput + "." + base64.RawURLEncoding.EncodeToString(sig)

	req := httptest.NewRequest(http.MethodGet, "/admin/api/auth/me", nil)
	if res := verifier.Verify(req); res.OK || res.Reason != "missing_jwt" {
		t.Fatalf("missing jwt got %+v", res)
	}

	req.Header.Set("Cf-Access-Jwt-Assertion", jwt)
	res := verifier.Verify(req)
	if !res.OK || res.Email != "joe@example.com" {
		t.Fatalf("valid jwt got %+v", res)
	}
}

func TestAdminHandlerLoginRoomsAndSettings(t *testing.T) {
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer st.Close()

	admSt, err := NewStore(st.DB())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}

	cfg := room.TestConfig()
	mgr := room.NewManager(cfg, st)
	mgr.SetObserver(admSt)
	defer mgr.Shutdown()

	pwHash, err := HashPassword("SecretPass123!", 10_000)
	if err != nil {
		t.Fatalf("HashPassword: %v", err)
	}

	h := NewHandler(Config{
		Username:      "admin",
		PasswordHash:  pwHash,
		SessionSecret: "session-secret-test",
		Defaults:      cfg.DefaultsJSON(),
	}, admSt, mgr, st)

	// Login fails with wrong password, succeeds with right password
	badReq := httptest.NewRequest(http.MethodPost, "/admin/api/auth/login", strings.NewReader(`{"username":"admin","password":"wrong"}`))
	badRec := httptest.NewRecorder()
	h.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusUnauthorized {
		t.Fatalf("bad login status = %d", badRec.Code)
	}

	okReq := httptest.NewRequest(http.MethodPost, "/admin/api/auth/login", strings.NewReader(`{"username":"admin","password":"SecretPass123!"}`))
	okRec := httptest.NewRecorder()
	h.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusOK {
		t.Fatalf("ok login status = %d body=%s", okRec.Code, okRec.Body.String())
	}
	cookies := okRec.Result().Cookies()
	if len(cookies) == 0 {
		t.Fatal("expected session cookie on login")
	}

	// Create a room and inspect it via admin API
	code, _, _, err := mgr.CreateRoom("房主A", "")
	if err != nil {
		t.Fatalf("CreateRoom: %v", err)
	}

	inspectReq := httptest.NewRequest(http.MethodGet, "/admin/api/rooms/"+code, nil)
	inspectReq.AddCookie(cookies[0])
	inspectRec := httptest.NewRecorder()
	h.ServeHTTP(inspectRec, inspectReq)
	if inspectRec.Code != http.StatusOK || !strings.Contains(inspectRec.Body.String(), `"exists":true`) {
		t.Fatalf("inspect = %d %s", inspectRec.Code, inspectRec.Body.String())
	}

	// Update settings with invalid bot timing vs valid timing
	badSettingsReq := httptest.NewRequest(http.MethodPut, "/admin/api/settings", strings.NewReader(`{"timing":{"botDelayMinMs":5000,"botDelayMaxMs":1000}}`))
	badSettingsReq.AddCookie(cookies[0])
	badSettingsRec := httptest.NewRecorder()
	h.ServeHTTP(badSettingsRec, badSettingsReq)
	if badSettingsRec.Code != http.StatusBadRequest {
		t.Fatalf("invalid timing status = %d", badSettingsRec.Code)
	}

	if !admSt.GetSystemSettings().TurnstileEnabled {
		t.Fatal("turnstileEnabled should default to true")
	}

	goodSettingsReq := httptest.NewRequest(http.MethodPut, "/admin/api/settings", strings.NewReader(`{"announcement":"欢迎来到香港直连桌","announcementEnabled":true,"turnstileEnabled":false}`))
	goodSettingsReq.AddCookie(cookies[0])
	goodSettingsRec := httptest.NewRecorder()
	h.ServeHTTP(goodSettingsRec, goodSettingsReq)
	if goodSettingsRec.Code != http.StatusOK {
		t.Fatalf("save settings status = %d %s", goodSettingsRec.Code, goodSettingsRec.Body.String())
	}
	if !strings.Contains(goodSettingsRec.Body.String(), `"turnstileEnabled":false`) {
		t.Fatalf("save settings response missing turnstileEnabled=false: %s", goodSettingsRec.Body.String())
	}
	if !admSt.GetSystemSettings().AnnouncementEnabled || admSt.GetSystemSettings().TurnstileEnabled {
		t.Fatalf("settings after save = %+v, want announcement enabled and turnstile disabled", admSt.GetSystemSettings())
	}

	// Reset restores Turnstile to its safe default (enabled).
	resetReq := httptest.NewRequest(http.MethodPost, "/admin/api/settings/reset", nil)
	resetReq.AddCookie(cookies[0])
	resetRec := httptest.NewRecorder()
	h.ServeHTTP(resetRec, resetReq)
	if resetRec.Code != http.StatusOK {
		t.Fatalf("reset settings status = %d %s", resetRec.Code, resetRec.Body.String())
	}
	if !admSt.GetSystemSettings().TurnstileEnabled {
		t.Fatal("reset should re-enable turnstileEnabled")
	}
}

func TestLegacyStoredSettingsDefaultTurnstileEnabled(t *testing.T) {
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	admSt, err := NewStore(st.DB())
	if err != nil {
		t.Fatal(err)
	}
	// Simulate a row written before turnstileEnabled existed.
	legacy := `{"announcement":"旧公告","announcementEnabled":true,"maintenanceMode":false,"maintenanceMessage":"维护中","timing":{}}`
	if _, err := st.DB().Exec(`INSERT INTO system_config(id, config_json, updated_at) VALUES(1, ?, '2026-01-01T00:00:00Z')`, legacy); err != nil {
		t.Fatal(err)
	}
	admSt.InvalidateSettingsCache()
	got := admSt.GetSystemSettings()
	if !got.TurnstileEnabled {
		t.Fatal("legacy settings without turnstileEnabled must inherit the enabled default")
	}
	if got.Announcement != "旧公告" || !got.AnnouncementEnabled {
		t.Fatalf("legacy announcement fields lost: %+v", got)
	}
}
