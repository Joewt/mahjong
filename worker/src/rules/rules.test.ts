import { describe, expect, it } from 'vitest';
import { countTiles, emptyCounts } from '../core/tile';
import type { Meld } from './meld';
import { calcUkeire, shanten } from './shanten';
import { ORPHAN_TILES, evaluateWin } from './win';

// Tile helper: 0..8 = 1m..9m, 9..17 = 1s..9s, 18..26 = 1p..9p, 27..33 = E,S,W,N,C,F,B
const m = (r: number) => r - 1;
const s = (r: number) => 9 + r - 1;
const p = (r: number) => 18 + r - 1;
const E = 27;
const S = 28;
const W = 29;
const N = 30;
const C = 31;
const F = 32;
const B = 33;

describe('rules: evaluateWin', () => {
  it('scores 平胡 (1 fan)', () => {
    const hand = countTiles([
      m(1), m(2), m(3),
      s(4), s(5), s(6),
      p(7), p(8), p(9),
      E, E, E,
      C, C,
    ]);
    const res = evaluateWin(hand, []);
    expect(res?.type).toBe('ping_hu');
    expect(res?.fan).toBe(1);
    expect(res?.name).toBe('平胡');
  });

  it('scores 碰碰胡 (2 fan) with melds', () => {
    const hand = countTiles([m(2), m(2), m(2), s(5), s(5), s(5), p(9), p(9)]);
    const melds: Meld[] = [
      { kind: 'peng', tile: E, from: 1 },
      { kind: 'an_gang', tile: C, from: -1 },
    ];
    const res = evaluateWin(hand, melds);
    expect(res?.type).toBe('peng_peng_hu');
    expect(res?.fan).toBe(2);
  });

  it('scores 清一色 (2 fan) with melds', () => {
    const hand = countTiles([
      m(1), m(2), m(3),
      m(4), m(5), m(6),
      m(7), m(8), m(9),
      m(2), m(2),
    ]);
    const melds: Meld[] = [{ kind: 'peng', tile: m(5), from: 2 }];
    const res = evaluateWin(hand, melds);
    expect(res?.type).toBe('qing_yi_se');
    expect(res?.fan).toBe(2);
  });

  it('scores 小七对 (2 fan) and disables it when any meld exists', () => {
    const hand = countTiles([
      m(1), m(1), m(3), m(3), s(2), s(2), s(6), s(6), p(4), p(4), E, E, C, C,
    ]);
    const res = evaluateWin(hand, []);
    expect(res?.type).toBe('xiao_qi_dui');
    expect(res?.fan).toBe(2);

    // Concealed kong disables seven pairs.
    const hand11 = countTiles([m(1), m(1), m(3), m(3), s(2), s(2), s(6), s(6), p(4), p(4), E]);
    expect(evaluateWin(hand11, [{ kind: 'an_gang', tile: C, from: -1 }])).toBeNull();
  });

  it('scores 大七对 (4 fan) including multiple quads (still 4 fan, no stacking)', () => {
    const hand = countTiles([
      m(1), m(1), m(1), m(1),
      m(3), m(3), m(3), m(3),
      s(5), s(5),
      p(7), p(7),
      E, E,
    ]);
    const res = evaluateWin(hand, []);
    expect(res?.type).toBe('da_qi_dui');
    expect(res?.fan).toBe(4);
  });

  it('scores 十三幺 (2 fan)', () => {
    const hand = countTiles([...ORPHAN_TILES, B]);
    const res = evaluateWin(hand, []);
    expect(res?.type).toBe('shi_san_yao');
    expect(res?.fan).toBe(2);
  });

  it('scores 清一色碰碰胡 (4 fan)', () => {
    const hand = countTiles([
      m(1), m(1), m(1),
      m(3), m(3), m(3),
      m(5), m(5), m(5),
      m(7), m(7), m(7),
      m(9), m(9),
    ]);
    const res = evaluateWin(hand, []);
    expect(res?.type).toBe('qing_yi_se_peng_peng_hu');
    expect(res?.fan).toBe(4);
  });

  it('breaks equal-fan tie: 清一色 > 小七对', () => {
    // All wan seven pairs (no quad, not standard hand): wait - 11 22 33 44 55 66 99 is also standard!
    const hand = countTiles([
      m(1), m(1), m(2), m(2), m(3), m(3),
      m(4), m(4), m(5), m(5), m(6), m(6),
      m(9), m(9),
    ]);
    const res = evaluateWin(hand, []);
    expect(res?.type).toBe('qing_yi_se');
    expect(res?.fan).toBe(2);
  });

  it('does not add bonus for 字一色 (scores 碰碰胡 2 fan)', () => {
    const hand = countTiles([E, E, E, S, S, S, W, W, W, N, N, N, F, F]);
    const res = evaluateWin(hand, []);
    expect(res?.type).toBe('peng_peng_hu');
    expect(res?.fan).toBe(2);
  });
});

describe('rules: shanten & ukeire', () => {
  it('computes tenpai (0) and winning (-1) shanten accurately', () => {
    const tenpai = countTiles([
      m(1), m(2), m(3),
      s(4), s(5), s(6),
      p(7), p(8), p(9),
      E, E, E,
      C,
    ]);
    expect(shanten(tenpai, 0)).toBe(0);
    const u = calcUkeire(tenpai, 0, emptyCounts());
    expect(u.shanten).toBe(0);
    expect(u.tiles).toEqual([C]);
    expect(u.remaining).toBe(3);

    tenpai[C]!++;
    expect(shanten(tenpai, 0)).toBe(-1);
  });

  it('computes 13-way orphan wait tenpai', () => {
    const orphans = countTiles(ORPHAN_TILES);
    const u = calcUkeire(orphans, 0, emptyCounts());
    expect(u.shanten).toBe(0);
    expect(u.tiles).toEqual([...ORPHAN_TILES]);
    expect(u.remaining).toBe(13 * 3);
  });

  it('counts quad as two pairs for seven-pairs shanten', () => {
    const hand = countTiles([
      m(1), m(1), m(1), m(1),
      m(3), m(3), s(5), s(5), p(7), p(7), E, E, C,
    ]);
    expect(shanten(hand, 0)).toBe(0);
    // With 1 meld, seven pairs is disabled
    expect(shanten(hand, 1)).toBeGreaterThan(0);
  });

  it('matches brute-force 34-tile DFS across 200 random hands and meld counts', () => {
    // Reference 34-tile DFS (identical to Go standardShanten)
    function refStandardShanten(c: readonly number[], meldCount: number): number {
      const cap = 4 - meldCount;
      const work = c.slice();
      const memo = new Map<string, number>();
      function dfs(sets: number, partials: number, pair: number): number {
        let first = -1;
        for (let t = 0; t < 34; t++) {
          if (work[t]! > 0) {
            first = t;
            break;
          }
        }
        if (first < 0) return 2 * sets + partials + pair;
        const key = `${work.join('')}:${sets}:${partials}:${pair}`;
        const hit = memo.get(key);
        if (hit !== undefined) return hit;

        work[first]!--;
        let best = dfs(sets, partials, pair);
        work[first]!++;

        if (pair === 0 && work[first]! >= 2) {
          work[first]! -= 2;
          best = Math.max(best, dfs(sets, partials, 1));
          work[first]! += 2;
        }
        if (sets + partials < cap) {
          if (work[first]! >= 3) {
            work[first]! -= 3;
            best = Math.max(best, dfs(sets + 1, partials, pair));
            work[first]! += 3;
          }
          if (first < 27 && first % 9 <= 6 && work[first + 1]! > 0 && work[first + 2]! > 0) {
            work[first]!--;
            work[first + 1]!--;
            work[first + 2]!--;
            best = Math.max(best, dfs(sets + 1, partials, pair));
            work[first]!++;
            work[first + 1]!++;
            work[first + 2]!++;
          }
          if (work[first]! >= 2) {
            work[first]! -= 2;
            best = Math.max(best, dfs(sets, partials + 1, pair));
            work[first]! += 2;
          }
          if (first < 27 && first % 9 <= 7 && work[first + 1]! > 0) {
            work[first]!--;
            work[first + 1]!--;
            best = Math.max(best, dfs(sets, partials + 1, pair));
            work[first]!++;
            work[first + 1]!++;
          }
          if (first < 27 && first % 9 <= 6 && work[first + 2]! > 0) {
            work[first]!--;
            work[first + 2]!--;
            best = Math.max(best, dfs(sets, partials + 1, pair));
            work[first]!++;
            work[first + 2]!++;
          }
        }
        memo.set(key, best);
        return best;
      }
      return 2 * cap - dfs(0, 0, 0);
    }

    // Deterministic LCG for test hands
    let seed = 1337;
    const nextInt = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };

    for (let trial = 0; trial < 200; trial++) {
      const meldCount = trial % 4;
      const tileCount = 13 - 3 * meldCount + (trial % 2);
      const hand = emptyCounts();
      let placed = 0;
      while (placed < tileCount) {
        const t = nextInt(34);
        if (hand[t]! < 4) {
          hand[t]!++;
          placed++;
        }
      }
      let expected = refStandardShanten(hand, meldCount);
      if (meldCount === 0) {
        let pairs = 0;
        for (let t = 0; t < 34; t++) pairs += Math.floor(hand[t]! / 2);
        expected = Math.min(expected, 6 - pairs);
        let uniq = 0;
        let hp = false;
        for (const o of ORPHAN_TILES) {
          if (hand[o]! >= 1) uniq++;
          if (hand[o]! >= 2) hp = true;
        }
        expected = Math.min(expected, 13 - uniq - (hp ? 1 : 0));
      }
      expect(shanten(hand, meldCount)).toBe(expected);
    }
  });
});
