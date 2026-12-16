import { createRng, type Rng } from '../core/rng';
import {
  COPIES_PER_KIND,
  NUM_TILE_KINDS,
  type Tile,
  isHonor,
  isTerminal,
  isValidTile,
  tileRank,
} from '../core/tile';
import { type Action, type ActionKind, type Option } from '../game/game';
import { type Meld } from '../rules/meld';
import { MAX_SHANTEN, type UkeireResult, shanten, visibleFromDiscardsAndMelds } from '../rules/shanten';

export type BotLevel = 'easy' | 'normal' | 'hard';

export function parseBotLevel(s: string): BotLevel | null {
  if (s === 'easy' || s === 'normal' || s === 'hard') return s;
  return null;
}

export function isValidBotLevel(s: string): s is BotLevel {
  return parseBotLevel(s) !== null;
}

export interface BotView {
  seat: number;
  hand: number[];
  melds: Meld[];
  discards: [Tile[], Tile[], Tile[], Tile[]];
  allMelds: [Meld[], Meld[], Meld[], Meld[]];
  options: Option[];
  claimTile?: Tile;
  hasClaim: boolean;
}

function findOption(opts: readonly Option[], kind: ActionKind): Option | undefined {
  return opts.find((o) => o.kind === kind);
}

function kongOptions(opts: readonly Option[]): Option[] {
  return opts.filter((o) => o.kind === 'angang' || o.kind === 'bugang');
}

function actionFromOption(o: Option): Action {
  return o.tile !== undefined ? { kind: o.kind, tile: o.tile } : { kind: o.kind };
}

function publicVisible(view: BotView): number[] {
  const vis = visibleFromDiscardsAndMelds(view.discards, view.allMelds);
  const hasAny = view.allMelds.some((m) => m.length > 0);
  if (!hasAny) {
    for (const m of view.melds) {
      if (m.kind === 'peng') vis[m.tile]! += 3;
      else vis[m.tile]! += 4;
    }
  }
  return vis;
}

function keepValue(hand: readonly number[], t: Tile): number {
  const n = hand[t]!;
  if (n === 0) return -100;
  if (n >= 4) return 130;
  if (n === 3) return 105;
  if (n === 2) return 65;
  if (isHonor(t)) return 0;

  let score = isTerminal(t) ? 3 : 9;
  const rank = tileRank(t);
  if (rank >= 3 && rank <= 7) score++;
  const pos = t % 9;
  if (pos >= 1) score += 8 * Math.min(hand[t - 1]!, 2);
  if (pos <= 7) score += 8 * Math.min(hand[t + 1]!, 2);
  if (pos >= 2) score += 4 * Math.min(hand[t - 2]!, 2);
  if (pos <= 6) score += 4 * Math.min(hand[t + 2]!, 2);
  return score;
}

function kongShape(
  hand: readonly number[],
  meldCount: number,
  o: Option,
): { hand: number[]; meldCount: number; tile: Tile; ok: boolean } {
  const h = hand.slice();
  if (o.tile === undefined) return { hand: h, meldCount, tile: 0, ok: false };
  const t = o.tile;
  if (o.kind === 'angang') {
    if (h[t] !== 4) return { hand: h, meldCount, tile: t, ok: false };
    h[t]! -= 4;
    return { hand: h, meldCount: meldCount + 1, tile: t, ok: true };
  }
  if (o.kind === 'bugang') {
    if (h[t] === 0) return { hand: h, meldCount, tile: t, ok: false };
    h[t]!--;
    return { hand: h, meldCount, tile: t, ok: true };
  }
  return { hand: h, meldCount, tile: t, ok: false };
}

function efficiencyNotWorse(s: number, u: number, bestS: number, bestU: number): boolean {
  return s < bestS || (s === bestS && u >= bestU);
}

const cacheKeyBuf = new Array<number>(NUM_TILE_KINDS + 1);

export class BotAgent {
  readonly level: BotLevel;
  private readonly rng: Rng;
  private cache = new Map<string, number>();

  constructor(level: BotLevel, rng?: Rng) {
    this.level = isValidBotLevel(level) ? level : 'normal';
    this.rng = rng ?? createRng();
  }

  decide(view: BotView): Action {
    if (view.options.length === 0) return { kind: 'pass' };
    if (findOption(view.options, 'self_draw')) {
      return { kind: 'self_draw' };
    }
    if (findOption(view.options, 'pass')) {
      if (!view.hasClaim) return { kind: 'pass' };
      if (this.level === 'easy') return this.easyResponse(view);
      if (this.level === 'normal') return this.normalResponse(view);
      return this.hardResponse(view);
    }
    if (findOption(view.options, 'discard')) {
      if (this.level === 'easy') return this.easyAct(view);
      if (this.level === 'normal') return this.normalAct(view);
      return this.hardAct(view);
    }
    return actionFromOption(view.options[0]!);
  }

  private shantenCached(c: readonly number[], meldCount: number): number {
    for (let i = 0; i < NUM_TILE_KINDS; i++) {
      const n = c[i]!;
      cacheKeyBuf[i] = 48 + (n > 4 ? 4 : n);
    }
    cacheKeyBuf[NUM_TILE_KINDS] = 48 + meldCount;
    const key = String.fromCharCode(...cacheKeyBuf);
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    const v = shanten(c, meldCount);
    if (this.cache.size > 50_000) {
      this.cache.clear();
    }
    this.cache.set(key, v);
    return v;
  }

  private ukeireCached(c: readonly number[], meldCount: number, visible: readonly number[]): UkeireResult {
    const base = this.shantenCached(c, meldCount);
    const res: UkeireResult = { shanten: base, tiles: [], remaining: 0 };
    if (base <= -1) return res;
    const work = c.slice();
    for (let t = 0; t < NUM_TILE_KINDS; t++) {
      const avail = COPIES_PER_KIND - work[t]! - (visible[t] ?? 0);
      if (avail <= 0) continue;
      work[t]!++;
      const s = this.shantenCached(work, meldCount);
      work[t]!--;
      if (s < base) {
        res.tiles.push(t);
        res.remaining += avail;
      }
    }
    return res;
  }

  private randomDiscard(hand: readonly number[]): Action {
    const choices: Tile[] = [];
    for (let t = 0; t < NUM_TILE_KINDS; t++) {
      const cnt = hand[t]!;
      for (let i = 0; i < cnt; i++) choices.push(t);
    }
    if (choices.length === 0) return { kind: 'discard', tile: 0 };
    return { kind: 'discard', tile: choices[this.rng.intn(choices.length)]! };
  }

  private easyAct(view: BotView): Action {
    const kongs = kongOptions(view.options);
    if (kongs.length > 0 && this.rng.float64() < 0.45) {
      return actionFromOption(kongs[this.rng.intn(kongs.length)]!);
    }
    return this.randomDiscard(view.hand);
  }

  private easyResponse(view: BotView): Action {
    const claims = view.options.filter((o) => o.kind === 'peng' || o.kind === 'minggang');
    if (claims.length === 0 || this.rng.float64() >= 0.35) {
      return { kind: 'pass' };
    }
    return actionFromOption(claims[this.rng.intn(claims.length)]!);
  }

  private normalDiscard(hand: readonly number[]): Action {
    let bestVal = Number.MAX_SAFE_INTEGER;
    let best: Tile[] = [];
    for (let t = 0; t < NUM_TILE_KINDS; t++) {
      if (hand[t] === 0) continue;
      const v = keepValue(hand, t);
      if (v < bestVal) {
        bestVal = v;
        best = [t];
      } else if (v === bestVal) {
        best.push(t);
      }
    }
    if (best.length === 0) return { kind: 'discard', tile: 0 };
    return { kind: 'discard', tile: best[this.rng.intn(best.length)]! };
  }

  private bestDiscardShanten(hand: readonly number[], meldCount: number): number {
    let best = MAX_SHANTEN;
    const c = hand.slice();
    for (let t = 0; t < NUM_TILE_KINDS; t++) {
      if (c[t] === 0) continue;
      c[t]!--;
      const s = this.shantenCached(c, meldCount);
      c[t]!++;
      if (s < best) best = s;
    }
    return best;
  }

  private normalAct(view: BotView): Action {
    const m = view.melds.length;
    const kongs = kongOptions(view.options);
    if (kongs.length > 0) {
      const base = this.bestDiscardShanten(view.hand, m);
      let bestS = MAX_SHANTEN;
      let bestIdx = -1;
      for (let i = 0; i < kongs.length; i++) {
        const shape = kongShape(view.hand, m, kongs[i]!);
        if (!shape.ok) continue;
        const s = this.shantenCached(shape.hand, shape.meldCount);
        if (s <= base && s < bestS) {
          bestS = s;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        return actionFromOption(kongs[bestIdx]!);
      }
    }
    return this.normalDiscard(view.hand);
  }

  private normalResponse(view: BotView): Action {
    const m = view.melds.length;
    const hand = view.hand;
    const current = this.shantenCached(hand, m);
    const claim = view.claimTile;

    const cands: Array<{ kind: ActionKind; s: number }> = [];
    if (
      findOption(view.options, 'minggang') &&
      claim !== undefined &&
      isValidTile(claim) &&
      hand[claim]! >= 3
    ) {
      const c = hand.slice();
      c[claim]! -= 3;
      const s = this.shantenCached(c, m + 1);
      if (s <= current) cands.push({ kind: 'minggang', s });
    }
    if (
      findOption(view.options, 'peng') &&
      claim !== undefined &&
      isValidTile(claim) &&
      hand[claim]! >= 2
    ) {
      const h2 = hand.slice();
      h2[claim]! -= 2;
      const s = this.bestDiscardShanten(h2, m + 1);
      if (s < current) cands.push({ kind: 'peng', s });
    }
    if (cands.length === 0) return { kind: 'pass' };

    let best = cands[0]!;
    for (let i = 1; i < cands.length; i++) {
      const c = cands[i]!;
      if (c.s < best.s || (c.s === best.s && c.kind === 'minggang' && best.kind === 'peng')) {
        best = c;
      }
    }
    return best.kind === 'minggang' ? { kind: 'minggang', tile: claim } : { kind: best.kind };
  }

  private bestAfterDiscard(
    hand: readonly number[],
    meldCount: number,
    visible: readonly number[],
    needUkeire: boolean,
  ): { shanten: number; ukeire: number } {
    let bestS = MAX_SHANTEN;
    let cands: Array<{ tile: Tile; c: number[] }> = [];
    for (let t = 0; t < NUM_TILE_KINDS; t++) {
      if (hand[t] === 0) continue;
      const c = hand.slice();
      c[t]!--;
      const s = this.shantenCached(c, meldCount);
      if (s < bestS) {
        bestS = s;
        cands = [{ tile: t, c }];
      } else if (s === bestS) {
        cands.push({ tile: t, c });
      }
    }
    if (!needUkeire) return { shanten: bestS, ukeire: 0 };

    let bestU = -1;
    for (const cand of cands) {
      const vis = visible.slice();
      vis[cand.tile]!++;
      const u = this.ukeireCached(cand.c, meldCount, vis).remaining;
      if (u > bestU) bestU = u;
    }
    return { shanten: bestS, ukeire: bestU < 0 ? 0 : bestU };
  }

  private hardDiscardPick(view: BotView): { action: Action; shanten: number; ukeire: number } {
    const m = view.melds.length;
    const vis = publicVisible(view);
    let bestS = MAX_SHANTEN;
    let cands: Array<{ tile: Tile; c: number[] }> = [];

    for (let t = 0; t < NUM_TILE_KINDS; t++) {
      if (view.hand[t] === 0) continue;
      const c = view.hand.slice();
      c[t]!--;
      const s = this.shantenCached(c, m);
      if (s < bestS) {
        bestS = s;
        cands = [{ tile: t, c }];
      } else if (s === bestS) {
        cands.push({ tile: t, c });
      }
    }
    if (cands.length === 0) {
      return { action: { kind: 'discard', tile: 0 }, shanten: bestS, ukeire: 0 };
    }

    let bestU = -1;
    let bestKeep = Number.MAX_SAFE_INTEGER;
    let bestTile = cands[0]!.tile;
    for (const cand of cands) {
      const v2 = vis.slice();
      v2[cand.tile]!++;
      const u = this.ukeireCached(cand.c, m, v2).remaining;
      const keep = keepValue(view.hand, cand.tile);
      if (
        u > bestU ||
        (u === bestU && keep < bestKeep) ||
        (u === bestU && keep === bestKeep && cand.tile < bestTile)
      ) {
        bestU = u;
        bestKeep = keep;
        bestTile = cand.tile;
      }
    }
    return { action: { kind: 'discard', tile: bestTile }, shanten: bestS, ukeire: bestU };
  }

  private hardAct(view: BotView): Action {
    const { action: discardAction, shanten: bestSh, ukeire: bestU } = this.hardDiscardPick(view);
    const kongs = kongOptions(view.options);
    if (kongs.length === 0) return discardAction;

    const m = view.melds.length;
    const vis = publicVisible(view);
    let chosen = -1;
    let chosenS = MAX_SHANTEN;
    let chosenU = -1;

    for (let i = 0; i < kongs.length; i++) {
      const o = kongs[i]!;
      const shape = kongShape(view.hand, m, o);
      if (!shape.ok) continue;
      const v2 = vis.slice();
      if (o.kind === 'angang') v2[shape.tile]! += 4;
      else v2[shape.tile]! += 1;
      const s = this.shantenCached(shape.hand, shape.meldCount);
      const u = this.ukeireCached(shape.hand, shape.meldCount, v2).remaining;
      if (s < bestSh || (s === bestSh && u >= bestU)) {
        if (chosen < 0 || s < chosenS || (s === chosenS && u > chosenU)) {
          chosen = i;
          chosenS = s;
          chosenU = u;
        }
      }
    }
    if (chosen >= 0) return actionFromOption(kongs[chosen]!);
    return discardAction;
  }

  private hardResponse(view: BotView): Action {
    const m = view.melds.length;
    const hand = view.hand;
    const vis = publicVisible(view);
    const claim = view.claimTile;

    const passS = this.shantenCached(hand, m);
    const passU = this.ukeireCached(hand, m, vis).remaining;
    let bestKind: ActionKind = 'pass';
    let bestS = passS;
    let bestU = passU;

    if (
      findOption(view.options, 'minggang') &&
      claim !== undefined &&
      isValidTile(claim) &&
      hand[claim]! >= 3
    ) {
      const c = hand.slice();
      c[claim]! -= 3;
      const v2 = vis.slice();
      v2[claim]! += 3;
      const s = this.shantenCached(c, m + 1);
      const u = this.ukeireCached(c, m + 1, v2).remaining;
      if (efficiencyNotWorse(s, u, passS, passU)) {
        bestKind = 'minggang';
        bestS = s;
        bestU = u;
      }
    }

    if (
      findOption(view.options, 'peng') &&
      claim !== undefined &&
      isValidTile(claim) &&
      hand[claim]! >= 2
    ) {
      const h2 = hand.slice();
      h2[claim]! -= 2;
      const v2 = vis.slice();
      v2[claim]! += 2;
      const { shanten: s, ukeire: u } = this.bestAfterDiscard(h2, m + 1, v2, true);
      if (s < bestS || (s === bestS && u > bestU)) {
        bestKind = 'peng';
        bestS = s;
        bestU = u;
      }
    }

    return bestKind === 'minggang' ? { kind: 'minggang', tile: claim } : { kind: bestKind };
  }
}

export function chooseBotAction(level: BotLevel, view: BotView, rng?: Rng): Action {
  return new BotAgent(level, rng).decide(view);
}
