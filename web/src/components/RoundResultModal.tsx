import type { RoundResultView, SeatView } from '../lib/protocol';
import { formatSigned, relativeSeatLabel, scoreTone } from '../lib/format';
import { tileLabel } from '../lib/tiles';
import { TileFace } from './tiles';
import { MeldGroup } from './table/MeldGroup';

export interface RoundResultModalProps {
  result: RoundResultView;
  seats: SeatView[];
  selfSeat: number;
  isHost: boolean;
  canAct: boolean;
  onDismiss: () => void;
  onEndMatch: () => void;
}

/** Modal shown over the table when a round ends, before the next round starts. */
export function RoundResultModal({
  result,
  seats,
  selfSeat,
  isHost,
  canAct,
  onDismiss,
  onEndMatch,
}: RoundResultModalProps) {
  const winner = result.isDraw ? null : seats.find((s) => s.seat === result.winnerSeat);
  const selfDelta = result.scoreDeltas[selfSeat] ?? 0;
  return (
    <div className="modal-backdrop" role="presentation" data-testid="round-result-modal">
      <div className={`modal round-result${result.isDraw ? ' round-result--draw' : ''}`} role="dialog" aria-modal="true" aria-label={`第 ${result.roundNo} 局结果`}>
        <div className="round-result__ribbon">
          第 {result.roundNo} 局 · 庄家 {seats[result.dealerSeat]?.name ?? `座位 ${result.dealerSeat + 1}`}
        </div>
        {result.isDraw ? (
          <div className="round-result__hero">
            <div className="round-result__icon" aria-hidden="true">
              荒
            </div>
            <div>
              <h2 className="round-result__title">荒庄</h2>
              <p className="round-result__sub">牌墙已摸完，本局流局，不查听、不额外赔付。</p>
            </div>
          </div>
        ) : (
          <div className="round-result__hero">
            <div className="round-result__icon" aria-hidden="true">🀄</div>
            <div>
              <h2 className="round-result__title">
                {winner?.name ?? `座位 ${result.winnerSeat + 1}`}
                {result.winnerSeat === selfSeat ? '（你）' : ''} 自摸
              </h2>
              <div className="round-result__tags">
                <span className="result-tag result-tag--win result-tag--big">{result.handName}</span>
                <span className="fan-pill">{result.fan} 番</span>
                <span className="round-result__pay">三家各付 {result.fan} 分</span>
              </div>
            </div>
          </div>
        )}

        {!result.isDraw && result.winningHand && result.winningHand.length > 0 && (
          <div className="winner-hand" aria-label="胡牌牌型">
            <div className="winner-hand__concealed">
              {result.winningHand.map((tile, i) => (
                <span key={i} className="winner-hand__tile" data-tile={tile} title={tileLabel(tile)}>
                  <TileFace tile={tile} />
                </span>
              ))}
            </div>
            {result.winningMelds && result.winningMelds.length > 0 && (
              <div className="winner-hand__melds">
                <MeldGroup melds={result.winningMelds} showConcealed compact />
              </div>
            )}
          </div>
        )}

        <div className="score-table" role="table" aria-label="本局得分">
          <div className="score-table__row score-table__row--head" role="row">
            <span role="columnheader">玩家</span>
            <span role="columnheader">本局</span>
            <span role="columnheader">累计</span>
          </div>
          {seats.map((s, i) => {
            const delta = result.scoreDeltas[i] ?? 0;
            const total = result.totals[i] ?? 0;
            const isWinner = !result.isDraw && result.winnerSeat === i;
            return (
              <div
                key={i}
                className={`score-table__row${isWinner ? ' is-winner' : ''}${i === selfSeat ? ' is-self' : ''}`}
                role="row"
                data-seat={i}
              >
                <span className="score-table__name" role="cell">
                  <span className="score-table__avatar" aria-hidden="true">
                    {s.kind === 'bot' ? '机' : (s.name ?? '?').slice(0, 1)}
                  </span>
                  <span className="score-table__name-text">
                    {s.name ?? `座位 ${i + 1}`}
                    <small>
                      {i === selfSeat ? '你' : relativeSeatLabel(i, selfSeat)}
                      {s.kind === 'bot' ? ' · 机器人' : ''}
                    </small>
                  </span>
                </span>
                <strong className={`score-table__delta score--${scoreTone(delta)}`} role="cell">
                  {formatSigned(delta)}
                </strong>
                <strong className={`score-table__total score--${scoreTone(total)}`} role="cell">
                  {formatSigned(total)}
                </strong>
              </div>
            );
          })}
        </div>
        <p className="round-result__footnote">
          {selfDelta > 0
            ? `本局你赢了 ${selfDelta} 分！`
            : selfDelta < 0
              ? `本局你付了 ${Math.abs(selfDelta)} 分，下一局再战。`
              : '本局你持平，下一局见分晓。'}
          下一局将自动开始（胡牌者坐庄，荒庄连庄）。
        </p>
        <div className="modal__actions round-result__actions">
          {isHost && (
            <button type="button" className="btn btn--danger-ghost" onClick={onEndMatch} data-action="end-match-modal">
              结束并结算
            </button>
          )}
          <button
            type="button"
            className="btn btn--primary"
            onClick={onDismiss}
            disabled={!canAct}
            data-action="dismiss-result"
          >
            继续
          </button>
        </div>
      </div>
    </div>
  );
}
