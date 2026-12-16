import { DO_LOCATION_HINT } from '../room/config';
import type { RoomEnv } from '../room/room_do';
import type { SystemSettings } from './registry_store';

const SETTINGS_CACHE_TTL_MS = 15_000;

let cachedSettings: { value: SystemSettings; expiresAt: number } | null = null;

/** Clears the per-isolate settings cache after admin updates or resets. */
export function invalidateSystemSettingsCache(): void {
  cachedSettings = null;
}

/**
 * Fetches global system settings with a short 15s in-isolate cache so
 * room creation and /api/public-config avoid repeated DO round-trips.
 */
export async function getCachedSystemSettings(env: RoomEnv): Promise<SystemSettings | null> {
  if (!env.ADMIN_REGISTRY) return null;
  const now = Date.now();
  if (cachedSettings && now < cachedSettings.expiresAt) {
    return cachedSettings.value;
  }
  try {
    const value = await env.ADMIN_REGISTRY.getByName('global', DO_LOCATION_HINT).getSystemSettings();
    cachedSettings = { value, expiresAt: now + SETTINGS_CACHE_TTL_MS };
    return value;
  } catch {
    return cachedSettings?.value ?? null;
  }
}
