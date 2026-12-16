import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as sound from '../lib/sound';
import { makeSnapshot } from '../test/fixtures';
import { useTableAudio } from './useTableAudio';

describe('useTableAudio', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('plays discard audio once on a discard event and suppresses duplicates across non-game version bumps', () => {
    const playDiscardSpy = vi.spyOn(sound, 'playDiscard').mockImplementation(() => {});
    const speakTileSpy = vi.spyOn(sound, 'speakTile').mockImplementation(() => {});

    const s1 = makeSnapshot({
      phase: 'playing',
      version: 10,
      matchId: 1,
      roundNo: 1,
      wallLeft: 80,
      turnSeat: 1,
      turnPhase: 'acting',
      lastEvent: null,
    });

    const { rerender } = renderHook(
      ({ snap }) => useTableAudio(snap, null),
      { initialProps: { snap: s1 } },
    );

    // Initial snapshot never plays sound.
    expect(playDiscardSpy).not.toHaveBeenCalled();

    // Real discard from seat 1 -> plays discard + speaks tile once.
    const s2 = makeSnapshot({
      phase: 'playing',
      version: 11,
      matchId: 1,
      roundNo: 1,
      wallLeft: 80,
      turnSeat: 2,
      turnPhase: 'acting',
      players: [
        { seat: 0, handCount: 13, melds: [], discards: [] },
        { seat: 1, handCount: 13, melds: [], discards: [5] },
        { seat: 2, handCount: 14, melds: [], discards: [] },
        { seat: 3, handCount: 13, melds: [], discards: [] },
      ],
      lastEvent: { type: 'discard', seat: 1, tile: 5 },
    });
    rerender({ snap: s2 });

    expect(playDiscardSpy).toHaveBeenCalledTimes(1);
    expect(speakTileSpy).toHaveBeenCalledTimes(1);
    expect(speakTileSpy).toHaveBeenCalledWith(5);

    // Player disconnect/reconnect bumps version while board state & lastEvent remain identical -> must NOT replay!
    const s3 = makeSnapshot({
      ...s2,
      version: 12,
      seats: s2.seats.map((seat) => (seat.seat === 3 ? { ...seat, connected: false } : seat)),
    });
    rerender({ snap: s3 });

    expect(playDiscardSpy).toHaveBeenCalledTimes(1);
    expect(speakTileSpy).toHaveBeenCalledTimes(1);
  });

  it('plays discard audio and voice when an uncontested discard is overwritten by draw (other seat)', () => {
    const playDiscardSpy = vi.spyOn(sound, 'playDiscard').mockImplementation(() => {});
    const speakTileSpy = vi.spyOn(sound, 'speakTile').mockImplementation(() => {});
    const playDrawSpy = vi.spyOn(sound, 'playDraw').mockImplementation(() => {});

    const s1 = makeSnapshot({
      phase: 'playing',
      version: 20,
      matchId: 1,
      roundNo: 1,
      wallLeft: 70,
      turnSeat: 1,
      turnPhase: 'acting',
      lastEvent: { type: 'draw', seat: 1 },
    });

    const { rerender } = renderHook(
      ({ snap }) => useTableAudio(snap, null),
      { initialProps: { snap: s1 } },
    );

    // Uncontested discard from seat 1 -> seat 2 draws immediately so lastEvent becomes 'draw'.
    const s2 = makeSnapshot({
      phase: 'playing',
      version: 21,
      matchId: 1,
      roundNo: 1,
      wallLeft: 69,
      turnSeat: 2,
      turnPhase: 'acting',
      players: [
        { seat: 0, handCount: 13, melds: [], discards: [] },
        { seat: 1, handCount: 13, melds: [], discards: [5] },
        { seat: 2, handCount: 14, melds: [], discards: [] },
        { seat: 3, handCount: 13, melds: [], discards: [] },
      ],
      lastEvent: { type: 'draw', seat: 2 },
    });
    rerender({ snap: s2 });

    expect(playDiscardSpy).toHaveBeenCalledTimes(1);
    expect(speakTileSpy).toHaveBeenCalledTimes(1);
    expect(speakTileSpy).toHaveBeenCalledWith(5);
    expect(playDrawSpy).not.toHaveBeenCalled();
  });

  it('plays discard audio immediately and schedules self draw when uncontested discard advances to self', () => {
    vi.useFakeTimers();
    const playDiscardSpy = vi.spyOn(sound, 'playDiscard').mockImplementation(() => {});
    const speakTileSpy = vi.spyOn(sound, 'speakTile').mockImplementation(() => {});
    const playDrawSpy = vi.spyOn(sound, 'playDraw').mockImplementation(() => {});
    const playTurnAlertSpy = vi.spyOn(sound, 'playTurnAlert').mockImplementation(() => {});

    const s1 = makeSnapshot({
      phase: 'playing',
      version: 30,
      matchId: 1,
      roundNo: 1,
      wallLeft: 60,
      turnSeat: 3,
      turnPhase: 'acting',
      self: {
        seat: 0,
        hand: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        drawnTile: -1,
        melds: [],
        options: [],
        deadlineAt: 0,
        timeoutMs: 0,
      },
      lastEvent: { type: 'draw', seat: 3 },
    });

    const { rerender } = renderHook(
      ({ snap }) => useTableAudio(snap, null),
      { initialProps: { snap: s1 } },
    );

    const s2 = makeSnapshot({
      phase: 'playing',
      version: 31,
      matchId: 1,
      roundNo: 1,
      wallLeft: 59,
      turnSeat: 0,
      turnPhase: 'acting',
      players: [
        { seat: 0, handCount: 14, melds: [], discards: [] },
        { seat: 1, handCount: 13, melds: [], discards: [] },
        { seat: 2, handCount: 13, melds: [], discards: [] },
        { seat: 3, handCount: 13, melds: [], discards: [12] },
      ],
      self: {
        seat: 0,
        hand: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
        drawnTile: 13,
        melds: [],
        options: [{ kind: 'discard' }],
        deadlineAt: 0,
        timeoutMs: 0,
      },
      lastEvent: { type: 'draw', seat: 0 },
    });
    rerender({ snap: s2 });

    expect(playDiscardSpy).toHaveBeenCalledTimes(1);
    expect(speakTileSpy).toHaveBeenCalledWith(12);
    expect(playDrawSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(170);
    expect(playDrawSpy).toHaveBeenCalledTimes(1);
    expect(playTurnAlertSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(50);
    expect(playTurnAlertSpy).toHaveBeenCalledTimes(1);
  });

  it('does not replay discard audio when a contested discard is followed by pass and draw', () => {
    const playDiscardSpy = vi.spyOn(sound, 'playDiscard').mockImplementation(() => {});
    const speakTileSpy = vi.spyOn(sound, 'speakTile').mockImplementation(() => {});
    const playDrawSpy = vi.spyOn(sound, 'playDraw').mockImplementation(() => {});

    const s1 = makeSnapshot({
      phase: 'playing',
      version: 40,
      matchId: 1,
      roundNo: 1,
      wallLeft: 55,
      turnSeat: 1,
      turnPhase: 'acting',
      lastEvent: null,
    });

    const { rerender } = renderHook(
      ({ snap }) => useTableAudio(snap, null),
      { initialProps: { snap: s1 } },
    );

    // Step 1: seat 1 discards 5, paused in responding.
    const s2 = makeSnapshot({
      phase: 'playing',
      version: 41,
      matchId: 1,
      roundNo: 1,
      wallLeft: 55,
      turnSeat: 1,
      turnPhase: 'responding',
      players: [
        { seat: 0, handCount: 13, melds: [], discards: [] },
        { seat: 1, handCount: 13, melds: [], discards: [5] },
        { seat: 2, handCount: 13, melds: [], discards: [] },
        { seat: 3, handCount: 13, melds: [], discards: [] },
      ],
      lastEvent: { type: 'discard', seat: 1, tile: 5 },
    });
    rerender({ snap: s2 });

    expect(playDiscardSpy).toHaveBeenCalledTimes(1);
    expect(speakTileSpy).toHaveBeenCalledTimes(1);

    // Step 2: responder passes -> seat 0 draws (discard array length did not grow).
    const s3 = makeSnapshot({
      phase: 'playing',
      version: 42,
      matchId: 1,
      roundNo: 1,
      wallLeft: 54,
      turnSeat: 0,
      turnPhase: 'acting',
      players: [
        { seat: 0, handCount: 14, melds: [], discards: [] },
        { seat: 1, handCount: 13, melds: [], discards: [5] },
        { seat: 2, handCount: 13, melds: [], discards: [] },
        { seat: 3, handCount: 13, melds: [], discards: [] },
      ],
      lastEvent: { type: 'draw', seat: 0 },
    });
    rerender({ snap: s3 });

    expect(playDiscardSpy).toHaveBeenCalledTimes(1);
    expect(speakTileSpy).toHaveBeenCalledTimes(1);
    expect(playDrawSpy).toHaveBeenCalledTimes(1);
  });
});
