import { createRng, type Rng } from './rng';
import {
  COPIES_PER_KIND,
  NUM_TILE_KINDS,
  NUM_TILES,
  type Tile,
  allTiles,
  countTiles,
  emptyCounts,
  isValidTile,
  tileCode,
} from './tile';

export interface SerializedWall {
  tiles: Tile[];
  head: number;
  tail: number;
}

/**
 * Shuffled 136-tile wall. Normal draws take from the front (head++);
 * kong replacement draws take from the back (--tail).
 */
export class Wall {
  private tiles: Tile[];
  private head: number;
  private tail: number;

  constructor(tiles: Tile[], head = 0, tail = tiles.length) {
    this.tiles = tiles;
    this.head = head;
    this.tail = tail;
  }

  static fromTiles(tiles: readonly Tile[]): Wall {
    if (tiles.length !== NUM_TILES) {
      throw new Error(`wall must contain ${NUM_TILES} tiles, got ${tiles.length}`);
    }
    const counts = countTiles(tiles);
    for (let t = 0; t < NUM_TILE_KINDS; t++) {
      const c = counts[t]!;
      if (c !== COPIES_PER_KIND) {
        throw new Error(`tile ${tileCode(t)} appears ${c} times, want ${COPIES_PER_KIND}`);
      }
    }
    return new Wall(tiles.slice(), 0, tiles.length);
  }

  static shuffled(rng?: Rng): Wall {
    const gen = rng ?? createRng();
    const tiles = allTiles();
    // Fisher-Yates shuffle
    for (let i = tiles.length - 1; i > 0; i--) {
      const j = gen.intn(i + 1);
      const tmp = tiles[i]!;
      tiles[i] = tiles[j]!;
      tiles[j] = tmp;
    }
    return new Wall(tiles, 0, tiles.length);
  }

  remaining(): number {
    return this.tail > this.head ? this.tail - this.head : 0;
  }

  drawFront(): Tile | null {
    if (this.head >= this.tail) return null;
    const t = this.tiles[this.head]!;
    this.head++;
    return t;
  }

  drawBack(): Tile | null {
    if (this.head >= this.tail) return null;
    this.tail--;
    return this.tiles[this.tail]!;
  }

  remainingCounts(): number[] {
    const c = emptyCounts();
    for (let i = this.head; i < this.tail && i < this.tiles.length; i++) {
      const t = this.tiles[i]!;
      if (isValidTile(t)) c[t]!++;
    }
    return c;
  }

  serialize(): SerializedWall {
    return {
      tiles: this.tiles.slice(),
      head: this.head,
      tail: this.tail,
    };
  }

  static deserialize(data: SerializedWall): Wall {
    return new Wall(data.tiles.slice(), data.head, data.tail);
  }
}
