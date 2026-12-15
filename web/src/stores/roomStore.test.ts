import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getToken } from '../lib/identity';
import type { ClosedMessage, ErrorMessage, PhraseMessage, StateMessage, WelcomeMessage } from '../lib/protocol';
import { __resetRoomStoreForTests, useRoomStore } from './roomStore';
import { makeSnapshot, makeWelcome } from '../test/fixtures';

beforeEach(() => {
  window.localStorage.clear();
  __resetRoomStoreForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('roomStore server message handling', () => {
  it('handles welcome: stores identity token, seat and snapshot, marks connected', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const snap = makeSnapshot({ version: 4, serverNow: 1_000_500 });
    const welcome: WelcomeMessage = makeWelcome({
      token: 'server-issued-token-1234567890',
      seat: 0,
      snapshot: snap,
      version: 4,
    });
    useRoomStore.setState({ code: 'ABC234', connection: 'connecting' });
    useRoomStore.getState().handleMessage(welcome);
    const st = useRoomStore.getState();
    expect(st.connection).toBe('connected');
    expect(st.seat).toBe(0);
    expect(st.snapshot?.version).toBe(4);
    expect(st.token).toBe('server-issued-token-1234567890');
    expect(getToken()).toBe('server-issued-token-1234567890');
    expect(st.clockOffset).toBe(500);
    expect(st.joinError).toBeNull();
    const recent = JSON.parse(window.localStorage.getItem('mahjong.recentRooms') ?? '[]');
    expect(recent[0].code).toBe('ABC234');
    expect(recent[0].name).toBe('房主');
  });

  it('ignores stale state versions and accepts newer ones', () => {
    vi.spyOn(Date, 'now').mockReturnValue(2_000_000);
    useRoomStore.getState().handleMessage(makeWelcome({ snapshot: makeSnapshot({ version: 5, serverNow: 2_000_000 }) }));
    const newer = makeSnapshot({
      version: 6,
      serverNow: 2_000_200,
      phase: 'lobby',
      seats: makeSnapshot().seats.map((s, i) => (i === 3 ? { seat: 3, kind: 'bot', name: '机器人4', connected: true, takeover: false, botLevel: 'hard', isHost: false } : s)),
    });
    const stale: StateMessage = { type: 'state', version: 4, snapshot: makeSnapshot({ version: 4, phase: 'settled' }) };
    useRoomStore.getState().handleMessage(stale);
    expect(useRoomStore.getState().snapshot?.version).toBe(5);
    expect(useRoomStore.getState().snapshot?.phase).toBe('lobby');

    const fresh: StateMessage = { type: 'state', version: 6, snapshot: newer };
    useRoomStore.getState().handleMessage(fresh);
    expect(useRoomStore.getState().snapshot?.version).toBe(6);
    expect(useRoomStore.getState().seat).toBe(0);
    expect(useRoomStore.getState().clockOffset).toBe(200);
    // A late stale message must not roll the state back.
    useRoomStore.getState().handleMessage(stale);
    expect(useRoomStore.getState().snapshot?.version).toBe(6);
    expect(useRoomStore.getState().snapshot?.seats[3].botLevel).toBe('hard');
  });

  it('accepts an equal-version state ack (resync snapshot)', () => {
    useRoomStore.getState().handleMessage(makeWelcome({ snapshot: makeSnapshot({ version: 7 }) }));
    const ack: StateMessage = {
      type: 'state',
      version: 7,
      requestId: 'req-dup',
      snapshot: makeSnapshot({ version: 7, hostSeat: 1 }),
    };
    useRoomStore.getState().handleMessage(ack);
    expect(useRoomStore.getState().snapshot?.hostSeat).toBe(1);
  });

  it('turns errors before welcome into a join error and stops being connected', () => {
    useRoomStore.setState({ code: 'ABC234', connection: 'connecting' });
    const err: ErrorMessage = { type: 'error', code: 'ROOM_LOCKED', message: '房间已开局，仅原座位可重连', version: 0 };
    useRoomStore.getState().handleMessage(err);
    const st = useRoomStore.getState();
    expect(st.joinError).toEqual({ code: 'ROOM_LOCKED', message: '房间已开局，仅原座位可重连' });
    expect(st.connection).toBe('idle');
    expect(st.snapshot).toBeNull();
    expect(st.error).toBeNull();
  });

  it('turns errors after welcome into dismissible UI errors', () => {
    useRoomStore.getState().handleMessage(makeWelcome({ snapshot: makeSnapshot({ version: 3 }) }));
    const err: ErrorMessage = { type: 'error', code: 'TILE_NOT_IN_HAND', message: '这张牌不在手牌中', requestId: 'r1', version: 3 };
    useRoomStore.getState().handleMessage(err);
    const st = useRoomStore.getState();
    expect(st.connection).toBe('connected');
    expect(st.error?.code).toBe('TILE_NOT_IN_HAND');
    expect(st.error?.message).toBe('这张牌不在手牌中');
    expect(st.error?.nonce).toBeGreaterThan(0);
    useRoomStore.getState().clearError();
    expect(useRoomStore.getState().error).toBeNull();
  });

  it('stores phrase events and clears them', () => {
    const phrase: PhraseMessage = {
      type: 'phrase',
      version: 8,
      seat: 1,
      phraseId: 'nice',
      text: '打得好',
      emoji: '👍',
      at: 123456,
    };
    useRoomStore.getState().handleMessage(phrase);
    expect(useRoomStore.getState().phraseEvent).toEqual(phrase);
    useRoomStore.getState().clearPhraseEvent();
    expect(useRoomStore.getState().phraseEvent).toBeNull();
  });

  it('tracks reconnecting status until a fresh welcome arrives', () => {
    useRoomStore.getState().handleMessage(makeWelcome({ snapshot: makeSnapshot({ version: 3 }) }));
    useRoomStore.getState().handleStatus('reconnecting');
    expect(useRoomStore.getState().connection).toBe('reconnecting');
    useRoomStore.getState().handleStatus('awaiting');
    expect(useRoomStore.getState().connection).toBe('reconnecting');
    useRoomStore.getState().handleMessage(makeWelcome({ snapshot: makeSnapshot({ version: 4 }) }));
    expect(useRoomStore.getState().connection).toBe('connected');
    useRoomStore.getState().handleStatus('closed');
    expect(useRoomStore.getState().connection).toBe('closed');
  });

  it('stops on a closed frame (replaced / room closed) and records the reason', () => {
    useRoomStore.getState().handleMessage(makeWelcome({ snapshot: makeSnapshot({ version: 3 }) }));
    const closed: ClosedMessage = { type: 'closed', code: 'REPLACED', message: '该身份已在其他窗口连接' };
    useRoomStore.getState().handleMessage(closed);
    const st = useRoomStore.getState();
    expect(st.connection).toBe('closed');
    expect(st.closedInfo?.code).toBe('REPLACED');
    expect(st.closedInfo?.message).toContain('其他窗口');
  });

  it('refuses to send actions while offline', () => {
    expect(useRoomStore.getState().connection).toBe('idle');
    expect(useRoomStore.getState().sendAction('discard', { tile: 1 })).toBe(false);
    expect(useRoomStore.getState().sendStart()).toBe(false);
    expect(useRoomStore.getState().error?.code).toBeUndefined();
  });
});

describe('reconnect stop on replaced socket (unit)', () => {
  it('reconnect flow is covered by E2E/Go integration tests; store resets cleanly', () => {
    __resetRoomStoreForTests();
    const st = useRoomStore.getState();
    expect(st.snapshot).toBeNull();
    expect(st.connection).toBe('idle');
    expect(st.code).toBeNull();
  });
});
