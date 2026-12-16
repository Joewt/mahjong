import { describe, expect, it } from 'vitest';
import type { ServerMessage, Snapshot, WelcomeMessage } from '../protocol/protocol';
import { ERR } from '../protocol/protocol';
import { sha256Hex } from './config';
import { ProtoError, RoomEngine, type RoomTransport } from './engine';
import { MemoryRoomStore } from './store';

class TestClock {
  nowMs = 1_700_000_000_000;
  now = () => this.nowMs;
  advance(ms: number): void {
    this.nowMs += ms;
  }
}

class FakeTransport implements RoomTransport {
  sent = new Map<string, ServerMessage[]>();
  closed = new Set<string>();

  send(connId: string, msg: ServerMessage): boolean {
    if (this.closed.has(connId)) return false;
    const list = this.sent.get(connId) ?? [];
    list.push(msg);
    this.sent.set(connId, list);
    return true;
  }

  close(connId: string): void {
    this.closed.add(connId);
  }

  lastSnapshot(connId: string): Snapshot | null {
    const list = this.sent.get(connId) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i]!;
      if (m.type === 'state' || m.type === 'welcome') return m.snapshot;
    }
    return null;
  }

  messages(connId: string): ServerMessage[] {
    return this.sent.get(connId) ?? [];
  }
}

async function tokPair(raw: string): Promise<{ token: string; tokenHash: string }> {
  return { token: raw, tokenHash: await sha256Hex(raw) };
}

describe('RoomEngine lifecycle, hibernation, security & history', () => {
  it('supports create, join, bot management, play, hibernation restore, settle, history & rematch', async () => {
    const clock = new TestClock();
    const store = new MemoryRoomStore();
    const transport = new FakeTransport();
    const cfg = {
      turnTimeoutMs: 1000,
      responseTimeoutMs: 500,
      takeoverAfterMs: 2000,
      cleanupAfterMs: 5000,
      botDelayMinMs: 10,
      botDelayMaxMs: 20,
      resultDelayMs: 50,
      dealDelayMs: 0,
      phraseCooldownMs: 100,
      seed: 20261216,
    };

    const engine = new RoomEngine('ABCDEF', { cfg, store, transport, now: clock.now });
    const hostTok = await tokPair('host_token_1234567890');
    const created = engine.createHost('房主', hostTok.token, hostTok.tokenHash);
    expect(created.seat).toBe(0);
    expect(engine.preview()).toMatchObject({
      exists: true,
      phase: 'lobby',
      locked: false,
      humanCount: 1,
      hostName: '房主',
    });

    // Host joins via WS
    const fallback1 = await tokPair('fallback_token_111111');
    engine.join('c0', { type: 'join', code: 'ABCDEF', token: hostTok.token }, hostTok, fallback1);
    const welcome = transport.messages('c0').find((m) => m.type === 'welcome') as WelcomeMessage;
    expect(welcome.seat).toBe(0);

    // Host adds bot at seat 1 and sets level to hard
    engine.handleMessage('c0', { type: 'add_bot', requestId: 'r1', seat: 1, level: 'easy' });
    engine.handleMessage('c0', { type: 'set_bot_level', requestId: 'r2', seat: 1, level: 'hard' });
    expect(engine.seats[1]!.botLevel).toBe('hard');

    // Guest joins with duplicate name -> auto-suffixed, takes empty seat 2 first
    const guestTok = await tokPair('guest_token_1234567890');
    const fallback2 = await tokPair('fallback_token_222222');
    const j2 = engine.join(
      'c2',
      { type: 'join', code: 'ABCDEF', name: '房主', token: guestTok.token },
      guestTok,
      fallback2,
    );
    expect(j2.seat).toBe(2);
    expect(engine.seats[2]!.name).toBe('房主2');

    // Quick phrase & cooldown
    engine.handleMessage('c0', { type: 'phrase', requestId: 'p1', id: 'nice' });
    engine.handleMessage('c0', { type: 'phrase', requestId: 'p2', id: 'nice' });
    const errs = transport.messages('c0').filter((m) => m.type === 'error');
    expect(errs.some((e) => e.type === 'error' && e.code === ERR.PHRASE_COOLDOWN)).toBe(true);

    // Host starts match (seat 3 auto-filled with normal bot)
    engine.handleMessage('c0', { type: 'start', requestId: 'start1' });
    expect(engine.phase).toBe('playing');
    expect(engine.seats[3]!.kind).toBe('bot');
    expect(engine.seats[3]!.botLevel).toBe('normal');

    // New stranger is locked out
    const strangerFallback = await tokPair('stranger_token_1234567');
    expect(() =>
      engine.join('c9', { type: 'join', code: 'ABCDEF', name: '路人' }, null, strangerFallback),
    ).toThrow(ProtoError);

    // Security audit: snapshots never reveal other seats' hands, wall, or other seat's drawnTile
    const snap0 = engine.snapshot(0);
    const snap2 = engine.snapshot(2);
    expect(snap0.self.hand.length).toBeGreaterThanOrEqual(13);
    expect(snap2.self.hand.length).toBeGreaterThanOrEqual(13);
    if (snap0.turnSeat !== 0) expect(snap0.self.drawnTile).toBeNull();
    if (snap2.turnSeat !== 2) expect(snap2.self.drawnTile).toBeNull();
    const rawJson0 = JSON.stringify(snap0);
    expect(rawJson0).not.toContain('tokenHash');
    expect(rawJson0).not.toContain('"wall"');
    for (const p of snap0.players) {
      expect('hand' in p).toBe(false);
    }

    // Simulate Durable Object Hibernation & Restore mid-round!
    const serialized = JSON.stringify(engine.serialize());
    const restored = RoomEngine.deserialize(JSON.parse(serialized), {
      cfg,
      store,
      transport,
      now: clock.now,
    });
    expect(restored.version).toBe(engine.version);
    expect(restored.phase).toBe('playing');

    // Advance virtual clock through bot turns & human timeouts until at least 1 round completes
    for (let step = 0; step < 800; step++) {
      if (restored.phase === 'round_end') break;
      const due = restored.nextTaskDueAt();
      if (due === null) break;
      clock.nowMs = Math.max(clock.nowMs, due);
      restored.runDueTasks(clock.nowMs);
    }
    expect(restored.phase).toBe('round_end');
    expect(restored.roundResult).not.toBeNull();

    // Advance past resultDelay -> round 2 starts automatically
    const nextRoundDue = restored.nextTaskDueAt()!;
    clock.nowMs = nextRoundDue;
    restored.runDueTasks(clock.nowMs);
    expect(restored.phase).toBe('playing');
    expect(restored.roundNo).toBe(2);

    // Host ends match and settles
    restored.handleMessage('c0', { type: 'end_match', requestId: 'end1' });
    expect(restored.phase).toBe('settled');
    expect(restored.settlement?.rounds.length).toBe(1);

    // History check marks host as mySeat = 0 and hides tokenHash
    const hist = store.historyByRoom('ABCDEF', hostTok.tokenHash);
    expect(hist.length).toBe(1);
    expect(hist[0]!.status).toBe('finished');
    expect(hist[0]!.mySeat).toBe(0);
    expect(hist[0]!.players[0]!.isMe).toBe(true);
    expect(JSON.stringify(hist)).not.toContain(hostTok.tokenHash);

    // Rematch returns to lobby, keeping humans & bot levels
    restored.handleMessage('c0', { type: 'again', requestId: 'again1' });
    expect(restored.phase).toBe('lobby');
    expect(restored.seats[1]!.botLevel).toBe('hard');
    expect(restored.totals).toEqual([0, 0, 0, 0]);
  });

  it('transfers host on disconnect, triggers takeover, and cleans up empty room', async () => {
    const clock = new TestClock();
    const store = new MemoryRoomStore();
    const transport = new FakeTransport();
    const cfg = {
      takeoverAfterMs: 1000,
      cleanupAfterMs: 3000,
      turnTimeoutMs: 5000,
      responseTimeoutMs: 5000,
      botDelayMinMs: 10,
      botDelayMaxMs: 10,
      dealDelayMs: 0,
      seed: 7,
    };

    const engine = new RoomEngine('XYZ234', { cfg, store, transport, now: clock.now });
    const t0 = await tokPair('token_host_0000000000');
    const t1 = await tokPair('token_guest_111111111');
    const fb = await tokPair('token_fallback_222222');

    engine.createHost('玩家A', t0.token, t0.tokenHash);
    engine.join('c0', { type: 'join', code: 'XYZ234', token: t0.token }, t0, fb);
    engine.join('c1', { type: 'join', code: 'XYZ234', name: '玩家B', token: t1.token }, t1, fb);
    engine.handleMessage('c0', { type: 'start', requestId: 's1' });

    // Host disconnects -> seat 1 becomes host
    engine.disconnect('c0');
    expect(engine.hostSeat).toBe(1);
    expect(engine.seats[0]!.connected).toBe(false);
    expect(engine.seats[0]!.takeover).toBe(false);

    // Advance 1000ms -> seat 0 enters takeover
    clock.advance(1000);
    engine.runDueTasks(clock.nowMs);
    expect(engine.seats[0]!.takeover).toBe(true);

    // Seat 0 reconnects -> reclaims seat, clears takeover
    engine.join('c0_new', { type: 'join', code: 'XYZ234', token: t0.token }, t0, fb);
    expect(engine.seats[0]!.connected).toBe(true);
    expect(engine.seats[0]!.takeover).toBe(false);

    // Both humans leave -> cleanup destroys room after 3000ms
    engine.disconnect('c0_new');
    engine.disconnect('c1');
    clock.advance(3000);
    engine.runDueTasks(clock.nowMs);
    expect(engine.destroyed).toBe(true);
    expect(engine.preview().exists).toBe(false);
  });

  it('caps bot turns at 10s while giving humans 60s, and tightens deadline on takeover', async () => {
    const clock = new TestClock();
    const store = new MemoryRoomStore();
    const transport = new FakeTransport();
    // Deliberately set botDelayMinMs/MaxMs above botTurnTimeoutMs to prove the 10s hard cap holds.
    const cfg = {
      turnTimeoutMs: 60_000,
      botTurnTimeoutMs: 10_000,
      responseTimeoutMs: 15_000,
      takeoverAfterMs: 2_000,
      cleanupAfterMs: 30_000,
      botDelayMinMs: 20_000,
      botDelayMaxMs: 20_000,
      resultDelayMs: 1_500,
      dealDelayMs: 1_200,
      seed: 42,
    };

    const engine = new RoomEngine('BOT10S', { cfg, store, transport, now: clock.now });
    const hostTok = await tokPair('token_host_bot10s_test');
    const fb = await tokPair('token_fb_bot10s_test1');

    engine.createHost('人类玩家', hostTok.token, hostTok.tokenHash);
    engine.join('c0', { type: 'join', code: 'BOT10S', token: hostTok.token }, hostTok, fb);
    engine.handleMessage('c0', { type: 'start', requestId: 's1' });
    expect(engine.phase).toBe('playing');

    // Step through initial bot turns (if a bot is dealer) until human seat 0 has an acting turn.
    let sawBotTurn = false;
    for (let step = 0; step < 30; step++) {
      const snap = engine.snapshot(0);
      if (snap.turnSeat === 0 && snap.self.options.some((o) => o.kind !== 'pass')) {
        break;
      }
      if (snap.turnSeat !== 0 && engine.game?.phase === 'acting') {
        sawBotTurn = true;
      }
      const due = engine.nextTaskDueAt()!;
      expect(due - clock.nowMs).toBeLessThanOrEqual(10_000);
      clock.nowMs = Math.max(clock.nowMs, due);
      engine.runDueTasks(clock.nowMs);
    }

    // Now seat 0 (human) has an acting turn -> verify 60s timeout (or 61.2s if first deal).
    let humanSnap = engine.snapshot(0);
    if (humanSnap.turnSeat !== 0 || humanSnap.self.options.length === 0) {
      throw new Error('expected human turn to be reached');
    }
    expect([60_000, 61_200]).toContain(humanSnap.self.timeoutMs);
    expect(humanSnap.self.deadlineAt - clock.nowMs).toBe(humanSnap.self.timeoutMs);

    // Human discards a tile -> advance until we observe a bot acting turn and verify <= 10s hard cap.
    const tileToDiscard = humanSnap.self.options.find((o) => o.kind === 'discard')?.tile
      ?? humanSnap.self.hand[0]!;
    engine.handleMessage('c0', {
      type: 'action',
      requestId: 'd1',
      action: 'discard',
      tile: tileToDiscard,
    });

    for (let step = 0; step < 20; step++) {
      if (engine.phase === 'playing' && engine.game?.phase === 'acting' && engine.game.turn !== 0) {
        sawBotTurn = true;
        const botSeat = engine.game.turn;
        const botVersionBefore = engine.version;
        const due = engine.nextTaskDueAt()!;
        expect(due - clock.nowMs).toBeLessThanOrEqual(10_000);
        clock.advance(10_000);
        engine.runDueTasks(clock.nowMs);
        expect(engine.version).toBeGreaterThan(botVersionBefore);
        expect(engine.game?.turn === botSeat && engine.game?.phase === 'acting').toBe(false);
        break;
      }
      const due = engine.nextTaskDueAt()!;
      clock.nowMs = Math.max(clock.nowMs, due);
      engine.runDueTasks(clock.nowMs);
    }
    expect(sawBotTurn).toBe(true);

    // Reach seat 0's acting turn again, disconnect human, trigger takeover -> deadline tightens to <= 10s.
    for (let step = 0; step < 40; step++) {
      if (engine.phase === 'round_end') {
        const due = engine.nextTaskDueAt()!;
        clock.nowMs = Math.max(clock.nowMs, due);
        engine.runDueTasks(clock.nowMs);
        continue;
      }
      humanSnap = engine.snapshot(0);
      if (humanSnap.turnSeat === 0 && humanSnap.self.options.some((o) => o.kind === 'discard')) {
        break;
      }
      const due = engine.nextTaskDueAt()!;
      clock.nowMs = Math.max(clock.nowMs, due);
      engine.runDueTasks(clock.nowMs);
    }

    humanSnap = engine.snapshot(0);
    expect(humanSnap.turnSeat).toBe(0);
    expect(humanSnap.self.timeoutMs).toBeGreaterThanOrEqual(60_000);
    const turnVersion = engine.version;
    engine.disconnect('c0');

    // Advance 2_000ms to trigger takeover; remaining deadline was ~58_000ms and must tighten to <= 10_000ms.
    clock.advance(2_000);
    engine.runDueTasks(clock.nowMs);
    expect(engine.seats[0]!.takeover).toBe(true);
    const nextDueAfterTakeover = engine.nextTaskDueAt()!;
    expect(nextDueAfterTakeover - clock.nowMs).toBeLessThanOrEqual(10_000);

    clock.advance(10_000);
    engine.runDueTasks(clock.nowMs);
    expect(engine.version).toBeGreaterThan(turnVersion + 2);
  });

  it('supports adminInspect without leaking hidden hands/wall, plus kick, notice & forceEndMatch', async () => {
    const clock = new TestClock();
    const store = new MemoryRoomStore();
    const transport = new FakeTransport();
    const engine = new RoomEngine('ADM999', {
      cfg: { dealDelayMs: 0, botDelayMinMs: 10, botDelayMaxMs: 10, seed: 9 },
      store,
      transport,
      now: clock.now,
    });
    const t0 = await tokPair('admin_test_tok_000001');
    const fb = await tokPair('admin_test_fb_000001');
    engine.createHost('房主A', t0.token, t0.tokenHash);
    engine.join('c0', { type: 'join', code: 'ADM999', token: t0.token }, t0, fb);
    engine.handleMessage('c0', { type: 'start', requestId: 's1' });

    const inspect = engine.adminInspect();
    const serialized = JSON.stringify(inspect);
    expect(inspect.code).toBe('ADM999');
    expect(inspect.seats.length).toBe(4);
    expect(serialized).not.toContain('tokenHash');
    expect(serialized).not.toContain('"wall"');
    expect(serialized).not.toContain('"drawnTile"');
    for (const p of inspect.players) {
      expect('hand' in p).toBe(false);
    }

    expect(engine.adminBroadcastNotice('系统即将维护')).toBe(1);
    expect(transport.messages('c0').some((m) => m.type === 'notice' && m.text === '系统即将维护')).toBe(true);

    expect(engine.adminKickSeat(0, '管理员移出测试')).toBe(true);
    expect(engine.seats[0]!.connected).toBe(false);
    expect(transport.closed.has('c0')).toBe(true);

    const endRes = engine.adminForceEndMatch('管理员(admin)');
    expect(endRes.ok).toBe(true);
    expect(engine.phase).toBe('settled');
    expect(engine.settlement?.endedBy).toBe('管理员(admin)');

    // Persist & restore with custom cfg override + latestMatchSummary check
    const customEngine = new RoomEngine('CFG123', {
      cfg: { turnTimeoutMs: 45_000, botTurnTimeoutMs: 8_000, dealDelayMs: 0, seed: 5 },
      store,
      transport,
      now: clock.now,
    });
    const t1 = await tokPair('cfg_test_tok_000001');
    const fb1 = await tokPair('cfg_test_fb_000001');
    customEngine.createHost('房主B', t1.token, t1.tokenHash);
    customEngine.join('c1', { type: 'join', code: 'CFG123', token: t1.token }, t1, fb1);
    customEngine.handleMessage('c1', { type: 'start', requestId: 's1' });

    const latest = store.latestMatchSummary('CFG123');
    expect(latest).not.toBeNull();
    expect(latest?.roomCode).toBe('CFG123');
    expect(latest?.status).toBe('in_progress');
    expect(latest?.players.length).toBe(4);

    // Even if restore deps omit custom cfg, deserialized engine preserves its persisted room cfg
    const restoredCustom = RoomEngine.deserialize(
      JSON.parse(JSON.stringify(customEngine.serialize())),
      { store, transport, now: clock.now },
    );
    expect(restoredCustom.cfg.turnTimeoutMs).toBe(45_000);
    expect(restoredCustom.cfg.botTurnTimeoutMs).toBe(8_000);
  });
});
