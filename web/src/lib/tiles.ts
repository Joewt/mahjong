// Pure tile helpers shared by the SVG renderers and UI labels.

const RANK_NAMES = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
const SUIT_NAMES = ['万', '条', '筒'];
export const HONOR_NAMES = ['东', '南', '西', '北', '中', '发', '白'];
export const HONOR_CODES = ['E', 'S', 'W', 'N', 'C', 'F', 'B'];

export function isValidTile(tile: number): boolean {
  return Number.isInteger(tile) && tile >= 0 && tile <= 33;
}

export function tileSuit(tile: number): 0 | 1 | 2 | 3 {
  return Math.floor(tile / 9) as 0 | 1 | 2 | 3;
}

export function tileRank(tile: number): number {
  return tile >= 27 ? tile - 26 : (tile % 9) + 1;
}

export function isHonor(tile: number): boolean {
  return tile >= 27;
}

/** Chinese display label, e.g. 5 -> "五万", 31 -> "中". */
export function tileLabel(tile: number): string {
  if (!isValidTile(tile)) return '?';
  if (tile >= 27) return HONOR_NAMES[tile - 27];
  return RANK_NAMES[tile % 9] + SUIT_NAMES[Math.floor(tile / 9)];
}

/** Compact human label for dense text, e.g. "5万". */
export function tileShort(tile: number): string {
  if (!isValidTile(tile)) return '?';
  if (tile >= 27) return HONOR_NAMES[tile - 27];
  return `${tileRank(tile)}${SUIT_NAMES[tileSuit(tile)]}`;
}

export function sortTiles(tiles: number[], mode: 'asc' | 'desc' = 'asc'): number[] {
  return [...tiles].sort((a, b) => (mode === 'asc' ? a - b : b - a));
}
