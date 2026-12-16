import { create } from 'zustand';
import { addRecentRoom, getToken, setLastName, setToken } from '../lib/identity';
import type {
  ActionKind,
  BotLevel,
  ClosedMessage,
  ErrorMessage,
  NoticeMessage,
  PhraseMessage,
  ServerMessage,
  Snapshot,
  WelcomeMessage,
} from '../lib/protocol';
import { ReconnectingWS, defaultWSURL, makeRequestId, type WSStatus } from '../lib/ws';
import { useGameStore } from './gameStore';

export type ConnectionState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed';

export interface UiError {
  code: string;
  message: string;
  requestId?: string;
  nonce: number;
}

export interface JoinError {
  code: string;
  message: string;
}

export interface JoinParams {
  code: string;
  name?: string;
  token?: string;
}

export interface RoomStore {
  code: string | null;
  token: string | null;
  seat: number | null;
  snapshot: Snapshot | null;
  connection: ConnectionState;
  joinError: JoinError | null;
  closedInfo: ClosedMessage | null;
  error: UiError | null;
  phraseEvent: PhraseMessage | null;
  clockOffset: number;

  connect: (params: JoinParams) => void;
  joinWithName: (name: string) => void;
  leaveRoom: () => void;
  closeRoom: () => void;
  handleMessage: (msg: ServerMessage) => void;
  handleStatus: (status: WSStatus) => void;
  clearError: () => void;
  clearPhraseEvent: () => void;

  sendAction: (action: ActionKind, extra?: { tile?: number }) => boolean;
  sendStart: () => boolean;
  sendEndMatch: () => boolean;
  sendAgain: () => boolean;
  addBot: (seat: number, level?: BotLevel) => boolean;
  removeBot: (seat: number) => boolean;
  setBotLevel: (seat: number, level: BotLevel) => boolean;
  sendPhrase: (id: string) => boolean;
}

let client: ReconnectingWS | null = null;
let sessionSeq = 0;
let hadWelcome = false;
let currentCode: string | null = null;

function stopClient(): void {
  sessionSeq += 1;
  const c = client;
  client = null;
  if (c) c.close();
}

const idleState = {
  code: null as string | null,
  token: null as string | null,
  seat: null as number | null,
  snapshot: null as Snapshot | null,
  connection: 'idle' as ConnectionState,
  joinError: null as JoinError | null,
  closedInfo: null as ClosedMessage | null,
  error: null as UiError | null,
  phraseEvent: null as PhraseMessage | null,
  clockOffset: 0,
};

export const useRoomStore = create<RoomStore>((set, get) => ({
  ...idleState,

  connect: (params) => {
    const code = params.code.trim().toUpperCase();
    const token = params.token ?? getToken() ?? undefined;
    const name = params.name?.trim() || undefined;
    if (name) setLastName(name);
    currentCode = code;
    hadWelcome = false;
    if (client) {
      // Close the previous transport without letting its stale status events
      // touch the new session.
      const old = client;
      client = null;
      old.close();
    }
    const gen = ++sessionSeq;
    set({
      ...idleState,
      code,
      token: token ?? null,
      connection: 'connecting',
    });
    const ws = new ReconnectingWS(
      defaultWSURL(code),
      { code, ...(token ? { token } : {}), ...(name ? { name } : {}) },
      {
        onMessage: (raw) => {
          if (gen !== sessionSeq) return;
          get().handleMessage(raw as ServerMessage);
        },
        onStatus: (status) => {
          if (gen !== sessionSeq) return;
          get().handleStatus(status);
        },
      },
    );
    client = ws;
    ws.start();
  },

  joinWithName: (name) => {
    const code = get().code ?? currentCode;
    if (!code) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    setLastName(trimmed);
    get().connect({ code, name: trimmed, token: getToken() ?? undefined });
  },

  leaveRoom: () => {
    const c = client;
    sessionSeq += 1;
    client = null;
    currentCode = null;
    hadWelcome = false;
    if (c) c.leave();
    set({ ...idleState });
  },

  closeRoom: () => {
    stopClient();
    currentCode = null;
    hadWelcome = false;
    set({ ...idleState });
  },

  handleStatus: (status) => {
    const cur = get();
    if (!cur.code) return;
    if (status === 'connecting') {
      if (cur.connection !== 'connected') set({ connection: 'connecting' });
      return;
    }
    if (status === 'awaiting') {
      // Socket open, join sent; wait for welcome before declaring connected.
      if (cur.connection !== 'connected') {
        set({ connection: hadWelcome ? 'reconnecting' : 'connecting' });
      }
      return;
    }
    if (status === 'reconnecting') {
      set({ connection: 'reconnecting' });
      return;
    }
    if (status === 'closed') {
      if (cur.connection !== 'idle') set({ connection: 'closed' });
    }
  },

  handleMessage: (msg) => {
    const cur = get();
    switch (msg.type) {
      case 'welcome': {
        const m = msg as WelcomeMessage;
        hadWelcome = true;
        setToken(m.token);
        currentCode = m.snapshot.code;
        const seatName = m.snapshot.seats[m.seat]?.name;
        addRecentRoom(m.snapshot.code, seatName);
        client?.updateJoin({ code: m.snapshot.code, token: m.token });
        set({
          code: m.snapshot.code,
          token: m.token,
          seat: m.seat,
          snapshot: m.snapshot,
          connection: 'connected',
          joinError: null,
          closedInfo: null,
          error: null,
          clockOffset: m.snapshot.serverNow - Date.now(),
        });
        return;
      }
      case 'state': {
        const m = msg;
        if (!cur.snapshot || m.version >= cur.snapshot.version) {
          set({
            snapshot: m.snapshot,
            seat: cur.seat ?? m.snapshot.self.seat,
            clockOffset: m.snapshot.serverNow - Date.now(),
            connection: hadWelcome ? 'connected' : cur.connection,
            joinError: null,
          });
        }
        return;
      }
      case 'error': {
        const m = msg as ErrorMessage;
        if (!hadWelcome) {
          // A pre-join rejection (name, locked, full, missing room) must stop
          // the reconnect loop and surface the join form/message.
          stopClient();
          set({
            connection: 'idle',
            snapshot: null,
            seat: null,
            joinError: { code: m.code, message: m.message },
            error: null,
          });
          return;
        }
        set({
          error: {
            code: m.code,
            message: m.message,
            requestId: m.requestId,
            nonce: Date.now(),
          },
        });
        return;
      }
      case 'phrase': {
        set({ phraseEvent: msg as PhraseMessage });
        return;
      }
      case 'notice': {
        const m = msg as NoticeMessage;
        if (m.text) useGameStore.getState().showToast(`系统通知：${m.text}`, 'info');
        return;
      }
      case 'closed': {
        const m = msg as ClosedMessage;
        stopClient();
        hadWelcome = false;
        set({
          connection: 'closed',
          closedInfo: { type: 'closed', code: m.code, message: m.message },
        });
        return;
      }
    }
  },

  clearError: () => set({ error: null }),
  clearPhraseEvent: () => set({ phraseEvent: null }),

  sendAction: (action, extra) => {
    if (get().connection !== 'connected' || !client) return false;
    const ok = client.send({
      type: 'action',
      requestId: makeRequestId(),
      action,
      ...(extra?.tile !== undefined ? { tile: extra.tile } : {}),
    });
    if (!ok) set({ error: { code: 'OFFLINE', message: '连接已断开，正在重连，请稍候', nonce: Date.now() } });
    return ok;
  },

  sendStart: () => sendControl('start'),
  sendEndMatch: () => sendControl('end_match'),
  sendAgain: () => sendControl('again'),

  addBot: (seat, level) => sendControl('add_bot', { seat, ...(level ? { level } : {}) }),
  removeBot: (seat) => sendControl('remove_bot', { seat }),
  setBotLevel: (seat, level) => sendControl('set_bot_level', { seat, level }),

  sendPhrase: (id) => {
    if (get().connection !== 'connected' || !client) return false;
    const ok = client.send({ type: 'phrase', requestId: makeRequestId(), id });
    if (!ok) set({ error: { code: 'OFFLINE', message: '连接已断开，正在重连，请稍候', nonce: Date.now() } });
    return ok;
  },
}));

function sendControl(type: string, payload: Record<string, unknown> = {}): boolean {
  if (useRoomStore.getState().connection !== 'connected' || !client) return false;
  const ok = client.send({ type, requestId: makeRequestId(), ...payload });
  if (!ok) {
    useRoomStore.setState({ error: { code: 'OFFLINE', message: '连接已断开，正在重连，请稍候', nonce: Date.now() } });
  }
  return ok;
}

/** Test helper: reset store and module-level transport references. */
export function __resetRoomStoreForTests(): void {
  sessionSeq += 1;
  if (client) {
    const c = client;
    client = null;
    c.close();
  }
  client = null;
  hadWelcome = false;
  currentCode = null;
  useRoomStore.setState({ ...idleState });
}
