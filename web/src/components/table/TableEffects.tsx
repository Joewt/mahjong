import { tileLabel } from '../../lib/tiles';
import { TileFace } from '../tiles';

export type SeatPosition = 'top' | 'left' | 'right' | 'bottom';

export interface ThrowEffect {
  key: string;
  position: SeatPosition;
  tile: number;
  playerName: string;
}

export interface CalloutEffect {
  key: string;
  position: SeatPosition;
  text: string;
  tone: 'peng' | 'gang' | 'win';
}

export interface TableEffectsProps {
  throwFx: ThrowEffect | null;
  calloutFx: CalloutEffect | null;
}

/**
 * Pure visual overlay inside the table board showing the freshly slapped
 * discard flyout tile and bold seal callouts for Peng / Kong / Self-Draw Win.
 */
export function TableEffects({ throwFx, calloutFx }: TableEffectsProps) {
  if (!throwFx && !calloutFx) return null;
  return (
    <div className="table-fx" aria-hidden="true">
      {throwFx && (
        <div
          key={throwFx.key}
          className={`throw-card throw-card--${throwFx.position}`}
          data-testid="throw-fx"
        >
          <span className="throw-card__tile">
            <TileFace tile={throwFx.tile} />
          </span>
          <span className="throw-card__caption">
            {throwFx.playerName} · {tileLabel(throwFx.tile)}
          </span>
        </div>
      )}
      {calloutFx && (
        <div
          key={calloutFx.key}
          className={`callout-stamp callout-stamp--${calloutFx.position} callout-stamp--${calloutFx.tone}`}
          data-testid="callout-fx"
        >
          <span>{calloutFx.text}</span>
        </div>
      )}
    </div>
  );
}
