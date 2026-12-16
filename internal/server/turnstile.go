package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const defaultTurnstileEndpoint = "https://challenges.cloudflare.com/turnstile/v0/siteverify"

// TurnstileConfig configures server-side Cloudflare Turnstile verification.
type TurnstileConfig struct {
	SiteKey   string
	Secret    string
	Hostnames []string
	Endpoint  string       // defaults to Cloudflare siteverify URL; overridable in tests
	Client    *http.Client // optional custom HTTP client
}

type siteverifyPayload struct {
	Success    bool     `json:"success"`
	Action     string   `json:"action"`
	Hostname   string   `json:"hostname"`
	ErrorCodes []string `json:"error-codes"`
}

// VerifyTurnstileToken verifies a browser Turnstile token fail-closed.
// When both SiteKey and Secret are empty (e.g. local dev / tests), verification is bypassed.
func VerifyTurnstileToken(
	ctx context.Context,
	token string,
	clientIP string,
	expectedAction string,
	cfg TurnstileConfig,
) (bool, string) {
	siteKey := strings.TrimSpace(cfg.SiteKey)
	secret := strings.TrimSpace(cfg.Secret)
	if siteKey == "" && secret == "" {
		return true, "bypassed"
	}
	if secret == "" {
		return false, "missing_turnstile_secret"
	}

	allowedHosts := make(map[string]struct{}, len(cfg.Hostnames))
	for _, h := range cfg.Hostnames {
		if norm := strings.ToLower(strings.TrimSpace(h)); norm != "" {
			allowedHosts[norm] = struct{}{}
		}
	}
	if len(allowedHosts) == 0 {
		return false, "missing_turnstile_hostnames"
	}

	if token == "" || len(token) > 2048 {
		return false, "invalid_token_format"
	}

	form := url.Values{}
	form.Set("secret", secret)
	form.Set("response", token)
	if ip := strings.TrimSpace(clientIP); ip != "" {
		form.Set("remoteip", ip)
	}

	endpoint := strings.TrimSpace(cfg.Endpoint)
	if endpoint == "" {
		endpoint = defaultTurnstileEndpoint
	}
	client := cfg.Client
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}

	reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return false, "siteverify_request_error"
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	res, err := client.Do(req)
	if err != nil {
		return false, "siteverify_network_error"
	}
	defer res.Body.Close()

	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return false, "siteverify_http_error"
	}

	var payload siteverifyPayload
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil {
		return false, "siteverify_decode_error"
	}
	if !payload.Success {
		if len(payload.ErrorCodes) > 0 {
			return false, "siteverify_rejected:" + strings.Join(payload.ErrorCodes, ",")
		}
		return false, "siteverify_rejected"
	}
	if payload.Action != expectedAction {
		return false, "action_mismatch"
	}
	if _, ok := allowedHosts[strings.ToLower(strings.TrimSpace(payload.Hostname))]; !ok {
		return false, "hostname_mismatch"
	}
	return true, "ok"
}

// IPRateLimiter enforces a simple sliding-window request limit per client IP.
type IPRateLimiter struct {
	mu     sync.Mutex
	max    int
	window time.Duration
	hits   map[string][]time.Time
	nowFn  func() time.Time
}

// NewIPRateLimiter constructs a sliding-window IP limiter.
func NewIPRateLimiter(max int, window time.Duration) *IPRateLimiter {
	return &IPRateLimiter{
		max:    max,
		window: window,
		hits:   make(map[string][]time.Time),
		nowFn:  time.Now,
	}
}

// Allow reports whether ip is within quota, recording the hit when allowed.
func (l *IPRateLimiter) Allow(ip string) (bool, int) {
	if l == nil || l.max <= 0 || l.window <= 0 {
		return true, 0
	}
	now := l.nowFn()
	cutoff := now.Add(-l.window)

	l.mu.Lock()
	defer l.mu.Unlock()

	if len(l.hits) > 2048 {
		for k, times := range l.hits {
			kept := times[:0]
			for _, ts := range times {
				if ts.After(cutoff) {
					kept = append(kept, ts)
				}
			}
			if len(kept) == 0 {
				delete(l.hits, k)
			} else {
				l.hits[k] = kept
			}
		}
	}

	cur := l.hits[ip]
	kept := cur[:0]
	for _, ts := range cur {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	if len(kept) >= l.max {
		l.hits[ip] = kept
		waitSec := int(kept[0].Add(l.window).Sub(now).Seconds()) + 1
		if waitSec < 1 {
			waitSec = 1
		}
		return false, waitSec
	}
	kept = append(kept, now)
	l.hits[ip] = kept
	return true, 0
}
