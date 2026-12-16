// Command server runs the Henan Mahjong web game: HTTP API, WebSocket gateway
// and the embedded React frontend in a single process.
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"mahjong/internal/admin"
	"mahjong/internal/room"
	"mahjong/internal/server"
	"mahjong/internal/store"
)

func envOr(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

func durationEnv(key string, def time.Duration) time.Duration {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return def
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d < 0 {
		log.Printf("warning: invalid duration %s=%q, using default %s", key, raw, def)
		return def
	}
	return d
}

func loadConfig() (room.Config, string, string) {
	cfg := room.DefaultConfig()
	cfg.TurnTimeout = durationEnv("TURN_TIMEOUT", cfg.TurnTimeout)
	cfg.BotTurnTimeout = durationEnv("BOT_TURN_TIMEOUT", cfg.BotTurnTimeout)
	cfg.ResponseTimeout = durationEnv("RESPONSE_TIMEOUT", cfg.ResponseTimeout)
	cfg.TakeoverAfter = durationEnv("TAKEOVER_TIMEOUT", cfg.TakeoverAfter)
	cfg.CleanupAfter = durationEnv("CLEANUP_TIMEOUT", cfg.CleanupAfter)
	cfg.BotDelayMin = durationEnv("BOT_DELAY_MIN", cfg.BotDelayMin)
	cfg.BotDelayMax = durationEnv("BOT_DELAY_MAX", cfg.BotDelayMax)
	cfg.ResultDelay = durationEnv("RESULT_DELAY", cfg.ResultDelay)
	cfg.DealDelay = durationEnv("DEAL_DELAY", cfg.DealDelay)
	cfg.PhraseCooldown = durationEnv("PHRASE_COOLDOWN", cfg.PhraseCooldown)
	// Optional deterministic seed for reproducible local debugging/E2E runs.
	if raw := strings.TrimSpace(os.Getenv("MAHJONG_SEED")); raw != "" {
		if v, err := strconv.ParseInt(raw, 10, 64); err == nil {
			cfg.Seed = v
		} else {
			log.Printf("warning: invalid MAHJONG_SEED=%q ignored", raw)
		}
	}

	addr := envOr("ADDR", ":8080")
	dataDir := envOr("DATA_DIR", "./data")
	dbPath := envOr("DB_PATH", filepath.Join(dataDir, "mahjong.db"))
	return cfg, addr, dbPath
}

func main() {
	log.SetFlags(log.LstdFlags | log.LUTC)
	cfg, addr, dbPath := loadConfig()

	st, err := store.Open(dbPath)
	if err != nil {
		log.Fatalf("open sqlite %s: %v", dbPath, err)
	}
	defer func() { _ = st.Close() }()

	manager := room.NewManager(cfg, st)
	adminStore, err := admin.NewStore(st.DB())
	if err != nil {
		log.Fatalf("init admin store: %v", err)
	}
	adminStore.MarkAllActiveRoomsClosedOnBoot()
	manager.SetObserver(adminStore)

	adminHandler := admin.NewHandler(admin.Config{
		Username:           envOr("ADMIN_USERNAME", "admin"),
		PasswordHash:       strings.TrimSpace(os.Getenv("ADMIN_PASSWORD_HASH")),
		SessionSecret:      strings.TrimSpace(os.Getenv("ADMIN_SESSION_SECRET")),
		CFAccessTeamDomain: strings.TrimSpace(os.Getenv("CF_ACCESS_TEAM_DOMAIN")),
		CFAccessAUD:        strings.TrimSpace(os.Getenv("CF_ACCESS_AUD")),
		Defaults:           cfg.DefaultsJSON(),
	}, adminStore, manager, st)

	var turnstileHosts []string
	for _, h := range strings.Split(envOr("TURNSTILE_HOSTNAMES", ""), ",") {
		if h = strings.TrimSpace(h); h != "" {
			turnstileHosts = append(turnstileHosts, h)
		}
	}

	allowedOrigins := []string{}
	for _, o := range strings.Split(envOr("ALLOWED_ORIGINS", ""), ",") {
		if o = strings.TrimSpace(o); o != "" {
			allowedOrigins = append(allowedOrigins, o)
		}
	}
	srv := server.New(manager, st, server.Config{
		AllowedOrigins: allowedOrigins,
		AdminStore:     adminStore,
		AdminHandler:   adminHandler,
		Turnstile: server.TurnstileConfig{
			SiteKey:   strings.TrimSpace(os.Getenv("TURNSTILE_SITE_KEY")),
			Secret:    strings.TrimSpace(os.Getenv("TURNSTILE_SECRET")),
			Hostnames: turnstileHosts,
		},
		CreateRoomLimiter: server.NewIPRateLimiter(12, 5*time.Minute),
	})

	httpServer := &http.Server{
		Addr:              addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("小艳麻将 server listening on %s (db=%s)", addr, dbPath)
		errCh <- httpServer.ListenAndServe()
	}()

	stop := make(chan os.Signal, 2)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	select {
	case sig := <-stop:
		log.Printf("received signal %s, shutting down", sig)
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("http server error: %v", err)
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(ctx)
	// Close WebSocket clients and stop room actors after HTTP shutdown begins.
	manager.Shutdown()
	_ = st.Close()
	log.Printf("shutdown complete")
}
