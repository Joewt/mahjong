import { useEffect, useRef } from 'react';
import type { ActionKind, Option, SelfView } from '../../lib/protocol';
import { playTick } from '../../lib/sound';
import { tileLabel, tileShort } from '../../lib/tiles';
import { useRemainingMs } from '../../hooks/useCountdown';
import { clampPercent } from '../../lib/format';

export interface ActionBarProps {
  self: SelfView;
  clockOffset: number;
  /** WebSocket connected and welcome received. */
  canAct: boolean;
  selectedTile: number | null;
  onAction: (kind: ActionKind, extra?: { tile?: number }) => void;
  onConfirmDiscard: () => void;
  onCancelSelect: () => void;
}

function withTile(opts: Option[], kind: ActionKind): Option[] {
  return opts.filter((o) => o.kind === kind && o.tile !== undefined);
}

/**
 * Contextual action bar. It only renders buttons for the options delivered by
 * the server; the rules engine is never duplicated in the browser.
 */
export function ActionBar({
  self,
  clockOffset,
  canAct,
  selectedTile,
  onAction,
  onConfirmDiscard,
  onCancelSelect,
}: ActionBarProps) {
  const opts = self.options ?? [];
  const remaining = useRemainingMs(self.deadlineAt, clockOffset);
  const hasDecision = opts.length > 0;
  const seconds = Math.max(0, Math.ceil(remaining / 1000));
  const urgent = remaining > 0 && remaining <= 5000;
  const lastTickSecRef = useRef<number | null>(null);

  useEffect(() => {
    if (!hasDecision || !canAct || !urgent || seconds < 1 || seconds > 5) {
      lastTickSecRef.current = null;
      return;
    }
    if (lastTickSecRef.current !== seconds) {
      lastTickSecRef.current = seconds;
      playTick();
    }
  }, [hasDecision, canAct, urgent, seconds]);

  if (!hasDecision) {
    return (
      <div className="action-bar action-bar--waiting" data-testid="action-bar" aria-live="polite">
        <span className="action-bar__spinner" aria-hidden="true" />
        <span>等待中</span>
      </div>
    );
  }

  const disabled = !canAct || remaining <= 0;
  const pct = self.timeoutMs > 0 ? clampPercent((remaining / self.timeoutMs) * 100) : 0;
  const R = 17;
  const C = 2 * Math.PI * R;
  const dash = C * (1 - pct / 100);

  const selfDraw = opts.some((o) => o.kind === 'self_draw');
  const angangs = withTile(opts, 'angang');
  const bugangs = withTile(opts, 'bugang');
  const hasDiscard = opts.some((o) => o.kind === 'discard');
  const peng = opts.some((o) => o.kind === 'peng');
  const minggangs = withTile(opts, 'minggang');
  const pass = opts.some((o) => o.kind === 'pass');
  const responding = peng || minggangs.length > 0 || pass;

  return (
    <div
      className={`action-bar${urgent ? ' action-bar--urgent' : ''}`}
      data-testid="action-bar"
      data-turn-phase={responding ? 'responding' : 'acting'}
    >
      <div className="action-bar__timer" data-testid="countdown" aria-label={`剩余 ${seconds} 秒`}>
        <svg viewBox="0 0 44 44" className="countdown-ring" aria-hidden="true">
          <circle cx="22" cy="22" r={R} className="countdown-ring__track" />
          <circle
            cx="22"
            cy="22"
            r={R}
            className="countdown-ring__value"
            strokeDasharray={`${C} ${C}`}
            strokeDashoffset={dash}
          />
        </svg>
        <span className={`countdown-ring__text${urgent ? ' is-urgent' : ''}`}>{seconds}</span>
      </div>

      <div className="action-bar__buttons">
        {selfDraw && (
          <button
            type="button"
            className="btn btn--gold btn--action"
            data-action="self_draw"
            disabled={disabled}
            onClick={() => onAction('self_draw')}
          >
            <span className="btn__emoji" aria-hidden="true">🏆</span> 自摸
          </button>
        )}
        {angangs.map((o) => (
          <button
            key={`angang-${o.tile}`}
            type="button"
            className="btn btn--secondary btn--action"
            data-action="angang"
            data-tile={o.tile}
            disabled={disabled}
            onClick={() => onAction('angang', { tile: o.tile })}
          >
            暗杠 {tileShort(o.tile as number)}
          </button>
        ))}
        {bugangs.map((o) => (
          <button
            key={`bugang-${o.tile}`}
            type="button"
            className="btn btn--secondary btn--action"
            data-action="bugang"
            data-tile={o.tile}
            disabled={disabled}
            onClick={() => onAction('bugang', { tile: o.tile })}
          >
            补杠 {tileShort(o.tile as number)}
          </button>
        ))}
        {responding && peng && (
          <button
            type="button"
            className="btn btn--primary btn--action"
            data-action="peng"
            disabled={disabled}
            onClick={() => onAction('peng')}
          >
            碰
          </button>
        )}
        {responding &&
          minggangs.map((o) => (
            <button
              key={`minggang-${o.tile}`}
              type="button"
              className="btn btn--primary btn--action"
              data-action="minggang"
              data-tile={o.tile}
              disabled={disabled}
              onClick={() => onAction('minggang', { tile: o.tile })}
            >
              杠
            </button>
          ))}
        {responding && pass && (
          <button
            type="button"
            className="btn btn--secondary btn--action btn--pass"
            data-action="pass"
            disabled={disabled}
            onClick={() => onAction('pass')}
          >
            过
          </button>
        )}
        {hasDiscard && selectedTile !== null && (
          <>
            <button
              type="button"
              className={`btn btn--action ${selfDraw ? 'btn--primary' : 'btn--gold'}`}
              data-action="discard"
              disabled={disabled}
              onClick={onConfirmDiscard}
            >
              出牌 · {tileLabel(selectedTile)}
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--action btn--cancel"
              onClick={onCancelSelect}
              aria-label="取消选牌"
            >
              取消
            </button>
          </>
        )}
        {hasDiscard && selectedTile === null && (
          <button type="button" className="btn btn--secondary btn--action" data-action="discard" disabled>
            出牌
          </button>
        )}
      </div>

      {hasDiscard && selectedTile === null && !responding && (
        <div className="action-bar__hint">点选手牌，再点一次或按“出牌”确认</div>
      )}
      <div className="action-bar__progress" aria-hidden="true">
        <span className={urgent ? 'is-urgent' : ''} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
