import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminSettings } from './AdminSettings';

const DEFAULTS = {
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
};

describe('AdminSettings Turnstile toggle', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    cleanup();
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it('shows the current switch value and saves it turned off via PUT /admin/api/settings', async () => {
    let current = {
      announcement: '',
      announcementEnabled: false,
      turnstileEnabled: true,
      maintenanceMode: false,
      maintenanceMessage: '系统维护中',
      timing: {},
    };
    let savedBody: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/admin/api/settings') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify({ settings: current, defaults: DEFAULTS }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/admin/api/settings') && init?.method === 'PUT') {
        savedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        current = { ...current, ...(savedBody as Partial<typeof current>) };
        return new Response(JSON.stringify({ settings: current, defaults: DEFAULTS }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ message: 'not found' }), { status: 404 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const onError = vi.fn();
    const onSuccess = vi.fn();
    render(<AdminSettings onError={onError} onSuccess={onSuccess} />);

    const toggle = (await screen.findByTestId('admin-turnstile-toggle')) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    expect(screen.getByText('创建房间时开启 Cloudflare 人机验证（Turnstile）')).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '保存并应用设置' }));

    await waitFor(() => expect(savedBody).not.toBeNull());
    const saved = savedBody as unknown as Record<string, unknown>;
    expect(saved.turnstileEnabled).toBe(false);
    expect(saved.maintenanceMode).toBe(false);
    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(onError).not.toHaveBeenCalled();
  });

  it('reflects a disabled switch loaded from the server', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          settings: {
            announcement: '',
            announcementEnabled: false,
            turnstileEnabled: false,
            maintenanceMode: false,
            maintenanceMessage: '系统维护中',
            timing: {},
          },
          defaults: DEFAULTS,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    globalThis.fetch = fetchMock as typeof fetch;
    render(<AdminSettings onError={vi.fn()} onSuccess={vi.fn()} />);
    const toggle = (await screen.findByTestId('admin-turnstile-toggle')) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
  });
});
