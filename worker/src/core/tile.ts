// Physical building blocks of the game: tile encoding, names, and counts.
//
// 0..8   = 1..9 万 (characters)
// 9..17  = 1..9 条 (bamboo)
// 18..26 = 1..9 筒 (dots)
// 27..33 = 东 南 西 北 中 发 白 (honours)

export type Tile = number;

export const NUM_TILE_KINDS = 34;
export const COPIES_PER_KIND = 4;
export const NUM_TILES = NUM_TILE_KINDS * COPIES_PER_KIND;

export const enum Suit {
  Wan = 0,
  Tiao = 1,
  Tong = 2,
  Honor = 3,
}

export function isValidTile(t: number): boolean {
  return Number.isInteger(t) && t >= 0 && t < NUM_TILE_KINDS;
}

export function tileSuit(t: Tile): Suit {
  if (t < 9) return Suit.Wan;
  if (t < 18) return Suit.Tiao;
  if (t < 27) return Suit.Tong;
  return Suit.Honor;
}

export function tileRank(t: Tile): number {
  if (t >= 27) return t - 26;
  return (t % 9) + 1;
}

export function isHonor(t: Tile): boolean {
  return t >= 27;
}

export function isTerminal(t: Tile): boolean {
  return t < 27 && (t % 9 === 0 || t % 9 === 8);
}

export function isTerminalOrHonor(t: Tile): boolean {
  return isHonor(t) || isTerminal(t);
}

export function isSimple(t: Tile): boolean {
  return !isTerminalOrHonor(t);
}

export function fromSuitRank(s: Suit, rank: number): Tile | null {
  switch (s) {
    case Suit.Wan:
    case Suit.Tiao:
    case Suit.Tong:
      if (rank < 1 || rank > 9) return null;
      return s * 9 + rank - 1;
    case Suit.Honor:
      if (rank < 1 || rank > 7) return null;
      return 26 + rank;
    default:
      return null;
  }
}

const SUIT_NAMES = ['万', '条', '筒'] as const;
const HONOR_NAMES = ['东', '南', '西', '北', '中', '发', '白'] as const;
const RANK_NAMES = ['一', '二', '三', '四', '五', '六', '七', '八', '九'] as const;
const HONOR_CODES = ['E', 'S', 'W', 'N', 'C', 'F', 'B'] as const;
const SUIT_CODES = ['m', 's', 'p'] as const;

export function tileName(t: Tile): string {
  if (!isValidTile(t)) return '?';
  if (isHonor(t)) return HONOR_NAMES[t - 27]!;
  const suitIdx = tileSuit(t) as 0 | 1 | 2;
  return RANK_NAMES[tileRank(t) - 1]! + SUIT_NAMES[suitIdx]!;
}

export function tileCode(t: Tile): string {
  if (!isValidTile(t)) return '?';
  if (isHonor(t)) return HONOR_CODES[t - 27]!;
  const suitIdx = tileSuit(t) as 0 | 1 | 2;
  return `${tileRank(t)}${SUIT_CODES[suitIdx]!}`;
}

export function allTiles(): Tile[] {
  const tiles: Tile[] = new Array(NUM_TILES);
  let idx = 0;
  for (let t = 0; t < NUM_TILE_KINDS; t++) {
    for (let i = 0; i < COPIES_PER_KIND; i++) {
      tiles[idx++] = t;
    }
  }
  return tiles;
}

export function emptyCounts(): number[] {
  return new Array<number>(NUM_TILE_KINDS).fill(0);
}

export function cloneCounts(c: readonly number[]): number[] {
  return c.slice();
}

export function countTiles(tiles: readonly Tile[]): number[] {
  const c = emptyCounts();
  for (const t of tiles) {
    if (isValidTile(t)) {
      c[t]!++;
    }
  }
  return c;
}

export function expandCounts(c: readonly number[]): Tile[] {
  const out: Tile[] = [];
  for (let t = 0; t < NUM_TILE_KINDS; t++) {
    const k = c[t] ?? 0;
    for (let i = 0; i < k; i++) {
      out.push(t);
    }
  }
  return out;
}
