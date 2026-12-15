import { useMemo } from 'react';
import type { SortMode } from '../../stores/gameStore';
import { tileLabel } from '../../lib/tiles';
import { TileFace } from '../tiles';

export interface HandProps {
  tiles: number[];
  drawnTile: number | null;
  selected: number | null;
  canDiscard: boolean;
  sortMode: SortMode;
  onTileClick: (tile: number) => void;
}

/**
 * The local player's hand. Tiles are sorted ascending or descending ("整理"
 * toggles the order). Tapping selects a tile; tapping the selected tile again
 * confirms discard (handled by the parent's onTileClick).
 */
export function Hand({ tiles, drawnTile, selected, canDiscard, sortMode, onTileClick }: HandProps) {
  const shown = useMemo(
    () => [...tiles].sort((a, b) => (sortMode === 'asc' ? a - b : b - a)),
    [tiles, sortMode],
  );
  return (
    <div
      className={`hand${canDiscard ? ' hand--active' : ''}${sortMode === 'desc' ? ' hand--reversed' : ''}`}
      data-testid="self-hand"
      aria-label="我的手牌"
    >
      {shown.map((tile, idx) => {
        const isSelected = canDiscard && selected === tile;
        const isDrawn = drawnTile !== null && tile === drawnTile && canDiscard;
        return (
          <button
            key={`${tile}-${idx}`}
            type="button"
            className={`tile-button hand-tile${isSelected ? ' is-selected' : ''}${isDrawn ? ' is-drawn' : ''}${canDiscard ? ' is-clickable' : ''}`}
            onClick={() => onTileClick(tile)}
            disabled={!canDiscard}
            aria-label={tileLabel(tile)}
            aria-pressed={isSelected}
            data-tile={tile}
            data-selected={isSelected ? 'true' : undefined}
            title={tileLabel(tile)}
          >
            <TileFace tile={tile} />
            {isDrawn && <span className="hand-tile__drawn-dot" aria-hidden="true" />}
            {isSelected && <span className="hand-tile__check" aria-hidden="true">✓</span>}
          </button>
        );
      })}
      {tiles.length === 0 && <div className="hand__empty">暂无手牌</div>}
    </div>
  );
}
