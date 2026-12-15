import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TileBack } from './TileBack';
import { TileFace } from './TileFace';
import { tileLabel, tileShort, sortTiles } from '../../lib/tiles';

describe('TileFace SVG renderer', () => {
  it('renders all 34 tile kinds with unique Chinese labels and suit classes', () => {
    const { container } = render(
      <div>
        {Array.from({ length: 34 }, (_, t) => (
          <TileFace key={t} tile={t} />
        ))}
      </div>,
    );
    const svgs = container.querySelectorAll('svg.tile-face');
    expect(svgs).toHaveLength(34);
    const labels = new Set<string>();
    const suits: Record<string, number> = { wan: 0, tiao: 0, tong: 0, honor: 0 };
    svgs.forEach((svg, i) => {
      const label = svg.getAttribute('aria-label') ?? '';
      expect(label.length).toBeGreaterThan(0);
      labels.add(label);
      expect(svg.getAttribute('data-tile')).toBe(String(i));
      expect(svg.getAttribute('role')).toBe('img');
      const suit = svg.getAttribute('data-suit') ?? '';
      suits[suit] += 1;
    });
    expect(labels.size).toBe(34);
    expect(suits).toEqual({ wan: 9, tiao: 9, tong: 9, honor: 7 });
    expect(container.querySelectorAll('svg.tile-face title')).toHaveLength(34);
  });

  it('uses readable names for representative tiles', () => {
    const { container } = render(
      <div>
        <TileFace tile={0} />
        <TileFace tile={4} />
        <TileFace tile={13} />
        <TileFace tile={22} />
        <TileFace tile={31} />
        <TileFace tile={33} />
      </div>,
    );
    const names = Array.from(container.querySelectorAll('svg.tile-face')).map((s) => s.getAttribute('aria-label'));
    expect(names).toEqual(['一万', '五万', '五条', '五筒', '中', '白']);
    expect(screen.getByRole('img', { name: '五万' })).toBeInTheDocument();
  });

  it('draws different SVG content per suit and special tiles', () => {
    const shapes = [0, 9, 10, 18, 27, 31, 33].map((tile) => {
      const { container, unmount } = render(<TileFace tile={tile} />);
      const markup = container.querySelector('svg')!.innerHTML;
      unmount();
      return markup;
    });
    // Every tile kind produces distinct drawn content.
    expect(new Set(shapes).size).toBe(shapes.length);
    // The 1 bamboo tile uses the special bird illustration (curved paths).
    expect(shapes[1]).toContain('<path');
    // Honour tiles use rendered Chinese glyphs.
    expect(shapes[5]).toContain('中');
    expect(shapes[6]).toContain('白');
  });

  it('renders the unified tile back', () => {
    render(<TileBack />);
    const back = screen.getByRole('img', { name: '麻将牌背' });
    expect(back).toHaveClass('tile-back');
    expect(back.querySelectorAll('path').length).toBeGreaterThan(2);
  });
});

describe('tile helpers', () => {
  it('labels suits, ranks and honours', () => {
    expect(tileLabel(8)).toBe('九万');
    expect(tileLabel(9)).toBe('一条');
    expect(tileLabel(17)).toBe('九条');
    expect(tileLabel(18)).toBe('一筒');
    expect(tileLabel(26)).toBe('九筒');
    expect(tileLabel(27)).toBe('东');
    expect(tileLabel(32)).toBe('发');
    expect(tileLabel(99)).toBe('?');
    expect(tileShort(4)).toBe('5万');
    expect(tileShort(31)).toBe('中');
  });

  it('sorts tiles without mutating the input', () => {
    const input = [31, 0, 13, 4];
    expect(sortTiles(input)).toEqual([0, 4, 13, 31]);
    expect(sortTiles(input, 'desc')).toEqual([31, 13, 4, 0]);
    expect(input).toEqual([31, 0, 13, 4]);
  });
});
