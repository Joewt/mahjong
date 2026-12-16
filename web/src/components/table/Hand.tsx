import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { SortMode } from '../../stores/gameStore';
import { tileLabel } from '../../lib/tiles';
import { TileFace } from '../tiles';

export interface ArrangedTile {
  tile: number;
  isDrawn: boolean;
}

/**
 * Arranges the local player's hand so a newly drawn tile (at most one copy)
 * sits separately on the right end while the remaining tiles stay sorted.
 */
export function arrangeHandTiles(
  tiles: readonly number[],
  drawnTile: number | null,
  sortMode: SortMode,
): ArrangedTile[] {
  let drawnRemoved = false;
  const base: number[] = [];
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i]!;
    if (!drawnRemoved && drawnTile !== null && t === drawnTile) {
      drawnRemoved = true;
      continue;
    }
    base.push(t);
  }
  base.sort((a, b) => (sortMode === 'asc' ? a - b : b - a));
  const out: ArrangedTile[] = base.map((tile) => ({ tile, isDrawn: false }));
  if (drawnRemoved && drawnTile !== null) {
    out.push({ tile: drawnTile, isDrawn: true });
  }
  return out;
}

export interface HandProps {
  tiles: number[];
  drawnTile: number | null;
  selected: number | null;
  canDiscard: boolean;
  sortMode: SortMode;
  onTileClick: (tile: number) => void;
  onDirectDiscard?: (tile: number) => void;
  onHoverTile?: (tile: number | null) => void;
  dealing?: boolean;
  drawKey?: string;
}

interface DragState {
  pointerId: number;
  slotIdx: number;
  tile: number;
  startX: number;
  startY: number;
  dy: number;
  mode: 'pending' | 'drag' | 'scroll';
}

const DRAG_DISCARD_THRESHOLD_PX = -44;
const DRAG_MIN_CLAMP_PX = -96;
const DRAG_MAX_CLAMP_PX = 6;

/**
 * The local player's hand. Supports tap-to-select + tap-again-to-discard,
 * confirmation button, AND upward swipe/drag-to-discard for realistic table feel.
 */
export function Hand({
  tiles,
  drawnTile,
  selected,
  canDiscard,
  sortMode,
  onTileClick,
  onDirectDiscard,
  onHoverTile,
  dealing = false,
  drawKey,
}: HandProps) {
  const arranged = useMemo(
    () => arrangeHandTiles(tiles, drawnTile, sortMode),
    [tiles, drawnTile, sortMode],
  );

  const [activeSlot, setActiveSlot] = useState<number | null>(null);
  const [dragVisual, setDragVisual] = useState<{ slotIdx: number; dy: number } | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickSlotRef = useRef<number | null>(null);

  useEffect(() => {
    if (selected === null || !canDiscard) {
      setActiveSlot(null);
      dragRef.current = null;
      setDragVisual(null);
    }
  }, [selected, canDiscard]);

  useEffect(() => {
    setActiveSlot(null);
    dragRef.current = null;
    setDragVisual(null);
  }, [sortMode, tiles.length]);

  const handlePointerDown = (e: PointerEvent<HTMLButtonElement>, slotIdx: number, tile: number) => {
    if (!canDiscard) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    dragRef.current = {
      pointerId: e.pointerId,
      slotIdx,
      tile,
      startX: e.clientX,
      startY: e.clientY,
      dy: 0,
      mode: 'pending',
    };
  };

  const handlePointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const cur = dragRef.current;
    if (!cur || cur.pointerId !== e.pointerId || cur.mode === 'scroll') return;

    const dx = e.clientX - cur.startX;
    const dy = e.clientY - cur.startY;
    if (cur.mode === 'pending') {
      if (Math.hypot(dx, dy) < 8) return;
      if (dy < -6 && Math.abs(dy) > Math.abs(dx) * 1.15) {
        cur.mode = 'drag';
        setActiveSlot(cur.slotIdx);
        try {
          e.currentTarget.setPointerCapture?.(e.pointerId);
        } catch {
          // ignore if capture unsupported
        }
      } else {
        cur.mode = 'scroll';
        return;
      }
    }

    const clampedDy = Math.max(DRAG_MIN_CLAMP_PX, Math.min(DRAG_MAX_CLAMP_PX, dy));
    cur.dy = clampedDy;
    setDragVisual({ slotIdx: cur.slotIdx, dy: clampedDy });
  };

  const finishPointerDrag = (e: PointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const cur = dragRef.current;
    if (!cur || cur.pointerId !== e.pointerId) return;
    dragRef.current = null;

    if (cur.mode === 'drag') {
      suppressClickSlotRef.current = cur.slotIdx;
      const finalDy = cur.dy;
      setDragVisual(null);
      try {
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture?.(e.pointerId);
        }
      } catch {
        // ignore
      }
      if (!cancelled && finalDy <= DRAG_DISCARD_THRESHOLD_PX) {
        if (onDirectDiscard) {
          onDirectDiscard(cur.tile);
        } else {
          onTileClick(cur.tile);
        }
      } else if (!cancelled && selected !== cur.tile) {
        setActiveSlot(cur.slotIdx);
        onTileClick(cur.tile);
      }
    }
  };

  const handleTileButtonClick = (slotIdx: number, tile: number) => {
    if (suppressClickSlotRef.current === slotIdx) {
      suppressClickSlotRef.current = null;
      return;
    }
    suppressClickSlotRef.current = null;
    if (!canDiscard) return;
    setActiveSlot(slotIdx);
    onTileClick(tile);
  };

  // Fallback selected slot: if parent selected a tile without activeSlot matching, highlight first match.
  const fallbackSelectedSlot = useMemo(() => {
    if (!canDiscard || selected === null) return -1;
    if (activeSlot !== null && arranged[activeSlot]?.tile === selected) {
      return activeSlot;
    }
    return arranged.findIndex((item) => item.tile === selected);
  }, [canDiscard, selected, activeSlot, arranged]);

  return (
    <div
      className={`hand${canDiscard ? ' hand--active' : ''}${sortMode === 'desc' ? ' hand--reversed' : ''}${dealing ? ' hand--dealing' : ''}`}
      data-testid="self-hand"
      aria-label="我的手牌"
    >
      {arranged.map((item, idx) => {
        const { tile, isDrawn } = item;
        const isSelected = canDiscard && fallbackSelectedSlot === idx;
        const isDragging = dragVisual !== null && dragVisual.slotIdx === idx;
        const readyToDrop = isDragging && dragVisual.dy <= DRAG_DISCARD_THRESHOLD_PX;

        const style: CSSProperties | undefined = isDragging
          ? { transform: `translateY(${dragVisual.dy}px) rotate(-1.5deg)` }
          : dealing
            ? ({ '--deal-batch': Math.floor(idx / 4) } as CSSProperties)
            : undefined;

        const cls = [
          'tile-button',
          'hand-tile',
          isSelected ? 'is-selected' : '',
          isDrawn ? 'is-drawn hand-tile--drawn-gap' : '',
          canDiscard ? 'is-clickable' : '',
          isDragging ? 'is-dragging' : '',
          readyToDrop ? 'is-ready-drop' : '',
        ]
          .filter(Boolean)
          .join(' ');

        return (
          <button
            key={isDrawn ? `drawn-${drawKey ?? tile}` : `slot-${tile}-${idx}`}
            type="button"
            className={cls}
            style={style}
            onPointerDown={(e) => handlePointerDown(e, idx, tile)}
            onPointerMove={handlePointerMove}
            onPointerUp={(e) => finishPointerDrag(e, false)}
            onPointerCancel={(e) => finishPointerDrag(e, true)}
            onMouseEnter={() => onHoverTile?.(tile)}
            onMouseLeave={() => onHoverTile?.(null)}
            onClick={() => handleTileButtonClick(idx, tile)}
            disabled={!canDiscard}
            aria-label={tileLabel(tile)}
            aria-pressed={isSelected}
            data-tile={tile}
            data-drawn={isDrawn ? 'true' : undefined}
            data-selected={isSelected ? 'true' : undefined}
            title={canDiscard ? `${tileLabel(tile)}（双击或上滑出牌）` : tileLabel(tile)}
          >
            <TileFace tile={tile} />
            {isDrawn && <span className="hand-tile__drawn-dot" aria-hidden="true" />}
            {readyToDrop && (
              <span className="hand-tile__drag-hint" aria-hidden="true">
                松手出牌
              </span>
            )}
            {isSelected && !isDragging && (
              <span className="hand-tile__check" aria-hidden="true">
                ✓
              </span>
            )}
          </button>
        );
      })}
      {tiles.length === 0 && <div className="hand__empty">暂无手牌</div>}
    </div>
  );
}
