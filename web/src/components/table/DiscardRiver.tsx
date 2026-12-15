import { TileFace } from '../tiles';

export interface DiscardRiverProps {
  tiles: number[];
  /** Marks the last tile as the pending discard awaiting responses. */
  highlightPending?: boolean;
  className?: string;
}

/** A player's discard river, laid out in rows of six tiles. */
export function DiscardRiver({ tiles, highlightPending = false, className }: DiscardRiverProps) {
  if (!tiles || tiles.length === 0) {
    return <div className={`river river--empty${className ? ` ${className}` : ''}`} aria-label="牌河（暂无弃牌）" />;
  }
  return (
    <div className={`river${className ? ` ${className}` : ''}`} aria-label={`牌河，共 ${tiles.length} 张`} data-testid="river">
      {tiles.map((tile, idx) => {
        const pending = highlightPending && idx === tiles.length - 1;
        return (
          <span
            key={`${tile}-${idx}`}
            className={`river__tile${pending ? ' is-pending' : ''}`}
            data-tile={tile}
            title={pending ? '待响应' : undefined}
          >
            <TileFace tile={tile} />
          </span>
        );
      })}
    </div>
  );
}
