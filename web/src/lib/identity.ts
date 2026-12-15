// Browser-local identity. There are no accounts: the server issues an opaque
// identity token which we keep in localStorage for reconnects and history.

const TOKEN_KEY = 'mahjong.identity.token';
const LAST_NAME_KEY = 'mahjong.identity.lastName';
const RECENT_ROOMS_KEY = 'mahjong.recentRooms';

export interface RecentRoom {
  code: string;
  lastSeenAt: number;
  name?: string;
}

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable (private mode / disabled). The in-memory
    // store keeps working, only reload persistence is lost.
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

// Server tokens are 32-char base64url strings generated from 24 random bytes.
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

export function getToken(): string | null {
  const tok = safeGet(TOKEN_KEY);
  if (!tok || !TOKEN_RE.test(tok)) return null;
  return tok;
}

export function setToken(token: string): void {
  if (TOKEN_RE.test(token)) safeSet(TOKEN_KEY, token);
}

export function clearToken(): void {
  safeRemove(TOKEN_KEY);
}

export function getLastName(): string {
  return safeGet(LAST_NAME_KEY) ?? '';
}

export function setLastName(name: string): void {
  const trimmed = name.trim();
  if (trimmed) safeSet(LAST_NAME_KEY, trimmed);
}

export function getRecentRooms(): RecentRoom[] {
  const raw = safeGet(RECENT_ROOMS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (r): r is RecentRoom =>
          r && typeof r.code === 'string' && r.code.length === 6 && typeof r.lastSeenAt === 'number',
      )
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .slice(0, 8);
  } catch {
    return [];
  }
}

export function addRecentRoom(code: string, name?: string): RecentRoom[] {
  const upper = code.toUpperCase();
  const existing = getRecentRooms().filter((r) => r.code !== upper);
  const next: RecentRoom[] = [
    { code: upper, lastSeenAt: Date.now(), ...(name ? { name } : {}) },
    ...existing,
  ].slice(0, 8);
  safeSet(RECENT_ROOMS_KEY, JSON.stringify(next));
  return next;
}

export function removeRecentRoom(code: string): RecentRoom[] {
  const upper = code.toUpperCase();
  const next = getRecentRooms().filter((r) => r.code !== upper);
  safeSet(RECENT_ROOMS_KEY, JSON.stringify(next));
  return next;
}
