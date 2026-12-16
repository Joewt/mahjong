import { describe, expect, it } from 'vitest';
import { BotAgent, type BotLevel, type BotView } from '../bot/bot';
import { SeededRng } from '../core/rng';
import { COPIES_PER_KIND, NUM_TILE_KINDS, NUM_TILES } from '../core/tile';
import { Wall } from '../core/wall';
import { GameState } from './game';

function countAllTilesInGame(g: GameState): number[] {
  const counts = new Array<number>(NUM_TILE_KINDS).fill(0);
  const rem = g.wall.remainingCounts();
  for (let t = 0; t < NUM_TILE_KINDS; t++) counts[t]! += rem[t]!;
  for (let s = 0; s < 4; s++) {
    for (let t = 0; t < NUM_TILE_KINDS; t++) counts[t]! += g.hands[s]![t]!;
    for (const d of g.discards[s]!) counts[d]!++;
    for (const m of g.melds[s]!) {
      counts[m.tile]! += m.kind === 'peng' ? 3 : 4;
    }
  }
  return counts;
}

function assertConserved(g: GameState): void {
  const counts = countAllTilesInGame(g);
  let total = 0;
  for (let t = 0; t < NUM_TILE_KINDS; t++) {
    expect(counts[t]).toBe(COPIES_PER_KIND);
    total += counts[t]!;
  }
  expect(total).toBe(NUM_TILES);
}

function makeBotView(g: GameState, seat: number): BotView {
  return {
    seat,
    hand: g.hands[seat]!.slice(),
    melds: g.melds[seat]!.map((m) => ({ ...m })),
    discards: [
      g.discards[0].slice(),
      g.discards[1].slice(),
      g.discards[2].slice(),
      g.discards[3].slice(),
    ],
    allMelds: [
      g.melds[0].map((m) => ({ ...m })),
      g.melds[1].map((m) => ({ ...m })),
      g.melds[2].map((m) => ({ ...m })),
      g.melds[3].map((m) => ({ ...m })),
    ],
    options: g.availableActions(seat),
    claimTile: g.lastDiscard?.tile,
    hasClaim: g.lastDiscard !== null,
  };
}

describe('game & bot simulation', () => {
  it('deals 14 to dealer, 13 to others, 83 left in wall, and round-trips serialization', () => {
    const rng = new SeededRng(42);
    const wall = Wall.shuffled(rng);
    const { state } = GameState.newRound(wall, 2, 1);
    expect(state.turn).toBe(2);
    expect(state.handCount(2)).toBe(14);
    expect(state.handCount(0)).toBe(13);
    expect(state.handCount(1)).toBe(13);
    expect(state.handCount(3)).toBe(13);
    expect(state.wall.remaining()).toBe(83);
    assertConserved(state);

    const restored = GameState.deserialize(state.serialize());
    expect(restored.serialize()).toEqual(state.serialize());
    assertConserved(restored);
  });

  it('plays 200 mixed-level full rounds with tile conservation, zero-sum scores, and all meld types', () => {
    const rng = new SeededRng(20261216);
    const levels: [BotLevel, BotLevel, BotLevel, BotLevel] = ['easy', 'normal', 'hard', 'normal'];
    const agents = levels.map((lvl) => new BotAgent(lvl, rng.fork()));

    let wins = 0;
    let draws = 0;
    let pengs = 0;
    let mingGangs = 0;
    let anGangs = 0;
    let buGangs = 0;
    let dealer = 0;

    for (let round = 1; round <= 200; round++) {
      const wall = Wall.shuffled(rng);
      const { state } = GameState.newRound(wall, dealer, round);
      let steps = 0;

      while (state.phase !== 'ended') {
        steps++;
        expect(steps).toBeLessThan(600);
        const pending = state.pendingSeats();
        expect(pending.length).toBeGreaterThan(0);
        const seat = pending[0]!;
        const act = agents[seat]!.decide(makeBotView(state, seat));
        const evs = state.apply(seat, act);
        for (const ev of evs) {
          if (ev.type === 'peng') pengs++;
          else if (ev.type === 'minggang') mingGangs++;
          else if (ev.type === 'angang') anGangs++;
          else if (ev.type === 'bugang') buGangs++;
        }
      }

      assertConserved(state);
      const res = state.result!;
      const sum = res.scoreDeltas[0] + res.scoreDeltas[1] + res.scoreDeltas[2] + res.scoreDeltas[3];
      expect(sum).toBe(0);
      if (res.winnerSeat >= 0) {
        wins++;
        dealer = res.winnerSeat;
      } else {
        draws++;
      }
    }

    expect(wins).toBeGreaterThan(20);
    expect(draws).toBeGreaterThan(20);
    expect(pengs).toBeGreaterThan(50);
    expect(mingGangs + anGangs + buGangs).toBeGreaterThan(10);
  });

  it('keeps hard bot fast (< 20ms average per decision over 20 full hard rounds)', () => {
    const rng = new SeededRng(9999);
    const agents = [0, 1, 2, 3].map(() => new BotAgent('hard', rng.fork()));
    let decisions = 0;
    const t0 = performance.now();

    for (let round = 1; round <= 20; round++) {
      const { state } = GameState.newRound(Wall.shuffled(rng), round % 4, round);
      while (state.phase !== 'ended') {
        const seat = state.pendingSeats()[0]!;
        const act = agents[seat]!.decide(makeBotView(state, seat));
        decisions++;
        state.apply(seat, act);
      }
      assertConserved(state);
    }

    const elapsedMs = performance.now() - t0;
    const avgMs = elapsedMs / Math.max(1, decisions);
    expect(avgMs).toBeLessThan(20);
  });
});
