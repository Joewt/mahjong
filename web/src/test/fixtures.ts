import type { Snapshot, WelcomeMessage } from '../lib/protocol';

export function makeSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  const base: Snapshot = {
    code: 'ABC234',
    phase: 'lobby',
    version: 3,
    hostSeat: 0,
    seats: [
      { seat: 0, kind: 'human', name: '房主', connected: true, takeover: false, isHost: true },
      { seat: 1, kind: 'human', name: '小周', connected: true, takeover: false, isHost: false },
      { seat: 2, kind: 'bot', name: '机器人3', connected: true, takeover: false, botLevel: 'normal', isHost: false },
      { seat: 3, kind: 'empty', connected: false, takeover: false, isHost: false },
    ],
    matchId: 0,
    roundNo: 0,
    dealerSeat: -1,
    totals: [0, 0, 0, 0],
    players: [0, 1, 2, 3].map((seat) => ({ seat, handCount: 0, melds: [], discards: [] })),
    self: {
      seat: 0,
      hand: [],
      drawnTile: null,
      melds: [],
      options: [],
      deadlineAt: 0,
      timeoutMs: 0,
    },
    turnSeat: -1,
    turnPhase: '',
    wallLeft: 0,
    lastDiscard: null,
    roundResult: null,
    settlement: null,
    lastEvent: null,
    serverNow: 1_700_000_000_000,
  };
  return { ...base, ...overrides };
}

export function makeWelcome(overrides: Partial<WelcomeMessage> = {}): WelcomeMessage {
  const snapshot = overrides.snapshot ?? makeSnapshot();
  return {
    type: 'welcome',
    version: snapshot.version,
    token: 'test-token-abcdefghijklmnopqrstuvwxyz',
    seat: 0,
    snapshot,
    ...overrides,
  };
}
