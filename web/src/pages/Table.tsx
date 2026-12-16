import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { Brand } from '../components/Brand';
import { ConfirmDialog } from '../components/Overlays';
import { RoundResultModal } from '../components/RoundResultModal';
import { SoundButton } from '../components/SoundButton';
import { ActionBar } from '../components/table/ActionBar';
import { DiscardRiver } from '../components/table/DiscardRiver';
import { Hand } from '../components/table/Hand';
import { MeldGroup } from '../components/table/MeldGroup';
import { PlayerBadge } from '../components/table/PlayerBadge';
import { QuickPhrase } from '../components/table/QuickPhrase';
import {
  TableEffects,
  type CalloutEffect,
  type SeatPosition,
  type ThrowEffect,
} from '../components/table/TableEffects';
import { TileBack, TileFace } from '../components/tiles';
import { detectAddedDiscard, discardLengthsOf } from '../hooks/useTableAudio';
import { playSelect } from '../lib/sound';
import { tileLabel } from '../lib/tiles';
import type { ActionKind, PlayerView, SeatView, Snapshot } from '../lib/protocol';
import { nextTapSelection, useGameStore } from '../stores/gameStore';
import { useRoomStore } from '../stores/roomStore';

const WINDS = ['东', '南', '西', '北'] as const;

function seatWind(seat: number, dealerSeat: number): string {
  if (dealerSeat < 0 || dealerSeat > 3) return WINDS[seat % 4]!;
  return WINDS[(seat - dealerSeat + 4) % 4]!;
}

function positionOfSeat(seat: number, selfSeat: number): SeatPosition {
  const diff = (seat - selfSeat + 4) % 4;
  if (diff === 0) return 'bottom';
  if (diff === 1) return 'right';
  if (diff === 2) return 'top';
  return 'left';
}

function emptyPlayer(seat: number): PlayerView {
  return { seat, handCount: 0, melds: [], discards: [] };
}

function playerOf(snapshot: Snapshot, seat: number): PlayerView {
  return snapshot.players?.[seat] ?? emptyPlayer(seat);
}

function tableFxSignature(snapshot: Snapshot): string {
  const discards = (snapshot.players ?? []).map((p) => p.discards?.length ?? 0).join(',');
  const melds = (snapshot.players ?? []).map((p) => p.melds?.length ?? 0).join(',');
  const ev = snapshot.lastEvent
    ? `${snapshot.lastEvent.type}:${snapshot.lastEvent.seat}:${snapshot.lastEvent.tile ?? ''}`
    : '';
  return `${snapshot.wallLeft}|${discards}|${melds}|${snapshot.turnSeat}|${snapshot.turnPhase}|${ev}`;
}

function OpponentZone({
  snapshot,
  seatIndex,
  position,
  clockOffset,
  highlightTile,
  dealing,
}: {
  snapshot: Snapshot;
  seatIndex: number;
  position: 'top' | 'left' | 'right';
  clockOffset: number;
  highlightTile: number | null;
  dealing: boolean;
}) {
  const seat: SeatView = snapshot.seats[seatIndex];
  const player = playerOf(snapshot, seatIndex);
  const isTurn = snapshot.turnSeat === seatIndex;
  const hasDrawnBack =
    isTurn && snapshot.phase === 'playing' && player.handCount > 0 && player.handCount % 3 === 2;

  return (
    <section
      className={`zone zone--${position}${isTurn ? ' is-turn' : ''}`}
      data-testid={`zone-${position}`}
      data-seat={seatIndex}
      aria-label={`${seat.name ?? ''} 的区域`}
    >
      <PlayerBadge
        seat={seat}
        score={snapshot.totals[seatIndex] ?? 0}
        isDealer={snapshot.dealerSeat === seatIndex}
        isTurn={isTurn}
        position={position}
        clockOffset={clockOffset}
      />
      <div className="zone__play">
        <div
          className={`backs backs--${position}${dealing ? ' backs--dealing' : ''}`}
          aria-label={`${seat.name ?? '玩家'} 手牌 ${player.handCount} 张`}
        >
          {Array.from({ length: player.handCount }).map((_, i) => {
            const isDrawnSlot = hasDrawnBack && i === player.handCount - 1;
            const style = dealing
              ? ({ '--deal-batch': Math.floor(i / 4) } as CSSProperties)
              : undefined;
            return (
              <span
                key={i}
                className={`back-tile${isDrawnSlot ? ' back-tile--drawn' : ''}`}
                style={style}
              >
                <TileBack label="手牌牌背" />
              </span>
            );
          })}
        </div>
        <MeldGroup melds={player.melds} highlightTile={highlightTile} compact />
      </div>
    </section>
  );
}

export default function Table() {
  const navigate = useNavigate();
  const snapshot = useRoomStore((s) => s.snapshot);
  const connection = useRoomStore((s) => s.connection);
  const clockOffset = useRoomStore((s) => s.clockOffset);
  const sendAction = useRoomStore((s) => s.sendAction);
  const sendEndMatch = useRoomStore((s) => s.sendEndMatch);
  const sendPhrase = useRoomStore((s) => s.sendPhrase);
  const leaveRoom = useRoomStore((s) => s.leaveRoom);

  const selectedTile = useGameStore((s) => s.selectedTile);
  const sortMode = useGameStore((s) => s.sortMode);
  const dismissedRound = useGameStore((s) => s.dismissedRound);
  const selectTile = useGameStore((s) => s.selectTile);
  const toggleSort = useGameStore((s) => s.toggleSort);
  const dismissRound = useGameStore((s) => s.dismissRound);

  const [phraseOpen, setPhraseOpen] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [hoveredTile, setHoveredTile] = useState<number | null>(null);
  const [dealing, setDealing] = useState(false);
  const [throwFx, setThrowFx] = useState<ThrowEffect | null>(null);
  const [calloutFx, setCalloutFx] = useState<CalloutEffect | null>(null);
  const [latestDiscardSeat, setLatestDiscardSeat] = useState<number | null>(null);

  const prevDiscardsRef = useRef<{
    matchId: number;
    roundNo: number;
    lengths: [number, number, number, number];
  } | null>(null);
  const prevDealRoundRef = useRef<string | null>(null);
  const dealTimerRef = useRef<number | null>(null);
  const throwTimerRef = useRef<number | null>(null);
  const calloutTimerRef = useRef<number | null>(null);
  const prevFxRef = useRef<{
    code: string;
    version: number;
    phase: string;
    matchId: number;
    roundNo: number;
    boardSig: string;
    discardLengths: [number, number, number, number];
  } | null>(null);

  const version = snapshot?.version ?? 0;
  const phase = snapshot?.phase;
  const turnSeat = snapshot?.turnSeat ?? -1;
  const roundNo = snapshot?.roundNo ?? 0;
  const matchId = snapshot?.matchId ?? 0;
  const selfSeatOpt = snapshot?.self.seat;
  const online = connection === 'connected';
  const canAct = online && phase === 'playing';
  const canDiscard = canAct && (snapshot?.self.options?.some((o) => o.kind === 'discard') ?? false);

  useEffect(() => {
    return () => {
      if (dealTimerRef.current !== null) window.clearTimeout(dealTimerRef.current);
      if (throwTimerRef.current !== null) window.clearTimeout(throwTimerRef.current);
      if (calloutTimerRef.current !== null) window.clearTimeout(calloutTimerRef.current);
    };
  }, []);

  // Clear tile selection & hover whenever the table state advances.
  useEffect(() => {
    selectTile(null);
    setHoveredTile(null);
  }, [version, turnSeat, phase, selectTile]);

  // Trigger 4-4-4-1 opening deal animation on a fresh round start.
  useEffect(() => {
    if (!snapshot) {
      prevDealRoundRef.current = null;
      setDealing(false);
      return;
    }
    if (snapshot.phase !== 'playing') {
      setDealing(false);
      return;
    }
    const roundKey = `${snapshot.code}:${snapshot.matchId}:${snapshot.roundNo}`;
    const prevKey = prevDealRoundRef.current;
    if (prevKey === roundKey) return;
    prevDealRoundRef.current = roundKey;

    const totalDiscards = (snapshot.players ?? []).reduce(
      (sum, p) => sum + (p.discards?.length ?? 0),
      0,
    );
    const totalMelds = (snapshot.players ?? []).reduce(
      (sum, p) => sum + (p.melds?.length ?? 0),
      0,
    );
    // Skip animation if user joined/reloaded mid-round after discards/melds already occurred.
    if (prevKey === null && (totalDiscards > 0 || totalMelds > 0)) {
      return;
    }

    setDealing(true);
    if (dealTimerRef.current !== null) window.clearTimeout(dealTimerRef.current);
    dealTimerRef.current = window.setTimeout(() => {
      dealTimerRef.current = null;
      setDealing(false);
    }, 920);
  }, [snapshot]);

  // Trigger throw flyout + Peng/Kong/Win seal stamp only on real board progression.
  useEffect(() => {
    if (!snapshot) {
      prevFxRef.current = null;
      setThrowFx(null);
      setCalloutFx(null);
      return;
    }
    const boardSig = tableFxSignature(snapshot);
    const discardLengths = discardLengthsOf(snapshot);
    const prev = prevFxRef.current;
    const next = {
      code: snapshot.code,
      version: snapshot.version,
      phase: snapshot.phase,
      matchId: snapshot.matchId,
      roundNo: snapshot.roundNo,
      boardSig,
      discardLengths,
    };

    if (!prev || prev.code !== snapshot.code) {
      prevFxRef.current = next;
      return;
    }
    if (snapshot.version <= prev.version) {
      prevFxRef.current = next;
      return;
    }
    prevFxRef.current = next;

    const sName = (seat: number) => snapshot.seats[seat]?.name ?? `座位 ${seat + 1}`;

    if (snapshot.phase === 'round_end' && prev.phase !== 'round_end' && snapshot.roundResult && !snapshot.roundResult.isDraw) {
      const winner = snapshot.roundResult.winnerSeat;
      if (winner >= 0) {
        setCalloutFx({
          key: `win-${snapshot.version}-${winner}`,
          position: positionOfSeat(winner, snapshot.self.seat),
          text: '自摸',
          tone: 'win',
        });
        if (calloutTimerRef.current !== null) window.clearTimeout(calloutTimerRef.current);
        calloutTimerRef.current = window.setTimeout(() => {
          calloutTimerRef.current = null;
          setCalloutFx(null);
        }, 1300);
      }
      return;
    }

    if (boardSig === prev.boardSig) return;
    const ev = snapshot.lastEvent;
    const sameRound =
      prev.phase === 'playing' &&
      snapshot.phase === 'playing' &&
      prev.matchId === snapshot.matchId &&
      prev.roundNo === snapshot.roundNo;
    const addedDiscard = sameRound ? detectAddedDiscard(prev.discardLengths, snapshot) : null;
    const discardInfo =
      addedDiscard ??
      (ev?.type === 'discard' && typeof ev.tile === 'number' ? { seat: ev.seat, tile: ev.tile } : null);

    if (discardInfo) {
      setThrowFx({
        key: `throw-${snapshot.version}-${discardInfo.seat}-${discardInfo.tile}`,
        position: positionOfSeat(discardInfo.seat, snapshot.self.seat),
        tile: discardInfo.tile,
        playerName: sName(discardInfo.seat),
      });
      if (throwTimerRef.current !== null) window.clearTimeout(throwTimerRef.current);
      throwTimerRef.current = window.setTimeout(() => {
        throwTimerRef.current = null;
        setThrowFx(null);
      }, 760);
    } else if (ev && (ev.type === 'peng' || ev.type === 'minggang' || ev.type === 'angang' || ev.type === 'bugang')) {
      const text =
        ev.type === 'peng' ? '碰' : ev.type === 'minggang' ? '明杠' : ev.type === 'angang' ? '暗杠' : '补杠';
      const tone = ev.type === 'peng' ? 'peng' : 'gang';
      setCalloutFx({
        key: `callout-${snapshot.version}-${ev.seat}-${ev.type}`,
        position: positionOfSeat(ev.seat, snapshot.self.seat),
        text,
        tone,
      });
      if (calloutTimerRef.current !== null) window.clearTimeout(calloutTimerRef.current);
      calloutTimerRef.current = window.setTimeout(() => {
        calloutTimerRef.current = null;
        setCalloutFx(null);
      }, 950);
    }
  }, [snapshot]);

  // Track which seat dropped the most recent discard so it stands out on the table.
  useEffect(() => {
    if (!snapshot || phase !== 'playing') {
      prevDiscardsRef.current = null;
      setLatestDiscardSeat(null);
      return;
    }
    const lengths: [number, number, number, number] = [
      snapshot.players?.[0]?.discards?.length ?? 0,
      snapshot.players?.[1]?.discards?.length ?? 0,
      snapshot.players?.[2]?.discards?.length ?? 0,
      snapshot.players?.[3]?.discards?.length ?? 0,
    ];
    const prev = prevDiscardsRef.current;
    if (!prev || prev.matchId !== matchId || prev.roundNo !== roundNo) {
      prevDiscardsRef.current = { matchId, roundNo, lengths };
      if (snapshot.lastDiscard) {
        setLatestDiscardSeat(snapshot.lastDiscard.seat);
      } else if (snapshot.lastEvent?.type === 'discard') {
        setLatestDiscardSeat(snapshot.lastEvent.seat);
      } else {
        setLatestDiscardSeat(null);
      }
      return;
    }

    const prevLengths = prev.lengths;
    prevDiscardsRef.current = { matchId, roundNo, lengths };
    let addedSeat: number | null = null;
    for (let s = 0; s < 4; s += 1) {
      if (lengths[s] > prevLengths[s]) {
        addedSeat = s;
      }
    }
    if (snapshot.lastDiscard) {
      setLatestDiscardSeat(snapshot.lastDiscard.seat);
    } else if (addedSeat !== null) {
      setLatestDiscardSeat(addedSeat);
    } else {
      setLatestDiscardSeat((cur) => (cur !== null && lengths[cur] < prevLengths[cur] ? null : cur));
    }
  }, [snapshot, matchId, roundNo, phase]);

  // A new match resets round numbers; make sure round 1's result modal can show again after "again".
  useEffect(() => {
    if (phase === 'playing' && roundNo === 1) {
      useGameStore.setState({ dismissedRound: null });
    }
  }, [phase, roundNo, matchId]);

  const handleConfirmDiscard = useCallback(() => {
    if (!canDiscard || selectedTile === null) return;
    if (sendAction('discard', { tile: selectedTile })) selectTile(null);
  }, [canDiscard, selectedTile, sendAction, selectTile]);

  // Desktop keyboard convenience: Enter discards selected tile, Escape cancels selection.
  useEffect(() => {
    if (!canDiscard || selectedTile === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        handleConfirmDiscard();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        selectTile(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canDiscard, selectedTile, handleConfirmDiscard, selectTile]);

  const zones = useMemo(() => {
    if (selfSeatOpt === undefined) return [];
    return [
      { position: 'top' as const, seat: (selfSeatOpt + 2) % 4 },
      { position: 'left' as const, seat: (selfSeatOpt + 3) % 4 },
      { position: 'right' as const, seat: (selfSeatOpt + 1) % 4 },
    ];
  }, [selfSeatOpt]);

  if (!snapshot) return null;

  const self = snapshot.self;
  const selfSeat = self.seat;
  const opts = self.options ?? [];
  const isHost = snapshot.hostSeat === selfSeat;
  const selfSeatView = snapshot.seats[selfSeat];
  const responding = snapshot.turnPhase === 'responding';
  const activeLatestSeat = snapshot.lastDiscard ? snapshot.lastDiscard.seat : latestDiscardSeat;
  const topSeat = (selfSeat + 2) % 4;
  const leftSeat = (selfSeat + 3) % 4;
  const rightSeat = (selfSeat + 1) % 4;
  const roundResult = snapshot.roundResult;
  const showRoundModal =
    snapshot.phase === 'round_end' && roundResult !== null && dismissedRound !== roundResult.roundNo;

  const highlightTile = selectedTile ?? hoveredTile;
  const activeTurnDir =
    snapshot.phase === 'playing' && snapshot.turnSeat >= 0
      ? positionOfSeat(snapshot.turnSeat, selfSeat)
      : null;

  const nameOf = (seat: number) => snapshot.seats[seat]?.name ?? `座位 ${seat + 1}`;

  let turnText = '等待中';
  if (snapshot.phase === 'round_end') {
    turnText = '本局结束，即将自动开始下一局…';
  } else if (responding && snapshot.lastDiscard) {
    turnText = `${nameOf(snapshot.lastDiscard.seat)} 打出 ${tileLabel(snapshot.lastDiscard.tile)}，等待响应`;
  } else if (snapshot.turnSeat >= 0) {
    turnText = snapshot.turnSeat === selfSeat ? '轮到你出牌' : `${nameOf(snapshot.turnSeat)} 正在出牌`;
  }

  const onTileClick = (tile: number) => {
    if (!canDiscard) {
      selectTile(null);
      return;
    }
    const decision = nextTapSelection(selectedTile, tile);
    if (decision.confirm) {
      if (sendAction('discard', { tile })) selectTile(null);
      return;
    }
    playSelect();
    selectTile(decision.selected);
  };

  const onDirectDiscard = (tile: number) => {
    if (!canDiscard) return;
    if (sendAction('discard', { tile })) selectTile(null);
  };

  const onAction = (kind: ActionKind, extra?: { tile?: number }) => {
    if (!canAct) return;
    sendAction(kind, extra);
    selectTile(null);
  };

  const onLeave = () => {
    leaveRoom();
    navigate('/');
  };

  const confirmEndMatch = () => {
    setConfirmEnd(false);
    sendEndMatch();
  };

  const renderCourtRiver = (pos: 'top' | 'left' | 'right' | 'bottom', seatIdx: number) => {
    const p = playerOf(snapshot, seatIdx);
    const isPending = responding && snapshot.lastDiscard?.seat === seatIdx;
    const isLatest = activeLatestSeat === seatIdx;
    return (
      <div
        className={`court-river court-river--${pos}${p.discards.length === 0 ? ' is-empty' : ''}`}
        data-seat={seatIdx}
      >
        <DiscardRiver
          tiles={p.discards}
          highlightPending={isPending}
          highlightLatest={isLatest}
          highlightTile={highlightTile}
          direction={pos}
          ownerName={nameOf(seatIdx)}
          className={`river--${pos}`}
        />
      </div>
    );
  };

  const drawKey =
    self.drawnTile !== null
      ? `${snapshot.roundNo}-${snapshot.wallLeft}-${self.melds.length}-${self.drawnTile}`
      : undefined;

  return (
    <div className="room-screen table-screen">
      <header className="table-topbar">
        <div className="table-topbar__left">
          <Brand compact to="/" />
          <span className="room-topbar__divider" aria-hidden="true" />
          <div className="room-code-chip">
            <span>房间</span>
            <strong data-testid="table-room-code">{snapshot.code}</strong>
          </div>
          <div className="round-chip" data-testid="round-chip">
            第 {snapshot.roundNo} 局
          </div>
        </div>
        <div className="table-topbar__center" aria-live="polite">
          <span className="table-topbar__turn">{turnText}</span>
        </div>
        <div className="table-topbar__right">
          <span className={`conn-chip conn-chip--${online ? 'online' : connection}`}>
            <span className="conn-chip__dot" aria-hidden="true" />
            {online ? '已连接' : connection === 'reconnecting' ? '重连中…' : '连接中…'}
          </span>
          <SoundButton />
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => setPhraseOpen(true)}
            data-testid="open-phrases"
          >
            💬 <span className="topbar-btn__label">快捷语</span>
          </button>
          {isHost && (
            <button
              type="button"
              className="btn btn--danger-ghost btn--sm"
              onClick={() => setConfirmEnd(true)}
              disabled={!online}
              data-testid="end-match"
            >
              结束并结算
            </button>
          )}
          <button type="button" className="btn btn--ghost btn--sm" onClick={onLeave} data-testid="leave-table">
            离开
          </button>
        </div>
      </header>

      <main className="table-board" data-testid="table-board">
        <TableEffects throwFx={throwFx} calloutFx={calloutFx} />

        {zones.map((z) => (
          <OpponentZone
            key={z.position}
            snapshot={snapshot}
            seatIndex={z.seat}
            position={z.position}
            clockOffset={clockOffset}
            highlightTile={highlightTile}
            dealing={dealing}
          />
        ))}

        <section className="table-center" aria-label="牌桌中央弃牌区">
          <div className="table-court" data-testid="table-court">
            {renderCourtRiver('top', topSeat)}
            {renderCourtRiver('left', leftSeat)}
            <div className="court-hub">
              <div
                className={`table-center__compass${activeTurnDir ? ` table-center__compass--turn-${activeTurnDir}` : ''}`}
                aria-hidden="true"
              >
                <span className={`compass-wind compass-wind--top${activeTurnDir === 'top' ? ' is-active' : ''}`}>
                  {seatWind(topSeat, snapshot.dealerSeat)}
                </span>
                <span className={`compass-wind compass-wind--right${activeTurnDir === 'right' ? ' is-active' : ''}`}>
                  {seatWind(rightSeat, snapshot.dealerSeat)}
                </span>
                <span className={`compass-wind compass-wind--bottom${activeTurnDir === 'bottom' ? ' is-active' : ''}`}>
                  {seatWind(selfSeat, snapshot.dealerSeat)}
                </span>
                <span className={`compass-wind compass-wind--left${activeTurnDir === 'left' ? ' is-active' : ''}`}>
                  {seatWind(leftSeat, snapshot.dealerSeat)}
                </span>
                <div className="table-center__disc">
                  <span className="table-center__label">余牌</span>
                  <strong
                    className={`table-center__wall${snapshot.wallLeft <= 16 ? ' is-low' : ''}`}
                    data-testid="wall-left"
                  >
                    {snapshot.wallLeft}
                  </strong>
                  <span className="table-center__unit">张</span>
                  <span className="table-center__round">第 {snapshot.roundNo} 局</span>
                </div>
              </div>
              {responding && snapshot.lastDiscard && (
                <div className="table-center__pending" data-testid="pending-discard">
                  <span className="pending-label">待响应</span>
                  <span className="pending-tile">
                    <TileFace tile={snapshot.lastDiscard.tile} />
                  </span>
                </div>
              )}
              <div className="table-center__turn" aria-live="polite">
                {turnText}
              </div>
            </div>
            {renderCourtRiver('right', rightSeat)}
            {renderCourtRiver('bottom', selfSeat)}
          </div>
        </section>

        <section className="zone zone--bottom" data-testid="zone-bottom" aria-label="我的区域">
          <div className="self-info-row">
            <PlayerBadge
              seat={selfSeatView}
              score={snapshot.totals[selfSeat] ?? 0}
              isDealer={snapshot.dealerSeat === selfSeat}
              isTurn={snapshot.turnSeat === selfSeat}
              isSelf
              position="bottom"
              clockOffset={clockOffset}
            />
            <div className="self-melds">
              <MeldGroup melds={self.melds} showConcealed highlightTile={highlightTile} compact />
            </div>
            <button
              type="button"
              className="btn btn--ghost btn--sm self-sort"
              onClick={() => {
                playSelect();
                toggleSort();
              }}
              data-testid="sort-hand"
              title="切换理牌顺序"
            >
              {sortMode === 'asc' ? '理牌 ↓' : '理牌 ↑'}
            </button>
          </div>

          <div className="self-play-row">
            <div className="hand-wrap">
              <Hand
                tiles={self.hand}
                drawnTile={self.drawnTile}
                selected={selectedTile}
                canDiscard={canDiscard}
                sortMode={sortMode}
                onTileClick={onTileClick}
                onDirectDiscard={onDirectDiscard}
                onHoverTile={setHoveredTile}
                dealing={dealing}
                drawKey={drawKey}
              />
            </div>
            <div className="action-wrap">
              <ActionBar
                self={self}
                clockOffset={clockOffset}
                canAct={online}
                selectedTile={selectedTile}
                onAction={onAction}
                onConfirmDiscard={handleConfirmDiscard}
                onCancelSelect={() => selectTile(null)}
              />
            </div>
          </div>
        </section>
      </main>

      {showRoundModal && roundResult && (
        <RoundResultModal
          result={roundResult}
          seats={snapshot.seats}
          selfSeat={selfSeat}
          isHost={isHost}
          canAct={online}
          onDismiss={() => dismissRound(roundResult.roundNo)}
          onEndMatch={() => setConfirmEnd(true)}
        />
      )}

      {confirmEnd && (
        <ConfirmDialog
          title="结束并结算？"
          message={
            <>
              <p>将按当前累计积分排名，并把已完成的牌局与最终结算写入战绩。</p>
              <p>
                如果本局还没结束，当前局不再结算自摸，但<strong>已经发生的杠分保留</strong>在累计分里。
              </p>
            </>
          }
          confirmLabel="结束并结算"
          cancelLabel="继续打牌"
          tone="danger"
          onConfirm={confirmEndMatch}
          onCancel={() => setConfirmEnd(false)}
        />
      )}

      <QuickPhrase
        open={phraseOpen}
        onClose={() => setPhraseOpen(false)}
        onSend={(id) => {
          if (sendPhrase(id)) setPhraseOpen(false);
        }}
        disabled={!online}
      />
    </div>
  );
}
