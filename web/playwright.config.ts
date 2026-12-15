import { defineConfig } from '@playwright/test';

// Starts the real Go server (serving the embedded production frontend) with
// millisecond-scale timers and a deterministic seed for reproducible E2E runs.
// Build the server binary and frontend first:
//   go build -o bin/mahjong ./cmd/server && pnpm --dir web build
export default defineConfig({
  testDir: './e2e',
  timeout: 180_000,
  expect: { timeout: 12_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:18090',
    channel: process.env.E2E_CHANNEL || 'chrome',
    headless: true,
    viewport: { width: 1440, height: 920 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command:
      'rm -rf .e2e-data && ADDR=127.0.0.1:18090 DATA_DIR=.e2e-data ' +
      'TURN_TIMEOUT=2200ms RESPONSE_TIMEOUT=1600ms BOT_DELAY_MIN=60ms BOT_DELAY_MAX=160ms ' +
      'RESULT_DELAY=1600ms DEAL_DELAY=100ms TAKEOVER_TIMEOUT=2500ms PHRASE_COOLDOWN=400ms ' +
      'CLEANUP_TIMEOUT=30m MAHJONG_SEED=20261215 ../bin/mahjong',
    url: 'http://127.0.0.1:18090/healthz',
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
