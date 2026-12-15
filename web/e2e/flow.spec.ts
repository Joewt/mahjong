import { expect, test, type Browser, type Page } from '@playwright/test';

const BASE = 'http://127.0.0.1:18090';

interface Flags {
  selfDraws: number;
  pengs: number;
  gangs: number;
  discards: number;
}

async function newPlayer(browser: Browser, viewport = { width: 1440, height: 920 }) {
  const context = await browser.newContext({ viewport, baseURL: BASE });
  const page = await context.newPage();
  return { context, page };
}

/** Pick a discard using a small client-side heuristic over the rendered hand. */
async function chooseDiscardTile(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>('.hand-tile'));
    const counts = new Array<number>(34).fill(0);
    for (const el of els) {
      const t = Number(el.dataset.tile);
      if (Number.isInteger(t) && t >= 0 && t < 34) counts[t] += 1;
    }
    const keep = (t: number): number => {
      const n = counts[t];
      if (!n) return -100;
      if (n >= 4) return 130;
      if (n === 3) return 105;
      if (n === 2) return 65;
      if (t >= 27) return 0;
      const pos = t % 9;
      let score = pos === 0 || pos === 8 ? 3 : 9;
      if (pos >= 2 && pos <= 6) score += 1;
      const base = Math.floor(t / 9) * 9;
      const add = (idx: number, mult: number) => {
        if (idx >= 0 && idx < 9 && counts[base + idx] > 0) {
          score += mult * Math.min(2, counts[base + idx]);
        }
      };
      add(pos - 1, 8);
      add(pos + 1, 8);
      add(pos - 2, 4);
      add(pos + 2, 4);
      return score;
    };
    let best = -1;
    let bestVal = Number.POSITIVE_INFINITY;
    for (let t = 0; t < 34; t += 1) {
      if (counts[t] > 0) {
        const v = keep(t);
        if (v < bestVal) {
          bestVal = v;
          best = t;
        }
      }
    }
    return best >= 0 ? best : null;
  });
}

/** Try to make one legal move on behalf of a human page. */
async function actIfPossible(page: Page, flags: Flags): Promise<boolean> {
  if (page.isClosed()) return false;
  if (await page.getByTestId('table-board').isHidden().catch(() => true)) return false;
  if (await page.getByTestId('round-result-modal').isVisible().catch(() => false)) return false;
  const bar = page.getByTestId('action-bar');
  if (!(await bar.isVisible().catch(() => false))) return false;

  const enabled = async (selector: string) => {
    const loc = bar.locator(selector).first();
    if ((await loc.count().catch(() => 0)) === 0) return null;
    if (!(await loc.isVisible().catch(() => false))) return null;
    if (!(await loc.isEnabled().catch(() => false))) return null;
    return loc;
  };
  const tryClick = async (loc: ReturnType<typeof bar.locator> | null): Promise<boolean> => {
    if (!loc) return false;
    try {
      await loc.click({ timeout: 1800 });
      return true;
    } catch {
      return false;
    }
  };

  // 1. Always take a self-draw win.
  if (await tryClick(await enabled('[data-action="self_draw"]'))) {
    flags.selfDraws += 1;
    return true;
  }
  // 2. Concealed / added kong when offered.
  if (await tryClick(await enabled('[data-action="angang"]'))) {
    flags.gangs += 1;
    return true;
  }
  if (await tryClick(await enabled('[data-action="bugang"]'))) {
    flags.gangs += 1;
    return true;
  }
  // 3. Claim responses: prefer peng / direct kong over passing.
  if (await tryClick(await enabled('[data-action="peng"]'))) {
    flags.pengs += 1;
    return true;
  }
  if (await tryClick(await enabled('[data-action="minggang"]'))) {
    flags.gangs += 1;
    return true;
  }
  if (await tryClick(await enabled('[data-action="pass"]'))) {
    return true;
  }
  // 4. Acting turn: select a tile and confirm via button or two-tap.
  const discardOpt = bar.locator('[data-action="discard"]');
  if ((await discardOpt.count().catch(() => 0)) > 0) {
    const tile = await chooseDiscardTile(page);
    if (tile === null) return false;
    const tileLoc = page.locator(`.hand-tile[data-tile="${tile}"]`).first();
    try {
      await tileLoc.click({ timeout: 1500 });
    } catch {
      return false;
    }
    await page.waitForTimeout(35);
    if (flags.discards % 2 === 0) {
      // Confirm with the explicit "出牌" button.
      const confirm = await enabled('[data-action="discard"]');
      if (confirm) {
        try {
          await confirm.click({ timeout: 1500 });
        } catch {
          // fall through to re-check selection
        }
      }
    } else {
      // Two-tap rule: tap the already selected tile again.
      const selected = page.locator('.hand-tile.is-selected').first();
      try {
        await selected.click({ timeout: 1500 });
      } catch {
        // ignore: the state may have advanced by timeout
      }
    }
    flags.discards += 1;
    // If still selected (click failed), try the button once more.
    if ((await page.locator('.hand-tile.is-selected').count().catch(() => 0)) > 0) {
      const confirm = await enabled('[data-action="discard"]');
      if (confirm) await confirm.click({ timeout: 1000 }).catch(() => {});
    }
    return true;
  }
  return false;
}

async function modalVisible(page: Page): Promise<boolean> {
  return page
    .getByTestId('round-result-modal')
    .isVisible()
    .catch(() => false);
}

/** Ask the host UI to end & settle, handling a result modal if it is open. */
async function endMatch(page: Page): Promise<void> {
  if (await modalVisible(page)) {
    await page.locator('[data-testid="round-result-modal"] [data-action="end-match-modal"]').click();
  } else {
    await page.getByTestId('end-match').click();
  }
  await expect(page.getByTestId('confirm-dialog-confirm')).toBeVisible();
  await page.getByTestId('confirm-dialog-confirm').click();
}

test('full invite flow: create, join, replace bot, play, settle, history, rematch', async ({ browser }) => {
  const host = await newPlayer(browser);
  const guest = await newPlayer(browser);
  const third = await newPlayer(browser);
  const flags: Flags = { selfDraws: 0, pengs: 0, gangs: 0, discards: 0 };
  const humanPages = [host.page, guest.page, third.page];

  // 1. Host creates a room from the home page.
  await host.page.goto('/');
  await host.page.getByLabel('昵称').fill('房主阿明');
  await host.page.getByTestId('create-room').click();
  await host.page.waitForURL(/\/r\/[A-Z0-9]{6}$/);
  await host.page.getByTestId('invite-code').waitFor();
  const code = (await host.page.getByTestId('room-code').innerText()).trim();
  expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);

  // 2. Host adds a robot at seat 3 and switches it to hard.
  await host.page.getByTestId('add-bot-2').click();
  await expect(host.page.getByTestId('lobby-seat-2')).toHaveAttribute('data-kind', 'bot');
  await host.page.getByTestId('bot-level-2').selectOption('hard');
  await expect(host.page.getByTestId('bot-level-2')).toHaveValue('hard');

  // 3. Guest opens the invite link, enters a nickname and joins seat 1.
  await guest.page.goto(`/r/${code}`);
  await expect(guest.page.getByTestId('join-card')).toBeVisible();
  await guest.page.getByTestId('join-name').fill('小周');
  await guest.page.getByTestId('join-submit').click();
  await expect(guest.page.getByTestId('invite-code')).toBeVisible();
  await expect(guest.page.getByTestId('room-code')).toHaveText(code);
  await expect(guest.page.getByTestId('lobby-seat-1')).toHaveAttribute('data-kind', 'human');
  await expect(host.page.getByTestId('lobby-seat-1')).toHaveAttribute('data-kind', 'human');
  await expect(host.page.getByTestId('lobby-seat-1')).toContainText('小周');
  // Non-host sees waiting text, no start button.
  await expect(guest.page.getByTestId('start-match')).toHaveCount(0);
  await expect(guest.page.getByRole('status')).toContainText('等待房主开始');

  // Quick phrase broadcast in the lobby.
  await host.page.getByTestId('open-phrases').click();
  await expect(host.page.getByTestId('phrase-panel')).toBeVisible();
  await host.page.locator('[data-phrase="speed_up"]').click();
  await expect(guest.page.getByTestId('phrase-toast')).toContainText('快点啦');

  // 4. Host fills the last empty seat with a robot; a third friend then
  //    replaces the first robot seat (seat 2, the hard robot).
  await host.page.getByTestId('add-bot-3').click();
  await expect(host.page.getByTestId('lobby-seat-3')).toHaveAttribute('data-kind', 'bot');
  await third.page.goto(`/r/${code}`);
  await expect(third.page.getByTestId('join-card')).toBeVisible();
  await third.page.getByTestId('join-name').fill('小美');
  await third.page.getByTestId('join-submit').click();
  await expect(third.page.getByTestId('invite-code')).toBeVisible();
  // Third player takes the empty seat first? There is none, so the robot at
  // seat 2 is replaced. (Before adding bot at seat 3, seat 3 was empty, but
  // the host already filled it above, so seat 2 is the first robot.)
  await expect(third.page.getByTestId('lobby-seat-2')).toHaveAttribute('data-kind', 'human');
  await expect(third.page.getByTestId('lobby-seat-2')).toContainText('小美');
  await expect(host.page.getByTestId('lobby-seat-2')).toHaveAttribute('data-kind', 'human');
  await expect(host.page.getByTestId('lobby-seat-3')).toHaveAttribute('data-kind', 'bot');
  await expect(host.page.getByTestId('lobby-seat-3')).toContainText('机器人');

  // 5. Host starts; room locks; all three humans land on the table.
  await host.page.getByTestId('start-match').click();
  for (const p of humanPages) {
    await expect(p.getByTestId('table-board')).toBeVisible({ timeout: 15_000 });
  }
  await expect(host.page.getByTestId('round-chip')).toContainText('第 1 局');
  await expect(host.page.getByTestId('wall-left')).toHaveText(/^\d+$/);
  await expect(host.page.getByTestId('zone-bottom').locator('.hand-tile').first()).toBeVisible();
  // A newcomer opening the invite link is rejected immediately because the
  // room is locked; existing seats can still reconnect by token.
  const newcomer = await newPlayer(browser);
  await newcomer.page.goto(`/r/${code}`);
  await expect(newcomer.page.getByTestId('notice-card')).toBeVisible();
  await expect(newcomer.page.getByTestId('notice-card')).toContainText('房间已开局');
  await newcomer.context.close();

  // 6. Play automatically across human pages until we observe at least one
  //    self-draw win and a peng/gang claim. Record every round result seen in
  //    the modal (it is visible during the automatic pause between rounds).
  const seenRoundKeys = new Set<string>();
  const roundResults: { roundNo: number; title: string; text: string }[] = [];
  const deadline = Date.now() + 110_000;
  let sawWin = false;
  let sawClaim = false;
  while (Date.now() < deadline) {
    // Inspect result modals and dismiss them on every human page so the next
    // round can be played smoothly.
    let modalOpen = false;
    for (const p of humanPages) {
      if (await modalVisible(p)) {
        modalOpen = true;
        break;
      }
    }
    if (modalOpen) {
      // Read from the host's modal if present, otherwise from any page.
      for (const p of humanPages) {
        if (await modalVisible(p)) {
          const modal = p.getByTestId('round-result-modal');
          const ribbon = (await modal.locator('.round-result__ribbon').innerText().catch(() => '')).trim();
          const title = (await modal.locator('.round-result__title').innerText().catch(() => '')).trim();
          const key = `${ribbon}|${title}`;
          if (!seenRoundKeys.has(key)) {
            seenRoundKeys.add(key);
            const text = await modal.innerText();
            roundResults.push({ roundNo: roundResults.length + 1, title, text });
            if (title.includes('自摸')) sawWin = true;
            expect(text).toMatch(/本局|累计/);
          }
          await modal.locator('[data-action="dismiss-result"]').click({ timeout: 2000 }).catch(() => {});
        }
      }
      await host.page.waitForTimeout(120);
      continue;
    }
    if (sawWin && sawClaim && flags.discards >= 4) break;
    for (const p of humanPages) {
      await actIfPossible(p, flags).catch(() => false);
    }
    if (flags.pengs + flags.gangs > 0) sawClaim = true;
    await host.page.waitForTimeout(70);
  }
  // eslint-disable-next-line no-console
  console.log('E2E play summary', JSON.stringify({ flags, roundResults: roundResults.map((r) => ({ title: r.title })) }));
  expect(flags.discards).toBeGreaterThan(0);
  expect(sawWin, `expected a self-draw result; saw ${JSON.stringify(roundResults.map((r) => r.title))}`).toBe(true);
  expect(sawClaim, 'expected at least one peng/gang claim by a human').toBe(true);
  expect(roundResults.length).toBeGreaterThan(0);

  // 7. Host ends and settles (with confirmation). Every page lands on the
  //    settlement screen.
  await endMatch(host.page);
  for (const p of humanPages) {
    await expect(p.locator('.settlement-screen')).toBeVisible({ timeout: 15_000 });
    await expect(p.locator('.rank-card')).toHaveCount(4);
  }
  await expect(host.page.locator('.settlement__hero')).toContainText('房主阿明');
  await expect(host.page.getByTestId('round-list').locator('.round-row').first()).toBeVisible();
  // Guest cannot rematch, host sees the button.
  await expect(guest.page.getByTestId('play-again')).toHaveCount(0);
  await expect(guest.page.locator('.settlement__next')).toContainText('等待房主');
  await expect(host.page.getByTestId('play-again')).toBeVisible();

  // 8. History page shows the finished match and marks the host's seat.
  const historyPage = await host.context.newPage();
  await historyPage.goto(`/history?room=${code}`);
  await expect(historyPage.locator('.history-match').first()).toBeVisible();
  await expect(historyPage.locator('.history-match').first()).toContainText('已结算');
  await expect(historyPage.locator('.history-match').first()).toContainText('房主阿明');
  await expect(historyPage.locator('.history-match').first().locator('.history-player.is-me')).toContainText('房主阿明');
  await expect(historyPage.locator('.history-match').first()).toContainText('各局明细');
  await historyPage.close();

  // 9. Host clicks "再来一局": everyone returns to the lobby, seats retained,
  //    scores cleared, robot level can be adjusted before the next match.
  await host.page.getByTestId('play-again').click();
  for (const p of humanPages) {
    await expect(p.getByTestId('invite-code')).toBeVisible({ timeout: 12_000 });
  }
  await expect(host.page.getByTestId('lobby-seat-0')).toHaveAttribute('data-kind', 'human');
  await expect(host.page.getByTestId('lobby-seat-1')).toHaveAttribute('data-kind', 'human');
  await expect(host.page.getByTestId('lobby-seat-2')).toHaveAttribute('data-kind', 'human');
  await expect(host.page.getByTestId('lobby-seat-3')).toHaveAttribute('data-kind', 'bot');
  await expect(host.page.getByTestId('bot-level-3')).toHaveValue('normal');
  await host.page.getByTestId('bot-level-3').selectOption('easy');
  await expect(host.page.getByTestId('bot-level-3')).toHaveValue('easy');

  // Start a fresh match: round counter resets to round 1 and the new match is
  // persisted separately from the old one.
  await host.page.getByTestId('start-match').click();
  await expect(host.page.getByTestId('table-board')).toBeVisible();
  await expect(host.page.getByTestId('round-chip')).toContainText('第 1 局');
  await guest.page.getByTestId('table-board').waitFor();
  await endMatch(host.page);
  await expect(host.page.locator('.settlement-screen')).toBeVisible();
  await historyPageHistoryCheck(host.page, code);
  await Promise.all([host.context.close(), guest.context.close(), third.context.close()]);
});

async function historyPageHistoryCheck(page: Page, code: string) {
  const hp = await page.context().newPage();
  await hp.goto(`/history?room=${code}`);
  await expect(hp.locator('.history-match')).toHaveCount(2, { timeout: 10_000 });
  const texts = await hp.locator('.history-match').allInnerTexts();
  expect(texts[0]).toContain('房主阿明');
  expect(texts.join('\n')).toContain('已结算');
  await hp.close();
}

test('reload reconnect, quick phrases, locked room and mobile layout', async ({ browser }) => {
  // Host creates a room and starts with robots.
  const host = await newPlayer(browser);
  await host.page.goto('/');
  await host.page.getByLabel('昵称').fill('重连测试');
  await host.page.getByTestId('create-room').click();
  await host.page.waitForURL(/\/r\/[A-Z0-9]{6}$/);
  const code = (await host.page.getByTestId('room-code').innerText()).trim();

  // A second human joins, then opens the room while it is still in the lobby.
  const guest = await newPlayer(browser, { width: 390, height: 844 });
  await guest.page.goto(`/r/${code}`);
  await guest.page.getByTestId('join-name').fill('手机玩家');
  await guest.page.getByTestId('join-submit').click();
  await expect(guest.page.getByTestId('invite-code')).toBeVisible();
  // Mobile portrait lobby fits without horizontal overflow.
  const widths = await guest.page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(widths[0]).toBeLessThanOrEqual(widths[1] + 1);
  await guest.page.screenshot({ path: 'test-results/mobile-lobby.png' });

  // Quick phrase broadcast + client-side cooldown indicator.
  await guest.page.getByTestId('open-phrases').click();
  await guest.page.locator('[data-phrase="nice"]').click();
  await expect(host.page.getByTestId('phrase-toast')).toContainText('打得好');
  await guest.page.getByTestId('open-phrases').click();
  await expect(guest.page.locator('.phrase-panel__cooling')).toBeVisible();
  await expect(guest.page.locator('[data-phrase="haha"]')).toBeDisabled();
  await expect(guest.page.locator('[data-phrase="haha"]')).toBeEnabled({ timeout: 4000 });
  await guest.page.locator('[data-phrase="haha"]').click();
  await expect(host.page.getByTestId('phrase-toast')).toContainText('哈哈哈');

  // Host starts with robots; guest's page reloads, reconnects by token and
  // returns to the same seat at the table.
  await host.page.getByTestId('start-match').click();
  await expect(host.page.getByTestId('table-board')).toBeVisible();
  await expect(guest.page.getByTestId('table-board')).toBeVisible();
  await guest.page.reload();
  await expect(guest.page.getByTestId('table-board')).toBeVisible({ timeout: 12_000 });
  await expect(guest.page.getByTestId('zone-bottom')).toContainText('手机玩家');

  // Tablet/landscape/phone table layouts do not scroll horizontally.
  for (const vp of [
    { width: 390, height: 844 },
    { width: 844, height: 390 },
    { width: 768, height: 1024 },
  ]) {
    await guest.page.setViewportSize(vp);
    await guest.page.waitForTimeout(150);
    const overflow = await guest.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `horizontal overflow at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
    await guest.page.screenshot({ path: `test-results/table-${vp.width}x${vp.height}.png` });
  }

  // Latecomer is rejected with the locked-room notice.
  const late = await newPlayer(browser);
  await late.page.goto(`/r/${code}`);
  await expect(late.page.getByTestId('notice-card')).toBeVisible();
  await expect(late.page.getByTestId('notice-card')).toContainText('房间已开局');

  // Host ends the match so the room settles cleanly.
  await endMatch(host.page);
  await expect(host.page.locator('.settlement-screen')).toBeVisible({ timeout: 15_000 });
  await expect(guest.page.locator('.settlement-screen')).toBeVisible({ timeout: 15_000 });

  await Promise.all([host.context.close(), guest.context.close(), late.context.close()]);
});
