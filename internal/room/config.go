// Package room implements the in-memory room/hall layer: seats, host rules,
// invite joins, bot filling, the single-round game loop with injectable
// timers, disconnect/reconnect and takeover, quick phrases and settlement.
//
// Every room is an actor goroutine with a command queue. All state changes —
// player actions, timeout callbacks, bot "thinking finished" callbacks,
// connects/disconnects and host operations — are serialised through that
// queue, eliminating locks around game state. Every broadcast carries a
// monotonically increasing version and every snapshot is projected per seat.
package room

import (
	"time"
)

// Config holds all tunable timings. Durations may be shortened to milliseconds
// in tests; production defaults are in DefaultConfig.
type Config struct {
	TurnTimeout     time.Duration // 30s to discard / self-draw / kong
	ResponseTimeout time.Duration // 15s to peng / direct kong / pass
	TakeoverAfter   time.Duration // 120s offline before a bot takes over
	CleanupAfter    time.Duration // 30m with no connected human before destruction
	BotDelayMin     time.Duration // minimum robot thinking delay (0.6s)
	BotDelayMax     time.Duration // maximum robot thinking delay (1.5s)
	ResultDelay     time.Duration // pause on round result before next round (1.5s)
	DealDelay       time.Duration // brief display after dealing before timer pressure (1.2s)
	PhraseCooldown  time.Duration // 2s per-player quick phrase cooldown
	// Seed, when non-zero, makes wall shuffles, dealer choice and bot delays
	// deterministic. Zero uses a crypto-seeded generator.
	Seed int64
	// Now is injectable for tests; nil means time.Now.
	Now func() time.Time
}

// DefaultConfig returns the confirmed production timings.
func DefaultConfig() Config {
	return Config{
		TurnTimeout:     30 * time.Second,
		ResponseTimeout: 15 * time.Second,
		TakeoverAfter:   120 * time.Second,
		CleanupAfter:    30 * time.Minute,
		BotDelayMin:     600 * time.Millisecond,
		BotDelayMax:     1500 * time.Millisecond,
		ResultDelay:     1500 * time.Millisecond,
		DealDelay:       1200 * time.Millisecond,
		PhraseCooldown:  2 * time.Second,
	}
}

// TestConfig returns a config with millisecond-scale timings for tests.
func TestConfig() Config {
	return Config{
		TurnTimeout:     40 * time.Millisecond,
		ResponseTimeout: 30 * time.Millisecond,
		TakeoverAfter:   80 * time.Millisecond,
		CleanupAfter:    150 * time.Millisecond,
		BotDelayMin:     1 * time.Millisecond,
		BotDelayMax:     3 * time.Millisecond,
		ResultDelay:     10 * time.Millisecond,
		DealDelay:       0,
		PhraseCooldown:  15 * time.Millisecond,
		Seed:            12345,
	}
}

func (c Config) norm() Config {
	if c.Now == nil {
		c.Now = time.Now
	}
	if c.BotDelayMax < c.BotDelayMin {
		c.BotDelayMax = c.BotDelayMin
	}
	if c.BotDelayMin < 0 {
		c.BotDelayMin = 0
	}
	if c.BotDelayMax < 0 {
		c.BotDelayMax = 0
	}
	if c.ResultDelay < 0 {
		c.ResultDelay = 0
	}
	if c.DealDelay < 0 {
		c.DealDelay = 0
	}
	if c.TakeoverAfter < 0 {
		c.TakeoverAfter = 0
	}
	if c.CleanupAfter < 0 {
		c.CleanupAfter = 0
	}
	if c.TurnTimeout < 0 {
		c.TurnTimeout = 0
	}
	if c.ResponseTimeout < 0 {
		c.ResponseTimeout = 0
	}
	if c.PhraseCooldown < 0 {
		c.PhraseCooldown = 0
	}
	return c
}
