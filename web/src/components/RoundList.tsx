import type { RoundResultView } from '../lib/protocol';
import { formatSigned, scoreTone } from '../lib/format';

export interface RoundSeat {
  seat: number;
  name: string;
  isBot?: boolean;
}

export function roundOutcomeLabel(round: RoundResultView, seats: RoundSeat[]): string {
  if (round.isDraw || round.winnerSeat < 0) return '荒庄';
  const winner = seats.find((s) => s.seat === round.winnerSeat);
  return `${winner?.name ?? `座位 ${round.winnerSeat + 1}`} 自摸`;
}

/** Compact list of completed rounds shared by settlement and history pages. */
export function RoundList({ rounds, seats }: { rounds: RoundResultView[]; seats: RoundSeat[] }) {
  if (!rounds || rounds.length === 0) {
    return <div className="empty-note">暂无已完成的牌局记录</div>;
  }
  return (
    <div className="round-list" data-testid="round-list">
      {rounds.map((r) => {
        const dealer = seats.find((s) => s.seat === r.dealerSeat);
        return (
          <div key={r.roundNo} className={`round-row${r.isDraw ? ' round-row--draw' : ''}`} data-round={r.roundNo}>
            <div className="round-row__head">
              <span className="round-row__no">第 {r.roundNo} 局</span>
              <span className="round-row__dealer">庄家 · {dealer?.name ?? `座位 ${r.dealerSeat + 1}`}</span>
            </div>
            <div className="round-row__outcome">
              {r.isDraw ? (
                <span className="result-tag result-tag--draw">荒庄</span>
              ) : (
                <>
                  <span className="result-tag result-tag--win">{r.handName || '自摸'}</span>
                  <span className="round-row__winner">
                    {roundOutcomeLabel(r, seats)}
                    <em>{r.fan} 番</em>
                  </span>
                </>
              )}
            </div>
            <div className="round-row__scores">
              {seats.map((s) => {
                const delta = r.scoreDeltas[s.seat] ?? 0;
                return (
                  <span key={s.seat} className={`score-chip score-chip--${scoreTone(delta)}`}>
                    <span className="score-chip__name">{s.name}</span>
                    <strong>{formatSigned(delta)}</strong>
                  </span>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
