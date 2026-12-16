import { NUM_TILE_KINDS, Suit, type Tile, isHonor, tileSuit } from '../core/tile';
import { type Meld, isValidMeld } from './meld';

export type HandType =
  | 'ping_hu'
  | 'peng_peng_hu'
  | 'qing_yi_se'
  | 'xiao_qi_dui'
  | 'shi_san_yao'
  | 'da_qi_dui'
  | 'qing_yi_se_peng_peng_hu';

export interface HandInfo {
  type: HandType;
  name: string;
  fan: number;
  priority: number; // higher wins when two types have equal fan
}

export const HAND_TABLE: Record<HandType, HandInfo> = {
  ping_hu: { type: 'ping_hu', name: '平胡', fan: 1, priority: 1 },
  xiao_qi_dui: { type: 'xiao_qi_dui', name: '小七对', fan: 2, priority: 10 },
  peng_peng_hu: { type: 'peng_peng_hu', name: '碰碰胡', fan: 2, priority: 20 },
  qing_yi_se: { type: 'qing_yi_se', name: '清一色', fan: 2, priority: 30 },
  shi_san_yao: { type: 'shi_san_yao', name: '十三幺', fan: 2, priority: 40 },
  da_qi_dui: { type: 'da_qi_dui', name: '大七对', fan: 4, priority: 50 },
  qing_yi_se_peng_peng_hu: {
    type: 'qing_yi_se_peng_peng_hu',
    name: '清一色碰碰胡',
    fan: 4,
    priority: 60,
  },
};

export function allHandTypes(): HandInfo[] {
  return [
    HAND_TABLE.ping_hu,
    HAND_TABLE.xiao_qi_dui,
    HAND_TABLE.peng_peng_hu,
    HAND_TABLE.qing_yi_se,
    HAND_TABLE.shi_san_yao,
    HAND_TABLE.da_qi_dui,
    HAND_TABLE.qing_yi_se_peng_peng_hu,
  ];
}

export function handInfo(t: string): HandInfo | undefined {
  return HAND_TABLE[t as HandType];
}

export interface WinResult {
  type: HandType;
  name: string;
  fan: number;
  priority: number;
}

function betterThan(a: WinResult, b: WinResult): boolean {
  if (a.fan !== b.fan) return a.fan > b.fan;
  return a.priority > b.priority;
}

export const ORPHAN_TILES: readonly Tile[] = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];

export function isOrphan(t: Tile): boolean {
  return ORPHAN_TILES.includes(t);
}

/**
 * Evaluates a complete hand. Concealed must have 14 - 3*melds.length tiles.
 * Special hands (seven pairs, thirteen orphans) require melds.length === 0.
 */
export function evaluateWin(concealed: readonly number[], melds: readonly Meld[]): WinResult | null {
  if (melds.length > 4) return null;
  for (const m of melds) {
    if (!isValidMeld(m)) return null;
  }
  let total = 0;
  for (let t = 0; t < NUM_TILE_KINDS; t++) {
    const c = concealed[t] ?? 0;
    if (c < 0) return null;
    total += c;
  }
  const needed = 14 - 3 * melds.length;
  if (total !== needed) return null;

  let best: WinResult | null = null;
  const consider = (t: HandType) => {
    const info = HAND_TABLE[t];
    const r: WinResult = {
      type: info.type,
      name: info.name,
      fan: info.fan,
      priority: info.priority,
    };
    if (!best || betterThan(r, best)) {
      best = r;
    }
  };

  if (melds.length === 0) {
    if (isSevenPairs(concealed)) {
      let hasQuad = false;
      for (let t = 0; t < NUM_TILE_KINDS; t++) {
        if (concealed[t] === 4) {
          hasQuad = true;
          break;
        }
      }
      consider(hasQuad ? 'da_qi_dui' : 'xiao_qi_dui');
    }
    if (isThirteenOrphans(concealed)) {
      consider('shi_san_yao');
    }
  }

  const { standard, allTriplets } = decomposeStandard(concealed);
  if (standard) {
    const pure = isPureOneSuit(concealed, melds);
    if (pure && allTriplets) {
      consider('qing_yi_se_peng_peng_hu');
    } else if (pure) {
      consider('qing_yi_se');
    } else if (allTriplets) {
      consider('peng_peng_hu');
    } else {
      consider('ping_hu');
    }
  }

  return best;
}

export function isWinningHand(concealed: readonly number[], melds: readonly Meld[]): boolean {
  return evaluateWin(concealed, melds) !== null;
}

function isSevenPairs(c: readonly number[]): boolean {
  let total = 0;
  for (let t = 0; t < NUM_TILE_KINDS; t++) {
    const n = c[t] ?? 0;
    if (n % 2 !== 0) return false;
    total += n;
  }
  return total === 14;
}

function isThirteenOrphans(c: readonly number[]): boolean {
  for (const t of ORPHAN_TILES) {
    if ((c[t] ?? 0) < 1) return false;
  }
  let total = 0;
  for (let t = 0; t < NUM_TILE_KINDS; t++) {
    total += c[t] ?? 0;
  }
  return total === 14;
}

function decomposeStandard(c: readonly number[]): { standard: boolean; allTriplets: boolean } {
  let total = 0;
  for (let t = 0; t < NUM_TILE_KINDS; t++) {
    total += c[t] ?? 0;
  }
  if (total < 2 || (total - 2) % 3 !== 0) {
    return { standard: false, allTriplets: false };
  }

  let allTriplets = false;
  for (let pair = 0; pair < NUM_TILE_KINDS; pair++) {
    if ((c[pair] ?? 0) < 2) continue;
    let ok = true;
    for (let t = 0; t < NUM_TILE_KINDS; t++) {
      const rem = (c[t] ?? 0) - (t === pair ? 2 : 0);
      if (rem < 0 || rem % 3 !== 0) {
        ok = false;
        break;
      }
    }
    if (ok) {
      allTriplets = true;
      break;
    }
  }

  const work = c.slice();
  const setsNeeded = (total - 2) / 3;
  for (let pair = 0; pair < NUM_TILE_KINDS; pair++) {
    if (work[pair]! < 2) continue;
    work[pair]! -= 2;
    if (canFormSets(work, setsNeeded)) {
      work[pair]! += 2;
      return { standard: true, allTriplets };
    }
    work[pair]! += 2;
  }
  return { standard: false, allTriplets };
}

function canFormSets(c: number[], setsLeft: number): boolean {
  if (setsLeft === 0) return true;
  let first = -1;
  for (let t = 0; t < NUM_TILE_KINDS; t++) {
    if (c[t]! > 0) {
      first = t;
      break;
    }
  }
  if (first < 0) return false;

  // Triplet
  if (c[first]! >= 3) {
    c[first]! -= 3;
    if (canFormSets(c, setsLeft - 1)) {
      c[first]! += 3;
      return true;
    }
    c[first]! += 3;
  }

  // Sequence within one numeric suit
  if (first < 27 && first % 9 <= 6 && c[first + 1]! > 0 && c[first + 2]! > 0) {
    c[first]!--;
    c[first + 1]!--;
    c[first + 2]!--;
    if (canFormSets(c, setsLeft - 1)) {
      c[first]!++;
      c[first + 1]!++;
      c[first + 2]!++;
      return true;
    }
    c[first]!++;
    c[first + 1]!++;
    c[first + 2]!++;
  }

  return false;
}

function isPureOneSuit(c: readonly number[], melds: readonly Meld[]): boolean {
  let suit: Suit | -1 = -1;
  for (let t = 0; t < NUM_TILE_KINDS; t++) {
    if ((c[t] ?? 0) === 0) continue;
    if (isHonor(t)) return false;
    const s = tileSuit(t);
    if (suit === -1) suit = s;
    else if (s !== suit) return false;
  }
  for (const m of melds) {
    if (isHonor(m.tile)) return false;
    const s = tileSuit(m.tile);
    if (suit === -1) suit = s;
    else if (s !== suit) return false;
  }
  return suit !== -1;
}
