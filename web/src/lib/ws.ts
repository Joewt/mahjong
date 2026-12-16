// WebSocket client with exponential-backoff reconnect. Transport only: it
// knows how to open a socket, send the join frame on every (re)connect, parse
// JSON messages and report status transitions. Room semantics live in
// roomStore.

export type WSStatus = 'connecting' | 'awaiting' | 'reconnecting' | 'closed';

export interface WSHandlers {
  onMessage: (msg: unknown) => void;
  onStatus: (status: WSStatus) => void;
}

const BASE_RETRY_MS = 500;
const MAX_RETRY_MS = 8000;

export class ReconnectingWS {
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempts = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private joinPayload: Record<string, unknown>;
  private readonly url: string;
  private readonly handlers: WSHandlers;

  constructor(url: string, initialJoin: Record<string, unknown>, handlers: WSHandlers) {
    this.url = url;
    this.joinPayload = { ...initialJoin };
    this.handlers = handlers;
  }

  /** Update fields sent in the join frame on the next (re)connect. */
  updateJoin(patch: Record<string, unknown>): void {
    this.joinPayload = { ...this.joinPayload, ...patch };
  }

  start(): void {
    if (this.stopped) return;
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', this.handleOnline);
    }
    this.open(this.attempts === 0 && !this.hasConnected ? 'connecting' : 'reconnecting');
  }

  private hasConnected = false;

  private readonly handleOnline = (): void => {
    if (this.stopped || this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.attempts = 0;
    this.open('reconnecting');
  };

  /** Hard stop: no automatic reconnect. */
  close(): void {
    this.stopped = true;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', this.handleOnline);
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.handlers.onStatus('closed');
  }

  /** Graceful client leave: send a leave frame then stop. */
  leave(): void {
    try {
      this.send({ type: 'leave' });
    } catch {
      // ignore
    }
    this.close();
  }

  isOpen(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  send(msg: unknown): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  private open(phase: 'connecting' | 'reconnecting'): void {
    if (this.stopped) return;
    this.handlers.onStatus(phase);
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws || this.stopped) return;
      this.attempts = 0;
      try {
        ws.send(JSON.stringify({ ...this.joinPayload, type: 'join' }));
      } catch {
        // fall through: onclose will trigger reconnect
      }
      this.handlers.onStatus('awaiting');
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws || this.stopped) return;
      if (typeof ev.data !== 'string') return;
      try {
        this.handlers.onMessage(JSON.parse(ev.data));
      } catch {
        // Ignore malformed frames; the server is the source of truth.
      }
    };
    ws.onerror = () => {
      // onclose always follows; nothing to do here.
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.stopped) return;
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    this.hasConnected = true;
    const exp = Math.min(MAX_RETRY_MS, BASE_RETRY_MS * 2 ** Math.min(this.attempts, 5));
    this.attempts += 1;
    const jitter = Math.floor(Math.random() * 250);
    const delay = Math.min(MAX_RETRY_MS, exp) + jitter;
    this.handlers.onStatus('reconnecting');
    this.timer = setTimeout(() => {
      this.timer = null;
      this.open('reconnecting');
    }, delay);
  }
}

export function defaultWSURL(roomCode?: string): string {
  const query = roomCode ? `?room=${encodeURIComponent(roomCode.trim().toUpperCase())}` : '';
  if (typeof window === 'undefined') return `ws://localhost/ws${query}`;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws${query}`;
}

export function makeRequestId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fall back below
  }
  return `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
