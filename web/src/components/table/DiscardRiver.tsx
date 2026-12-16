import { tileLabel } from '../../lib/tiles';
import { TileFace } from '../tiles';

export interface DiscardRiverProps {
  tiles: number[];
  /** Marks the last tile as the pending discard awaiting responses. */
  highlightPending?: boolean;
  /** Marks the last tile as the most recent discard on the table. */
  highlightLatest?: boolean;
  /** Highlights all tiles matching this kind (selected/hovered tile in hand). */
  highlightTile?: number | null;
  /** Seat side on screen for directional slide-in animation. */
  direction?: 'top' | 'bottom' | 'left' | 'right';
  ownerName?: string;
  className?: string;
}

/** A player's discard river rendered on the table felt. */
export function DiscardRiver({
  tiles,
  highlightPending = false,
  highlightLatest = false,
  highlightTile = null,
  direction,
  ownerName,
  className,
}: DiscardRiverProps) {
  const prefix = ownerName ? `${ownerName}的弃牌` : '牌河';
  if (!tiles || tiles.length === 0) {
    return (
      <div
        className={`river river--empty${className ? ` ${className}` : ''}`}
        aria-label={`${prefix}（暂无弃牌）`}
      />
    );
  }
  return (
    <div
      className={`river${className ? ` ${className}` : ''}`}
      aria-label={`${prefix}，共 ${tiles.length} 张`}
      data-testid="river"
    >
      {tiles.map((tile, idx) => {
        const isLast = idx === tiles.length - 1;
        const pending = highlightPending && isLast;
        const latest = !pending && highlightLatest && isLast;
        const isSame = highlightTile !== null && tile === highlightTile;
        const label = tileLabel(tile);
        const cls = [
          'river__tile',
          pending ? 'is-pending' : '',
          latest ? 'is-latest' : '',
          (pending || latest) && direction ? `river__tile--from-${direction}` : '',
          isSame ? 'is-same' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return (
          <span
            key={`${tile}-${idx}`}
            className={cls}
            data-tile={tile}
            title={pending ? `${label}（待响应）` : label}
          >
            {(pending || latest) && (
              <span className="river__pointer" aria-hidden="true">
                ▼
              </span>
            )}
            <TileFace tile={tile} />
          </span>
        );
      })}
    </div>
  );
}
