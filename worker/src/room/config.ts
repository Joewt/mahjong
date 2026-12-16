// Room timing configuration, duration parsing, room code and identity token helpers.

/** Hints Cloudflare Durable Objects to place new room and registry instances in Asia-Pacific. */
export const DO_LOCATION_HINT = { locationHint: 'apac' } as const;

export interface RoomConfig {
  turnTimeoutMs: number;
  botTurnTimeoutMs: number;
  responseTimeoutMs: number;
  takeoverAfterMs: number;
  cleanupAfterMs: number;
  botDelayMinMs: number;
  botDelayMaxMs: number;
  resultDelayMs: number;
  dealDelayMs: number;
  phraseCooldownMs: number;
  seed: number;
}

export function defaultRoomConfig(): RoomConfig {
  return {
    turnTimeoutMs: 60_000,
    botTurnTimeoutMs: 10_000,
    responseTimeoutMs: 15_000,
    takeoverAfterMs: 120_000,
    cleanupAfterMs: 30 * 60_000,
    botDelayMinMs: 600,
    botDelayMaxMs: 1_500,
    resultDelayMs: 1_500,
    dealDelayMs: 1_200,
    phraseCooldownMs: 2_000,
    seed: 0,
  };
}

export function normalizeRoomConfig(cfg: Partial<RoomConfig> = {}): RoomConfig {
  const base = { ...defaultRoomConfig(), ...cfg };
  base.turnTimeoutMs = Math.max(0, base.turnTimeoutMs);
  base.botTurnTimeoutMs = Math.max(0, base.botTurnTimeoutMs);
  base.responseTimeoutMs = Math.max(0, base.responseTimeoutMs);
  base.takeoverAfterMs = Math.max(0, base.takeoverAfterMs);
  base.cleanupAfterMs = Math.max(0, base.cleanupAfterMs);
  base.botDelayMinMs = Math.max(0, base.botDelayMinMs);
  base.botDelayMaxMs = Math.max(base.botDelayMinMs, base.botDelayMaxMs);
  base.resultDelayMs = Math.max(0, base.resultDelayMs);
  base.dealDelayMs = Math.max(0, base.dealDelayMs);
  base.phraseCooldownMs = Math.max(0, base.phraseCooldownMs);
  return base;
}

/**
 * Parses Go-style duration strings such as "30s", "600ms", "30m", "1h30m",
 * or plain milliseconds as an integer string. Returns fallback on invalid input.
 */
export function parseDurationMs(raw: string | undefined, fallbackMs: number): number {
  if (!raw) return fallbackMs;
  const s = raw.trim();
  if (!s) return fallbackMs;
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? n : fallbackMs;
  }
  const re = /(\d+(?:\.\d+)?)(ms|s|m|h)/g;
  let total = 0;
  let consumed = 0;
  for (const m of s.matchAll(re)) {
    if (m.index !== consumed) return fallbackMs;
    const val = Number(m[1]);
    const unit = m[2];
    if (!Number.isFinite(val) || val < 0) return fallbackMs;
    if (unit === 'ms') total += val;
    else if (unit === 's') total += val * 1000;
    else if (unit === 'm') total += val * 60_000;
    else if (unit === 'h') total += val * 3_600_000;
    consumed += m[0].length;
  }
  return consumed === s.length ? Math.round(total) : fallbackMs;
}

export function configFromEnv(env: Record<string, unknown>): RoomConfig {
  const str = (key: string): string | undefined => {
    const v = env[key];
    return typeof v === 'string' ? v : undefined;
  };
  const def = defaultRoomConfig();
  const rawSeed = str('MAHJONG_SEED')?.trim();
  const parsedSeed = rawSeed && /^-?\d+$/.test(rawSeed) ? Number(rawSeed) : 0;
  return normalizeRoomConfig({
    turnTimeoutMs: parseDurationMs(str('TURN_TIMEOUT'), def.turnTimeoutMs),
    botTurnTimeoutMs: parseDurationMs(str('BOT_TURN_TIMEOUT'), def.botTurnTimeoutMs),
    responseTimeoutMs: parseDurationMs(str('RESPONSE_TIMEOUT'), def.responseTimeoutMs),
    takeoverAfterMs: parseDurationMs(str('TAKEOVER_TIMEOUT'), def.takeoverAfterMs),
    cleanupAfterMs: parseDurationMs(str('CLEANUP_TIMEOUT'), def.cleanupAfterMs),
    botDelayMinMs: parseDurationMs(str('BOT_DELAY_MIN'), def.botDelayMinMs),
    botDelayMaxMs: parseDurationMs(str('BOT_DELAY_MAX'), def.botDelayMaxMs),
    resultDelayMs: parseDurationMs(str('RESULT_DELAY'), def.resultDelayMs),
    dealDelayMs: parseDurationMs(str('DEAL_DELAY'), def.dealDelayMs),
    phraseCooldownMs: parseDurationMs(str('PHRASE_COOLDOWN'), def.phraseCooldownMs),
    seed: Number.isSafeInteger(parsedSeed) ? parsedSeed : 0,
  });
}

// Excludes easily confused characters 0, O, 1, I (exact match with Go CodeAlphabet).
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 6;

export function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

export function isValidCode(code: string): boolean {
  if (code.length !== CODE_LENGTH) return false;
  for (let i = 0; i < code.length; i++) {
    if (!CODE_ALPHABET.includes(code[i]!)) return false;
  }
  return true;
}

export function generateRoomCode(): string {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    // 256 is a multiple of 32, so % 32 is unbiased.
    out += CODE_ALPHABET[bytes[i]! % 32]!;
  }
  return out;
}

export function isValidToken(tok: string | undefined): tok is string {
  if (!tok) return false;
  if (tok.length < 16 || tok.length > 128) return false;
  for (let i = 0; i < tok.length; i++) {
    const c = tok.charCodeAt(i);
    const ok =
      (c >= 97 && c <= 122) || // a-z
      (c >= 65 && c <= 90) || // A-Z
      (c >= 48 && c <= 57) || // 0-9
      c === 45 || // -
      c === 95; // _
    if (!ok) return false;
  }
  return true;
}

export function generateToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(hash);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}
