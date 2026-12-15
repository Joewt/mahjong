import type { SeatView } from '../../lib/protocol';
import { botLevelLabel } from '../../lib/phrases';
import { formatSigned, scoreTone } from '../../lib/format';
import { useRemainingMs } from '../../hooks/useCountdown';

export interface PlayerBadgeProps {
  seat: SeatView;
  score: number;
  isDealer: boolean;
  isTurn: boolean;
  isSelf?: boolean;
  position: 'top' | 'left' | 'right' | 'bottom';
  /** Server-client clock offset for the offline takeover countdown. */
  clockOffset?: number;
}

/** Name plate with host/dealer/robot/takeover/offline markers and score. */
export function PlayerBadge({ seat, score, isDealer, isTurn, isSelf = false, position, clockOffset = 0 }: PlayerBadgeProps) {
  const name = seat.name || '空位';
  const takeoverRemaining = useRemainingMs(seat.takeoverAt ?? 0, clockOffset);
  const initial = seat.kind === 'bot' ? '机' : name.slice(0, 1);
  const offline = seat.kind === 'human' && !seat.connected;
  const tone = scoreTone(score);
  const takeoverSeconds = Math.max(0, Math.ceil(takeoverRemaining / 1000));
  const takeoverLabel = seat.takeoverAt
    ? takeoverSeconds > 0
      ? `离线 ${Math.floor(takeoverSeconds / 60)}:${String(takeoverSeconds % 60).padStart(2, '0')}`
      : '离线 · 即将托管'
    : '离线';
  return (
    <div
      className={`badge badge--${position}${isTurn ? ' is-turn' : ''}${offline ? ' is-offline' : ''}${isSelf ? ' is-self' : ''}`}
      data-testid={`seat-badge-${seat.seat}`}
    >
      <div className={`badge__avatar${seat.kind === 'bot' ? ' badge__avatar--bot' : ''}`} aria-hidden="true">
        {initial}
      </div>
      <div className="badge__body">
        <div className="badge__name-row">
          <span className="badge__name" title={name}>
            {name}
          </span>
          {isSelf && <span className="pill pill--you">你</span>}
          {isDealer && <span className="pill pill--dealer" title="庄家">庄</span>}
          {seat.isHost && <span className="pill pill--host" title="房主">房主</span>}
          {seat.kind === 'bot' && (
            <span className={`pill pill--bot pill--bot-${seat.botLevel ?? 'normal'}`}>{botLevelLabel(seat.botLevel)}</span>
          )}
          {seat.takeover && <span className="pill pill--takeover" title="掉线超过 120 秒，由机器人托管">托管中</span>}
          {offline && !seat.takeover && (
            <span
              className="pill pill--offline"
              title={
                seat.takeoverAt
                  ? `掉线超过 120 秒将由机器人托管${takeoverSeconds > 0 ? `（剩余 ${Math.floor(takeoverSeconds / 60)} 分 ${takeoverSeconds % 60} 秒）` : ''}`
                  : '玩家离线，座位与手牌保留'
              }
            >
              {takeoverLabel}
            </span>
          )}
        </div>
        <div className="badge__meta">
          <span className={`badge__score badge__score--${tone}`} data-testid={`seat-score-${seat.seat}`}>
            {formatSigned(score)}
          </span>
          <span className="badge__meta-sep">分</span>
          {isTurn && <span className="badge__turn-dot" aria-label="当前回合" />}
        </div>
      </div>
    </div>
  );
}
