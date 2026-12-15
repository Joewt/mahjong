import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Brand } from '../components/Brand';
import { ConfirmDialog } from '../components/Overlays';
import { RoundResultModal } from '../components/RoundResultModal';
import { ActionBar } from '../components/table/ActionBar';
import { DiscardRiver } from '../components/table/DiscardRiver';
import { Hand } from '../components/table/Hand';
import { MeldGroup } from '../components/table/MeldGroup';
import { PlayerBadge } from '../components/table/PlayerBadge';
import { QuickPhrase } from '../components/table/QuickPhrase';
import { TileBack, TileFace } from '../components/tiles';
import { tileLabel } from '../lib/tiles';
import type { ActionKind, PlayerView, SeatView, Snapshot } from '../lib/protocol';
import { nextTapSelection, useGameStore } from '../stores/gameStore';
import { useRoomStore } from '../stores/roomStore';

function emptyPlayer(seat: number): PlayerView {
  return { seat, handCount: 0, melds: [], discards: [] };
}

function playerOf(snapshot: Snapshot, seat: number): PlayerView {
  return snapshot.players?.[seat] ?? emptyPlayer(seat);
}

function OpponentZone({
  snapshot,
  seatIndex,
  position,
  clockOffset,
}: {
  snapshot: Snapshot;
  seatIndex: number;
  position: 'top' | 'left' | 'right';
  clockOffset: number;
}) {
  const seat: SeatView = snapshot.seats[seatIndex];
  const player = playerOf(snapshot, seatIndex);
  const isTurn = snapshot.turnSeat === seatIndex;
  const pending = snapshot.turnPhase === 'responding' && snapshot.lastDiscard?.seat === seatIndex;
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
        <div className={`backs backs--${position}`} aria-label={`${seat.name ?? '玩家'} 手牌 ${player.handCount} 张`}>
          {Array.from({ length: player.handCount }).map((_, i) => (
            <span key={i} className="back-tile">
              <TileBack label="手牌牌背" />
            </span>
          ))}
        </div>
        <MeldGroup melds={player.melds} compact />
      </div>
      <div className="zone__river">
        <DiscardRiver tiles={player.discards} highlightPending={pending} />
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

  const version = snapshot?.version ?? 0;
  const phase = snapshot?.phase;
  const turnSeat = snapshot?.turnSeat ?? -1;
  const roundNo = snapshot?.roundNo ?? 0;
  const matchId = snapshot?.matchId ?? 0;

  // Clear the tile selection whenever the table state advances.
  useEffect(() => {
    selectTile(null);
  }, [version, turnSeat, phase, selectTile]);

  // A new match resets round numbers; make sure round 1's result modal can
  // show again after "again".
  useEffect(() => {
    if (phase === 'playing' && roundNo === 1) {
      useGameStore.setState({ dismissedRound: null });
    }
  }, [phase, roundNo, matchId]);

  const zones = useMemo(() => {
    if (!snapshot) return [];
    const self = snapshot.self.seat;
    return [
      { position: 'top' as const, seat: (self + 2) % 4 },
      { position: 'left' as const, seat: (self + 3) % 4 },
      { position: 'right' as const, seat: (self + 1) % 4 },
    ];
  }, [snapshot]);

  if (!snapshot) return null;

  const self = snapshot.self;
  const selfSeat = self.seat;
  const opts = self.options ?? [];
  const online = connection === 'connected';
  const canAct = online && snapshot.phase === 'playing';
  const canDiscard = canAct && opts.some((o) => o.kind === 'discard');
  const isHost = snapshot.hostSeat === selfSeat;
  const selfPlayer = playerOf(snapshot, selfSeat);
  const selfSeatView = snapshot.seats[selfSeat];
  const responding = snapshot.turnPhase === 'responding';
  const pendingOnSelf = responding && snapshot.lastDiscard?.seat === selfSeat;
  const roundResult = snapshot.roundResult;
  const showRoundModal =
    snapshot.phase === 'round_end' && roundResult !== null && dismissedRound !== roundResult.roundNo;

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
    selectTile(decision.selected);
  };

  const onConfirmDiscard = () => {
    if (!canDiscard || selectedTile === null) return;
    if (sendAction('discard', { tile: selectedTile })) selectTile(null);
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
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => setPhraseOpen(true)}
            data-testid="open-phrases"
          >
            💬 快捷语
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
        {zones.map((z) => (
          <OpponentZone key={z.position} snapshot={snapshot} seatIndex={z.seat} position={z.position} clockOffset={clockOffset} />
        ))}

        <section className="table-center" aria-label="牌桌中央信息">
          <div className="table-center__compass" aria-hidden="true">
            <span className="compass-wind compass-wind--top">东</span>
            <span className="compass-wind compass-wind--right">南</span>
            <span className="compass-wind compass-wind--bottom">西</span>
            <span className="compass-wind compass-wind--left">北</span>
            <div className="table-center__disc">
              <span className="table-center__label">余牌</span>
              <strong className="table-center__wall" data-testid="wall-left">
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
              <MeldGroup melds={self.melds} showConcealed compact />
            </div>
            <div className="self-river">
              <span className="zone-label">我的牌河</span>
              <DiscardRiver tiles={selfPlayer.discards} highlightPending={pendingOnSelf} />
            </div>
            <button
              type="button"
              className="btn btn--ghost btn--sm self-sort"
              onClick={toggleSort}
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
              />
            </div>
            <div className="action-wrap">
              <ActionBar
                self={self}
                clockOffset={clockOffset}
                canAct={online}
                selectedTile={selectedTile}
                onAction={onAction}
                onConfirmDiscard={onConfirmDiscard}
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
