import { useEffect, useRef } from 'react';
import type { PhraseMessage, RoomPhase, Snapshot } from '../lib/protocol';
import {
  playDiscard,
  playDraw,
  playDrawRound,
  playGang,
  playPeng,
  playPhrase,
  playRoundStart,
  playTurnAlert,
  playWin,
  speak,
  speakTile,
} from '../lib/sound';

interface SnapshotTracker {
  code: string;
  version: number;
  phase: RoomPhase;
  matchId: number;
  roundNo: number;
  hadOptions: boolean;
  boardSig: string;
  discardLengths: [number, number, number, number];
}

export function discardLengthsOf(snapshot: Snapshot): [number, number, number, number] {
  return [
    snapshot.players?.[0]?.discards?.length ?? 0,
    snapshot.players?.[1]?.discards?.length ?? 0,
    snapshot.players?.[2]?.discards?.length ?? 0,
    snapshot.players?.[3]?.discards?.length ?? 0,
  ];
}

/**
 * Detects a newly added discard in any seat's discard river compared with the prior snapshot.
 * Needed because uncontested discards immediately advance to the next seat's draw in the same
 * server step, overwriting snapshot.lastEvent from 'discard' to 'draw'.
 */
export function detectAddedDiscard(
  prevLengths: readonly number[],
  snapshot: Snapshot,
): { seat: number; tile: number } | null {
  for (let s = 0; s < 4; s += 1) {
    const discards = snapshot.players?.[s]?.discards ?? [];
    if (discards.length > (prevLengths[s] ?? 0)) {
      const tile = discards[discards.length - 1];
      if (typeof tile === 'number' && Number.isInteger(tile)) {
        return { seat: s, tile };
      }
    }
  }
  return null;
}

function snapshotBoardSig(snapshot: Snapshot): string {
  const discards = (snapshot.players ?? []).map((p) => p.discards?.length ?? 0).join(',');
  const melds = (snapshot.players ?? []).map((p) => p.melds?.length ?? 0).join(',');
  const ev = snapshot.lastEvent
    ? `${snapshot.lastEvent.type}:${snapshot.lastEvent.seat}:${snapshot.lastEvent.tile ?? ''}`
    : '';
  return `${snapshot.wallLeft}|${discards}|${melds}|${snapshot.turnSeat}|${snapshot.turnPhase}|${ev}`;
}

/**
 * Watches live room snapshots and quick phrase broadcasts to trigger
 * synthesized Mahjong sound effects and Chinese voice callouts.
 * Skips audio playback on the initial snapshot after connecting/reloading,
 * and deduplicates repeated lastEvent values across non-game updates (disconnect/takeover).
 */
export function useTableAudio(snapshot: Snapshot | null, phraseEvent: PhraseMessage | null): void {
  const prevRef = useRef<SnapshotTracker | null>(null);
  const lastPhraseKeyRef = useRef<string | null>(null);
  const alertTimerRef = useRef<number | null>(null);
  const drawTimerRef = useRef<number | null>(null);

  const clearPendingTimers = () => {
    if (alertTimerRef.current !== null) {
      window.clearTimeout(alertTimerRef.current);
      alertTimerRef.current = null;
    }
    if (drawTimerRef.current !== null) {
      window.clearTimeout(drawTimerRef.current);
      drawTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearPendingTimers();
    };
  }, []);

  useEffect(() => {
    if (!snapshot) {
      prevRef.current = null;
      clearPendingTimers();
      return;
    }

    const prev = prevRef.current;
    const hasOptions = (snapshot.self.options?.length ?? 0) > 0;
    const boardSig = snapshotBoardSig(snapshot);
    const discardLengths = discardLengthsOf(snapshot);
    const nextTracker: SnapshotTracker = {
      code: snapshot.code,
      version: snapshot.version,
      phase: snapshot.phase,
      matchId: snapshot.matchId,
      roundNo: snapshot.roundNo,
      hadOptions: hasOptions,
      boardSig,
      discardLengths,
    };

    // First snapshot for this room session (join or reload): record baseline only.
    if (!prev || prev.code !== snapshot.code) {
      prevRef.current = nextTracker;
      return;
    }

    if (snapshot.version <= prev.version) {
      prevRef.current = nextTracker;
      return;
    }

    prevRef.current = nextTracker;

    const newRoundStarted =
      snapshot.phase === 'playing' &&
      (prev.phase !== 'playing' ||
        snapshot.roundNo !== prev.roundNo ||
        snapshot.matchId !== prev.matchId);

    if (newRoundStarted) {
      clearPendingTimers();
      playRoundStart();
      return;
    }

    if (snapshot.phase === 'round_end' && prev.phase !== 'round_end' && snapshot.roundResult) {
      clearPendingTimers();
      const rr = snapshot.roundResult;
      if (rr.isDraw) {
        playDrawRound();
        speak('荒庄');
      } else {
        playWin();
        speak(rr.handName ? `自摸，${rr.handName}` : '自摸');
      }
      return;
    }

    const boardChanged = boardSig !== prev.boardSig;
    const sameRound =
      prev.phase === 'playing' &&
      snapshot.phase === 'playing' &&
      prev.matchId === snapshot.matchId &&
      prev.roundNo === snapshot.roundNo;
    let playedMajor = false;
    const ev = boardChanged ? snapshot.lastEvent : null;
    const addedDiscard = boardChanged && sameRound ? detectAddedDiscard(prev.discardLengths, snapshot) : null;
    const discardInfo =
      addedDiscard ??
      (ev?.type === 'discard' && typeof ev.tile === 'number' ? { seat: ev.seat, tile: ev.tile } : null);

    if (discardInfo) {
      playDiscard();
      speakTile(discardInfo.tile);
      playedMajor = true;
    }

    if (ev) {
      switch (ev.type) {
        case 'discard':
          break;
        case 'draw':
          if (ev.seat === snapshot.self.seat) {
            if (discardInfo) {
              if (drawTimerRef.current !== null) {
                window.clearTimeout(drawTimerRef.current);
              }
              drawTimerRef.current = window.setTimeout(() => {
                drawTimerRef.current = null;
                playDraw();
              }, 170);
            } else {
              playDraw();
            }
          }
          break;
        case 'peng':
          playPeng();
          speak('碰');
          playedMajor = true;
          break;
        case 'minggang':
          playGang();
          speak('明杠');
          playedMajor = true;
          break;
        case 'angang':
          playGang();
          speak('暗杠');
          playedMajor = true;
          break;
        case 'bugang':
          playGang();
          speak('补杠');
          playedMajor = true;
          break;
      }
    }

    // Notify local player gently when a new action prompt opens up.
    if (!prev.hadOptions && hasOptions && snapshot.phase === 'playing') {
      if (alertTimerRef.current !== null) {
        window.clearTimeout(alertTimerRef.current);
      }
      const delay = playedMajor ? 210 : 40;
      alertTimerRef.current = window.setTimeout(() => {
        alertTimerRef.current = null;
        playTurnAlert();
      }, delay);
    }
  }, [snapshot]);

  useEffect(() => {
    if (!phraseEvent) return;
    const key = `${phraseEvent.version}-${phraseEvent.seat}-${phraseEvent.at}`;
    if (lastPhraseKeyRef.current === key) return;
    lastPhraseKeyRef.current = key;
    playPhrase();
    speak(phraseEvent.text, { rate: 1.1 });
  }, [phraseEvent]);
}
