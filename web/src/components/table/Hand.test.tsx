import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { arrangeHandTiles, Hand } from './Hand';

describe('Hand & arrangeHandTiles', () => {
  afterEach(() => {
    cleanup();
  });

  it('keeps exactly one drawn tile separated on the right even when duplicate copies exist', () => {
    // Player holds two copies of tile 5 and draws tile 5.
    const tiles = [9, 1, 5, 18, 5, 2];
    const asc = arrangeHandTiles(tiles, 5, 'asc');
    expect(asc.map((x) => x.tile)).toEqual([1, 2, 5, 9, 18, 5]);
    expect(asc.filter((x) => x.isDrawn).length).toBe(1);
    expect(asc[asc.length - 1]).toEqual({ tile: 5, isDrawn: true });

    const desc = arrangeHandTiles(tiles, 5, 'desc');
    expect(desc.map((x) => x.tile)).toEqual([18, 9, 5, 2, 1, 5]);
    expect(desc.filter((x) => x.isDrawn).length).toBe(1);
    expect(desc[desc.length - 1]).toEqual({ tile: 5, isDrawn: true });
  });

  it('renders a single drawn gap slot and supports upward drag-to-discard', () => {
    const onTileClick = vi.fn();
    const onDirectDiscard = vi.fn();
    const tiles = [1, 5, 9, 5];

    const { container } = render(
      <Hand
        tiles={tiles}
        drawnTile={5}
        selected={null}
        canDiscard
        sortMode="asc"
        onTileClick={onTileClick}
        onDirectDiscard={onDirectDiscard}
        drawKey="r1-w80"
      />,
    );

    const drawnButtons = container.querySelectorAll('.hand-tile--drawn-gap');
    expect(drawnButtons.length).toBe(1);
    const drawnBtn = drawnButtons[0] as HTMLButtonElement;
    expect(drawnBtn.dataset.tile).toBe('5');

    // Tap first tile -> calls onTileClick
    const buttons = screen.getAllByRole('button');
    fireEvent.click(buttons[0]!);
    expect(onTileClick).toHaveBeenCalledWith(1);

    // Upward swipe/drag beyond threshold on drawn tile -> triggers onDirectDiscard directly
    fireEvent.pointerDown(drawnBtn, { pointerId: 7, pointerType: 'touch', clientX: 100, clientY: 300 });
    fireEvent.pointerMove(drawnBtn, { pointerId: 7, pointerType: 'touch', clientX: 102, clientY: 235 });
    fireEvent.pointerUp(drawnBtn, { pointerId: 7, pointerType: 'touch', clientX: 102, clientY: 235 });
    expect(onDirectDiscard).toHaveBeenCalledWith(5);
  });
});
