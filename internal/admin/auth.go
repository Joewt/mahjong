package admin

import (
	"crypto"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	SessionCookieName = "mahjong_admin_session"
	SessionTTLSec     = 8 * 60 * 60
	jwksCacheTTL      = 10 * time.Minute
	clockSkew         = 30 * time.Second
)

// SessionPayload represents an authenticated second-layer admin session token.
type SessionPayload struct {
	Sub   string `json:"sub"`
	Iat   int64  `json:"iat"`
	Exp   int64  `json:"exp"`
	Epoch int64  `json:"epoch"`
}

// AccessCheckResult describes Cloudflare Zero Trust Access verification output.
type AccessCheckResult struct {
	OK     bool
	Mode   string // "cloudflare-access" | "dev-bypass"
	Email  string
	Sub    string
	Reason string
}

// HashPassword produces a Worker-compatible PBKDF2-SHA256 password hash string.
func HashPassword(password string, iterations int) (string, error) {
	if iterations <= 0 {
		iterations = 100_000
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	dk, err := pbkdf2.Key(sha256.New, password, salt, iterations, 32)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf(
		"pbkdf2_sha256$%d$%s$%s",
		iterations,
		base64.RawURLEncoding.EncodeToString(salt),
		base64.RawURLEncoding.EncodeToString(dk),
	), nil
}

// VerifyPassword verifies a plaintext password against a stored pbkdf2_sha256 hash.
func VerifyPassword(password, stored string) bool {
	if password == "" || stored == "" {
		return false
	}
	parts := strings.Split(stored, "$")
	if len(parts) != 4 || parts[0] != "pbkdf2_sha256" {
		return false
	}
	iterations, err := strconv.Atoi(parts[1])
	if err != nil || iterations < 10_000 || iterations > 1_000_000 {
		return false
	}
	salt, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || len(salt) < 8 {
		return false
	}
	expected, err := base64.RawURLEncoding.DecodeString(parts[3])
	if err != nil || len(expected) != 32 {
		return false
	}
	derived, err := pbkdf2.Key(sha256.New, password, salt, iterations, 32)
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(derived, expected) == 1
}

// SignSessionToken signs payload with HMAC-SHA256 using secret.
func SignSessionToken(payload SessionPayload, secret string) (string, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	body := base64.RawURLEncoding.EncodeToString(raw)
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write([]byte(body))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return body + "." + sig, nil
}

// VerifySessionToken validates signature, expiration, and session epoch.
func VerifySessionToken(token, secret string, expectedEpoch int64, now time.Time) (*SessionPayload, bool) {
	if token == "" || secret == "" {
		return nil, false
	}
	dot := strings.IndexByte(token, '.')
	if dot <= 0 || dot >= len(token)-1 {
		return nil, false
	}
	body := token[:dot]
	sigB64 := token[dot+1:]
	sig, err := base64.RawURLEncoding.DecodeString(sigB64)
	if err != nil {
		return nil, false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write([]byte(body))
	expectedSig := mac.Sum(nil)
	if subtle.ConstantTimeCompare(sig, expectedSig) != 1 {
		return nil, false
	}
	rawJSON, err := base64.RawURLEncoding.DecodeString(body)
	if err != nil {
		return nil, false
	}
	var payload SessionPayload
	if err := json.Unmarshal(rawJSON, &payload); err != nil {
		return nil, false
	}
	if payload.Sub == "" || payload.Exp <= now.Unix() || payload.Epoch != expectedEpoch {
		return nil, false
	}
	return &payload, true
}

// BuildSessionCookie builds a Strict HttpOnly session cookie scoped to /admin/api.
func BuildSessionCookie(token string, maxAgeSec int, secure bool) *http.Cookie {
	if maxAgeSec < 0 {
		maxAgeSec = 0
	}
	return &http.Cookie{
		Name:     SessionCookieName,
		Value:    token,
		Path:     "/admin/api",
		MaxAge:   maxAgeSec,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteStrictMode,
	}
}

// TimingSafeEqualStr performs constant-time equality comparison for strings.
func TimingSafeEqualStr(a, b string) bool {
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

type jwkKey struct {
	Kty string `json:"kty"`
	Kid string `json:"kid"`
	N   string `json:"n"`
	E   string `json:"e"`
}

type jwksPayload struct {
	Keys []jwkKey `json:"keys"`
}

type cachedJWKS struct {
	fetchedAt time.Time
	keysByKid map[string]*rsa.PublicKey
}

// JWKSFetcher fetches Cloudflare Access public JWKS from certsURL.
type JWKSFetcher func(certsURL string) ([]byte, error)

// AccessVerifier verifies Cloudflare Zero Trust Access JWT assertions (RS256).
type AccessVerifier struct {
	TeamDomain string
	AUD        string
	FetchJWKS  JWKSFetcher
	Now        func() time.Time

	mu    sync.Mutex
	cache *cachedJWKS
}

func defaultJWKSFetcher(certsURL string) ([]byte, error) {
	client := &http.Client{Timeout: 8 * time.Second}
	req, err := http.NewRequest(http.MethodGet, certsURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("jwks http %d", resp.StatusCode)
	}
	var payload jwksPayload
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}
	return json.Marshal(payload)
}

func parseRSAPublicKey(k jwkKey) (*rsa.PublicKey, error) {
	if k.Kty != "RSA" || k.Kid == "" || k.N == "" || k.E == "" {
		return nil, errors.New("unsupported jwk")
	}
	nBytes, err := base64.RawURLEncoding.DecodeString(k.N)
	if err != nil {
		return nil, err
	}
	eBytes, err := base64.RawURLEncoding.DecodeString(k.E)
	if err != nil {
		return nil, err
	}
	eInt := 0
	for _, b := range eBytes {
		eInt = (eInt << 8) | int(b)
	}
	if eInt <= 0 {
		return nil, errors.New("invalid rsa exponent")
	}
	return &rsa.PublicKey{
		N: new(big.Int).SetBytes(nBytes),
		E: eInt,
	}, nil
}

func (v *AccessVerifier) resolveKey(teamDomain, kid string, now time.Time) (*rsa.PublicKey, error) {
	v.mu.Lock()
	c := v.cache
	if c != nil && now.Sub(c.fetchedAt) < jwksCacheTTL {
		if pub, ok := c.keysByKid[kid]; ok {
			v.mu.Unlock()
			return pub, nil
		}
	}
	v.mu.Unlock()

	fetcher := v.FetchJWKS
	if fetcher == nil {
		fetcher = defaultJWKSFetcher
	}
	raw, err := fetcher(teamDomain + "/cdn-cgi/access/certs")
	if err != nil {
		return nil, err
	}
	var jwks jwksPayload
	if err := json.Unmarshal(raw, &jwks); err != nil {
		return nil, err
	}
	byKid := make(map[string]*rsa.PublicKey, len(jwks.Keys))
	for _, k := range jwks.Keys {
		pub, perr := parseRSAPublicKey(k)
		if perr == nil {
			byKid[k.Kid] = pub
		}
	}

	v.mu.Lock()
	v.cache = &cachedJWKS{fetchedAt: now, keysByKid: byKid}
	v.mu.Unlock()
	return byKid[kid], nil
}

// Verify checks Cf-Access-Jwt-Assertion; when AUD is empty it allows local dev bypass.
func (v *AccessVerifier) Verify(r *http.Request) AccessCheckResult {
	aud := strings.TrimSpace(v.AUD)
	teamDomain := strings.TrimRight(strings.TrimSpace(v.TeamDomain), "/")
	if aud == "" {
		return AccessCheckResult{
			OK:    true,
			Mode:  "dev-bypass",
			Email: "local-dev@localhost",
			Sub:   "local-dev",
		}
	}
	if teamDomain == "" {
		return AccessCheckResult{OK: false, Reason: "missing_team_domain"}
	}
	token := strings.TrimSpace(r.Header.Get("Cf-Access-Jwt-Assertion"))
	if token == "" {
		return AccessCheckResult{OK: false, Reason: "missing_jwt"}
	}

	segs := strings.Split(token, ".")
	if len(segs) != 3 {
		return AccessCheckResult{OK: false, Reason: "malformed_jwt"}
	}
	headerBytes, err := base64.RawURLEncoding.DecodeString(segs[0])
	if err != nil {
		return AccessCheckResult{OK: false, Reason: "invalid_json"}
	}
	payloadBytes, err := base64.RawURLEncoding.DecodeString(segs[1])
	if err != nil {
		return AccessCheckResult{OK: false, Reason: "invalid_json"}
	}

	var hdr struct {
		Alg string `json:"alg"`
		Kid string `json:"kid"`
	}
	if err := json.Unmarshal(headerBytes, &hdr); err != nil {
		return AccessCheckResult{OK: false, Reason: "invalid_json"}
	}
	if hdr.Alg != "RS256" || hdr.Kid == "" {
		return AccessCheckResult{OK: false, Reason: "unsupported_alg"}
	}

	var claims struct {
		Iss   string          `json:"iss"`
		Aud   json.RawMessage `json:"aud"`
		Exp   *int64          `json:"exp"`
		Nbf   *int64          `json:"nbf"`
		Email string          `json:"email"`
		Sub   string          `json:"sub"`
	}
	if err := json.Unmarshal(payloadBytes, &claims); err != nil {
		return AccessCheckResult{OK: false, Reason: "invalid_json"}
	}
	if strings.TrimRight(claims.Iss, "/") != teamDomain {
		return AccessCheckResult{OK: false, Reason: "invalid_issuer"}
	}

	var audMatched bool
	var singleAud string
	if json.Unmarshal(claims.Aud, &singleAud) == nil {
		audMatched = singleAud == aud
	} else {
		var manyAud []string
		if json.Unmarshal(claims.Aud, &manyAud) == nil {
			for _, candidate := range manyAud {
				if candidate == aud {
					audMatched = true
					break
				}
			}
		}
	}
	if !audMatched {
		return AccessCheckResult{OK: false, Reason: "invalid_audience"}
	}

	nowFn := v.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	now := nowFn()
	nowSec := now.Unix()
	if claims.Exp == nil || nowSec >= *claims.Exp+int64(clockSkew.Seconds()) {
		return AccessCheckResult{OK: false, Reason: "expired"}
	}
	if claims.Nbf != nil && nowSec+int64(clockSkew.Seconds()) < *claims.Nbf {
		return AccessCheckResult{OK: false, Reason: "not_yet_valid"}
	}

	pub, err := v.resolveKey(teamDomain, hdr.Kid, now)
	if err != nil {
		return AccessCheckResult{OK: false, Reason: "jwks_verification_error"}
	}
	if pub == nil {
		return AccessCheckResult{OK: false, Reason: "unknown_kid"}
	}
	sig, err := base64.RawURLEncoding.DecodeString(segs[2])
	if err != nil {
		return AccessCheckResult{OK: false, Reason: "invalid_signature"}
	}
	sum := sha256.Sum256([]byte(segs[0] + "." + segs[1]))
	if err := rsa.VerifyPKCS1v15(pub, crypto.SHA256, sum[:], sig); err != nil {
		return AccessCheckResult{OK: false, Reason: "invalid_signature"}
	}
	return AccessCheckResult{
		OK:    true,
		Mode:  "cloudflare-access",
		Email: claims.Email,
		Sub:   claims.Sub,
	}
}
