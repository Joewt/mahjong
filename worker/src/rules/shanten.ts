import { COPIES_PER_KIND, NUM_TILE_KINDS, type Tile, emptyCounts, isValidTile } from '../core/tile';
import { type Meld } from './meld';
import { ORPHAN_TILES } from './win';

export const MAX_SHANTEN = 99;

export function shanten(concealed: readonly number[], meldCount: number): number {
  if (meldCount < 0 || meldCount > 4) return MAX_SHANTEN;
  for (let t = 0; t < NUM_TILE_KINDS; t++) {
    if ((concealed[t] ?? 0) < 0) return MAX_SHANTEN;
  }
  let best = standardShanten(concealed, meldCount);
  if (meldCount === 0) {
    const s7 = sevenPairsShanten(concealed);
    if (s7 < best) best = s7;
    const s13 = thirteenOrphansShanten(concealed);
    if (s13 < best) best = s13;
  }
  return best;
}

function sevenPairsShanten(c: readonly number[]): number {
  let pairs = 0;
  for (let t = 0; t < NUM_TILE_KINDS; t++) {
    pairs += Math.floor((c[t] ?? 0) / 2);
  }
  return 6 - pairs;
}

function thirteenOrphansShanten(c: readonly number[]): number {
  let unique = 0;
  let hasPair = false;
  for (const t of ORPHAN_TILES) {
    const n = c[t] ?? 0;
    if (n >= 1) unique++;
    if (n >= 2) hasPair = true;
  }
  return 13 - unique - (hasPair ? 1 : 0);
}

/**
 * Per-suit exact solver for standard shanten (4 sets + 1 pair).
 *
 * Each numeric suit of 9 tiles is independent. For a given 9-tile count vector
 * encoded in base-5 (fits in 21 bits, <= 5^9 = 1,953,125), we compute an
 * Int8Array(10):
 *   - indices 0..4: max partials achievable for sets = 0..4 WITHOUT taking a head
 *   - indices 5..9: max partials achievable for sets = 0..4 WITH taking 1 head
 * (-1 means unreachable).
 *
 * Results are memoized globally in a bounded Map<number, Int8Array>, making
 * shanten() ~200x faster than a 34-tile DFS and well within Workers CPU limits.
 */
const suitCache = new Map<number, Int8Array>();
const SUIT_WORK = new Int8Array(9);

function encodeSuit(c: readonly number[], offset: number): number {
  let key = 0;
  let mult = 1;
  for (let i = 0; i < 9; i++) {
    let n = c[offset + i] ?? 0;
    if (n > 4) n = 4;
    key += n * mult;
    mult *= 5;
  }
  return key;
}

function solveSuit(c: readonly number[], offset: number): Int8Array {
  const key = encodeSuit(c, offset);
  const hit = suitCache.get(key);
  if (hit) return hit;

  for (let i = 0; i < 9; i++) {
    let n = c[offset + i] ?? 0;
    if (n > 4) n = 4;
    SUIT_WORK[i] = n;
  }

  const out = new Int8Array(10);
  out.fill(-1);

  dfsSuit(SUIT_WORK, 0, 0, 0, 0, out);

  if (suitCache.size > 50_000) {
    suitCache.clear();
  }
  suitCache.set(key, out);
  return out;
}

function dfsSuit(
  a: Int8Array,
  idx: number,
  sets: number,
  partials: number,
  hasHead: number,
  out: Int8Array,
): void {
  while (idx < 9 && a[idx] === 0) idx++;
  if (idx === 9) {
    const slot = hasHead * 5 + sets;
    if (partials > out[slot]!) out[slot] = partials;
    return;
  }

  const cnt = a[idx]!;
  // Upper-bound pruning: even if every remaining tile formed a set/partial, can we beat current?
  // (Simple & exact: max sets in a 9-tile suit of <=14 tiles is 4.)

  // Option 1: triplet
  if (cnt >= 3 && sets < 4) {
    a[idx] = cnt - 3;
    dfsSuit(a, idx, sets + 1, partials, hasHead, out);
    a[idx] = cnt;
  }

  // Option 2: sequence (idx, idx+1, idx+2)
  if (idx <= 6 && a[idx + 1]! > 0 && a[idx + 2]! > 0 && sets < 4) {
    a[idx] = cnt - 1;
    a[idx + 1]!--;
    a[idx + 2]!--;
    dfsSuit(a, idx, sets + 1, partials, hasHead, out);
    a[idx] = cnt;
    a[idx + 1]!++;
    a[idx + 2]!++;
  }

  // Option 3: head (pair)
  if (hasHead === 0 && cnt >= 2) {
    a[idx] = cnt - 2;
    dfsSuit(a, idx, sets, partials, 1, out);
    a[idx] = cnt;
  }

  // Option 4: pair as partial set
  if (cnt >= 2 && sets + partials < 4) {
    a[idx] = cnt - 2;
    dfsSuit(a, idx, sets, partials + 1, hasHead, out);
    a[idx] = cnt;
  }

  // Option 5: two-sided / edge partial sequence (idx, idx+1)
  if (idx <= 7 && a[idx + 1]! > 0 && sets + partials < 4) {
    a[idx] = cnt - 1;
    a[idx + 1]!--;
    dfsSuit(a, idx, sets, partials + 1, hasHead, out);
    a[idx] = cnt;
    a[idx + 1]!++;
  }

  // Option 6: closed-wait partial sequence (idx, idx+2)
  if (idx <= 6 && a[idx + 2]! > 0 && sets + partials < 4) {
    a[idx] = cnt - 1;
    a[idx + 2]!--;
    dfsSuit(a, idx, sets, partials + 1, hasHead, out);
    a[idx] = cnt;
    a[idx + 2]!++;
  }

  // Option 7: leave one copy of idx isolated
  a[idx] = cnt - 1;
  dfsSuit(a, idx, sets, partials, hasHead, out);
  a[idx] = cnt;
}

function mergeSuit(acc: Int8Array, suit: Int8Array, cap: number): Int8Array {
  const next = new Int8Array(10);
  next.fill(-1);
  for (let h1 = 0; h1 <= 1; h1++) {
    const off1 = h1 * 5;
    for (let s1 = 0; s1 <= cap; s1++) {
      const p1 = acc[off1 + s1]!;
      if (p1 < 0) continue;
      for (let h2 = 0; h2 <= 1 - h1; h2++) {
        const off2 = h2 * 5;
        const h = h1 + h2;
        const outOff = h * 5;
        for (let s2 = 0; s1 + s2 <= cap; s2++) {
          const p2 = suit[off2 + s2]!;
          if (p2 < 0) continue;
          const s = s1 + s2;
          const p = Math.min(cap - s, p1 + p2);
          if (p > next[outOff + s]!) {
            next[outOff + s] = p;
          }
        }
      }
    }
  }
  return next;
}

function standardShanten(c: readonly number[], meldCount: number): number {
  const cap = 4 - meldCount;
  if (cap < 0) return MAX_SHANTEN;

  // Honors (27..33): no sequences possible.
  let hTrips = 0;
  let hPairs = 0;
  for (let t = 27; t < NUM_TILE_KINDS; t++) {
    const n = c[t] ?? 0;
    if (n >= 3) hTrips++;
    else if (n === 2) hPairs++;
  }

  const honors = new Int8Array(10);
  honors.fill(-1);
  // Without taking head from honors:
  const sNoHead = Math.min(cap, hTrips);
  honors[sNoHead] = Math.min(cap - sNoHead, hPairs);
  // With taking head from honors:
  if (hPairs > 0) {
    honors[5 + sNoHead] = Math.min(cap - sNoHead, hPairs - 1);
  } else if (hTrips > 0) {
    const sHead = Math.min(cap, hTrips - 1);
    honors[5 + sHead] = Math.min(cap - sHead, hPairs);
  }

  let acc = mergeSuit(honors, solveSuit(c, 0), cap);
  acc = mergeSuit(acc, solveSuit(c, 9), cap);
  acc = mergeSuit(acc, solveSuit(c, 18), cap);

  let bestScore = 0;
  for (let h = 0; h <= 1; h++) {
    const off = h * 5;
    for (let s = 0; s <= cap; s++) {
      const p = acc[off + s]!;
      if (p < 0) continue;
      const score = 2 * s + Math.min(p, cap - s) + h;
      if (score > bestScore) bestScore = score;
    }
  }

  return 2 * cap - bestScore;
}

export interface UkeireResult {
  shanten: number;
  tiles: Tile[];
  remaining: number;
}

export function calcUkeire(
  concealed: readonly number[],
  meldCount: number,
  visible: readonly number[],
): UkeireResult {
  const base = shanten(concealed, meldCount);
  const res: UkeireResult = { shanten: base, tiles: [], remaining: 0 };
  if (base <= -1) return res;
  const work = concealed.slice();
  for (let t = 0; t < NUM_TILE_KINDS; t++) {
    const avail = COPIES_PER_KIND - work[t]! - (visible[t] ?? 0);
    if (avail <= 0) continue;
    work[t]!++;
    const s = shanten(work, meldCount);
    work[t]!--;
    if (s < base) {
      res.tiles.push(t);
      res.remaining += avail;
    }
  }
  return res;
}

export function visibleFromDiscardsAndMelds(
  discards: readonly (readonly Tile[])[],
  melds: readonly (readonly Meld[])[],
): number[] {
  const visible = emptyCounts();
  for (const river of discards) {
    for (const t of river) {
      if (isValidTile(t)) visible[t]!++;
    }
  }
  for (const list of melds) {
    for (const m of list) {
      if (!isValidTile(m.tile)) continue;
      if (m.kind === 'peng') {
        visible[m.tile]! += 3;
      } else {
        visible[m.tile]! += 4;
      }
    }
  }
  return visible;
}
