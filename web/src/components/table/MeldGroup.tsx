import type { MeldView } from '../../lib/protocol';
import { tileShort } from '../../lib/tiles';
import { TileBack, TileFace } from '../tiles';

const MELD_LABELS: Record<MeldView['kind'], string> = {
  peng: '碰',
  ming_gang: '明杠',
  an_gang: '暗杠',
  bu_gang: '补杠',
};

export interface MeldGroupProps {
  melds: MeldView[];
  /** True for the local player's own melds (concealed kong faces visible). */
  showConcealed?: boolean;
  compact?: boolean;
  /** Highlights visible meld tiles matching this kind (selected/hovered tile in hand). */
  highlightTile?: number | null;
}

/** Renders exposed melds (peng / direct kong / concealed kong / added kong). */
export function MeldGroup({
  melds,
  showConcealed = false,
  compact = false,
  highlightTile = null,
}: MeldGroupProps) {
  if (!melds || melds.length === 0) return null;
  return (
    <div className={`melds${compact ? ' melds--compact' : ''}`} data-testid="melds">
      {melds.map((meld, idx) => {
        const label = MELD_LABELS[meld.kind] ?? meld.kind;
        const count = meld.kind === 'peng' ? 3 : 4;
        const tiles = [];
        for (let i = 0; i < count; i++) {
          const concealed = meld.kind === 'an_gang' && !showConcealed && i < 3;
          const isSame = !concealed && highlightTile !== null && meld.tile === highlightTile;
          tiles.push(
            <span key={i} className={`meld__tile${isSame ? ' is-same' : ''}`}>
              {concealed ? <TileBack label="暗杠牌背" /> : <TileFace tile={meld.tile} />}
            </span>,
          );
        }
        return (
          <div
            key={`${meld.kind}-${meld.tile}-${idx}`}
            className={`meld meld--${meld.kind}`}
            role="group"
            aria-label={`${label} ${tileShort(meld.tile)}`}
            title={`${label} ${tileShort(meld.tile)}`}
          >
            <div className="meld__tiles">{tiles}</div>
            <span className="meld__tag">{label}</span>
          </div>
        );
      })}
    </div>
  );
}
