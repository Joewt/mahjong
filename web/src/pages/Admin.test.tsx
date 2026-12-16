import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Admin from './Admin';

describe('Admin page', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = origFetch;
  });

  it('renders login form when Zero Trust passes but admin session is unauthenticated', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/admin/api/auth/me')) {
        return new Response(
          JSON.stringify({
            access: { mode: 'cloudflare-access', email: 'joe@example.com' },
            configured: true,
            authenticated: false,
            username: null,
            expiresAt: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    render(<Admin />);

    await waitFor(() => {
      expect(screen.getByText('管理员双重认证登录')).toBeTruthy();
    });
    expect(screen.getByText(/joe@example\.com/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '登录后台' })).toBeTruthy();
  });

  it('authenticates via login form and displays overview stats', async () => {
    let loggedIn = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/admin/api/auth/me')) {
        return new Response(
          JSON.stringify({
            access: { mode: 'cloudflare-access', email: 'joe@example.com' },
            configured: true,
            authenticated: loggedIn,
            username: loggedIn ? 'admin' : null,
            expiresAt: loggedIn ? Date.now() + 3600_000 : null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/admin/api/auth/login')) {
        loggedIn = true;
        return new Response(
          JSON.stringify({ ok: true, username: 'admin', expiresAt: Date.now() + 3600_000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/admin/api/overview')) {
        return new Response(
          JSON.stringify({
            stats: {
              activeRooms: 3,
              lobbyRooms: 1,
              playingRooms: 2,
              settledRooms: 0,
              closedRooms: 4,
              totalRooms: 7,
              todayRooms: 3,
              onlineHumans: 5,
              activeBots: 7,
              totalMatches: 4,
              finishedMatches: 2,
              totalRounds: 18,
              series7d: [{ date: '2026-12-16', rooms: 3, matches: 2 }],
              recentRooms: [],
              recentAudits: [],
              settings: {
                announcement: '',
                announcementEnabled: false,
                turnstileEnabled: true,
                maintenanceMode: false,
                maintenanceMessage: '',
                timing: {},
              },
            },
            defaults: {
              turnTimeoutMs: 60_000,
              botTurnTimeoutMs: 10_000,
              responseTimeoutMs: 15_000,
              takeoverAfterMs: 120_000,
              cleanupAfterMs: 1_800_000,
              botDelayMinMs: 600,
              botDelayMaxMs: 1500,
              resultDelayMs: 1500,
              dealDelayMs: 1200,
              phraseCooldownMs: 2000,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    render(<Admin />);

    await waitFor(() => {
      expect(screen.getByLabelText('管理员密码')).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText('管理员密码'), { target: { value: 'SecretPass123!' } });
    fireEvent.click(screen.getByRole('button', { name: '登录后台' }));

    await waitFor(() => {
      expect(screen.getByText('当前活跃房间')).toBeTruthy();
    });
    expect(screen.getByText('小艳麻将管理台')).toBeTruthy();
  });
});
