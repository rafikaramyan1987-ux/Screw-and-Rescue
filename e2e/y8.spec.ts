import { test, expect, type Page } from '@playwright/test';
import { toasts, watchToasts } from './toasts';
import { playLevel1, returning, watchErrors } from './portal';

/** Y8 build (the shipped dist-y8/index.html) with a stand-in for https://cdn.y8.com/minimal-sdk/2-0/y8.min.js. */
const SDK_URL = 'https://cdn.y8.com/minimal-sdk/2-0/y8.min.js';
const STUB = `
(() => {
  const s8 = (window.__y8 = { calls: [], mode: 'ad', muted: [] });
  const app = () => document.getElementById('app');
  const sdk = {
    init: (appConfig, adConfig) => { s8.calls.push('init:' + JSON.stringify(appConfig) + ':' + JSON.stringify(adConfig)); setTimeout(adConfig.onReady, 50); },
    onAuth: (cb) => { s8.calls.push('onAuth'); setTimeout(() => cb(null, null), 50); },
    showAd: (o) => {
      s8.calls.push('showAd:' + o.type);
      if (s8.mode === 'noad') { setTimeout(() => o.adBreakDone && o.adBreakDone({ breakStatus: 'notReady' }), 50); return Promise.resolve(); }
      const play = (reward) => {
        o.beforeAd && o.beforeAd();
        // during the ad: the game must be paused (frozen) and blocked
        setTimeout(() => s8.muted.push(app().classList.contains('frozen') && app().classList.contains('blocked')), 100);
        setTimeout(() => {
          if (reward) o.adViewed && o.adViewed();
          o.afterAd && o.afterAd();
          o.adBreakDone && o.adBreakDone({ breakStatus: 'viewed' });
        }, 400);
      };
      if (o.type === 'reward') o.beforeReward && o.beforeReward(() => play(true));
      else play(false);
      return Promise.resolve();
    },
  };
  window.y8 = { sdk: () => sdk, emitReadyEvent: () => window.dispatchEvent(new Event('y8sdk.ready')) };
  window.dispatchEvent(new Event('y8sdk.ready'));
})();`;

type Y8Win = { __y8: { calls: string[]; mode: string; muted: boolean[] }; __skew: number };
/** Date.now() can be moved forward (the game's 180 s ad pacing reads it) without waiting 3 minutes */
const skewable = (page: Page) =>
  page.addInitScript(() => {
    const now = Date.now.bind(Date);
    (window as unknown as Y8Win).__skew = 0;
    Date.now = () => now() + (window as unknown as Y8Win).__skew;
  });
/** levels 1 and 2 (tutorial hand): real clicks where the hand points until the result card's Next shows */
async function playTutorialLevel(page: Page, n: number): Promise<void> {
  await expect(page.getByTestId('level')).toHaveText(`Level ${n}`, { timeout: 60_000 });
  const next = page.getByTestId('next');
  for (let i = 0; i < 60 && !(await next.isVisible()); i++) {
    await page.waitForTimeout(700);
    const hand = page.locator('.hand');
    if (!(await hand.isVisible())) continue;
    const box = await hand.boundingBox();
    if (box) await page.mouse.click(box.x + 14, box.y + 4);
  }
  await expect(next).toBeVisible({ timeout: 30_000 });
}
const skip = (page: Page, s: number) => page.evaluate((s) => ((window as unknown as Y8Win).__skew += s * 1000), s);
const calls = (page: Page) => page.evaluate(() => (window as unknown as Y8Win).__y8.calls);
const ads = async (page: Page) => (await calls(page)).filter((c) => c.startsWith('showAd'));
const stub = (page: Page) => page.route(SDK_URL, (r) => r.fulfill({ contentType: 'text/javascript', body: STUB }));

test('Y8 build: CDN SDK async in <head>, portal-snippet init before any ad, no ad in the first 180 s, next on Next after 180 s, level 1 played, no console errors', async ({ page }) => {
  const errors = watchErrors(page);
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await skewable(page);
  await stub(page);
  await page.goto('/');
  await expect(page.getByTestId('play')).toBeVisible({ timeout: 60_000 });
  expect(await page.evaluate(() => [...document.querySelectorAll('script[src]')].map((s) => [s.parentElement!.tagName, s.getAttribute('src'), (s as HTMLScriptElement).async]))).toEqual([['HEAD', SDK_URL, true]]);
  await expect.poll(() => calls(page)).toEqual([
    'init:{"appId":"6af4b159ca1c6869a74e059b","autoLogin":true}:{"gameId":"292545","preloadAdBreaks":"on","sound":"on"}',
    'onAuth',
  ]);
  await page.waitForTimeout(500);
  expect(await ads(page)).toEqual([]); // nothing automatic
  // the first 180 s after the game starts: no interstitial (not on Play, not after level 1)
  await page.getByTestId('play').click();
  await playLevel1(page);
  await page.getByTestId('next').click();
  await expect(page.getByTestId('level')).toHaveText('Level 2', { timeout: 30_000 });
  expect(await ads(page)).toEqual([]);
  // level 2 ends 3 minutes after the game started: its Next may show one (`next`)
  await skip(page, 181);
  await playTutorialLevel(page, 2);
  await page.getByTestId('next').click();
  await expect(page.getByTestId('level')).toHaveText('Level 3', { timeout: 30_000 });
  expect(await ads(page)).toEqual(['showAd:next']);
  expect(await page.evaluate(() => (window as unknown as Y8Win).__y8.muted)).toEqual([true]);
  // init came first: every ad call follows it
  expect((await calls(page))[0]).toMatch(/^init:/);
  expect(requests.filter((u) => !u.startsWith('http://localhost') && !u.startsWith('data:') && !u.startsWith('blob:'))).toEqual([SDK_URL]);
  expect(errors).toEqual([]);
});

test('rewarded: ▶ AD badge + "Watch ad" + the reward, granted after adViewed; no ad = disabled "Ad unavailable" + "No ad available right now, try later"', async ({ page }) => {
  const errors = watchErrors(page);
  await stub(page);
  await returning(page);
  await page.goto('/');
  await page.getByTestId('play').click({ timeout: 60_000 });
  await expect(page.getByTestId('level')).toHaveText('Level 6', { timeout: 30_000 });
  const slot = page.getByTestId('booster-slot');
  await expect(slot.locator('.lbl')).not.toBeEmpty();
  await expect(slot.locator('.cost svg')).toHaveCount(1); // the ad badge
  await expect(slot.locator('.cost .adbadge')).toHaveText('AD');
  await expect(slot.locator('.cost b')).toHaveCount(0);
  await expect(slot.locator('.adl')).toHaveText('Watch ad');
  await expect(slot.locator('.adl')).toBeVisible();
  await expect(slot).toBeEnabled();
  // no ad available: the game says so and goes on, no reward
  await page.evaluate(() => ((window as unknown as Y8Win).__y8.mode = 'noad'));
  await watchToasts(page);
  // every state the button goes through (the headless browser renders slowly: sampled in the page)
  await page.evaluate(() => {
    const el = document.querySelector<HTMLButtonElement>('[data-testid=booster-slot]')!;
    const seen = ((window as unknown as { __slot: string[] }).__slot = [] as string[]);
    const note = () => seen.push(`${el.querySelector('.adl')!.textContent}|${el.disabled ? 'disabled' : 'enabled'}`);
    new MutationObserver(note).observe(el, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await slot.click();
  await expect.poll(() => toasts(page)).toContain('No ad available right now, try later');
  await expect(slot).not.toHaveClass(/off/);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __slot: string[] }).__slot)).toContain('Ad unavailable|disabled');
  await expect(slot).toBeEnabled({ timeout: 15_000 });
  await expect(slot.locator('.adl')).toHaveText('Watch ad');
  // an ad: the reward only after adViewed
  await page.evaluate(() => ((window as unknown as Y8Win).__y8.mode = 'ad'));
  await slot.click();
  await expect.poll(() => ads(page)).toEqual(['showAd:reward', 'showAd:reward']);
  await expect(slot).toHaveClass(/off/, { timeout: 10_000 }); // the +1 slot was granted and used
  await expect(page.getByTestId('level')).toHaveText('Level 6');
  expect(errors).toEqual([]);
});

test('window blur / hidden page pause the game, focus resumes it', async ({ page }) => {
  const errors = watchErrors(page);
  await stub(page);
  await page.goto('/');
  await page.getByTestId('play').click({ timeout: 60_000 });
  await expect(page.getByTestId('level')).toHaveText('Level 1', { timeout: 30_000 });
  expect(await ads(page)).toEqual([]); // first 180 s: no start ad
  await expect(page.locator('#app')).not.toHaveClass(/frozen/, { timeout: 10_000 });
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(page.locator('#app')).toHaveClass(/frozen/);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('#app')).not.toHaveClass(/frozen/);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('#app')).toHaveClass(/frozen/);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('#app')).not.toHaveClass(/frozen/);
  expect(errors).toEqual([]);
});

test('SDK blocked (ad blocker): the game is fully playable without ads', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(SDK_URL, (r) => r.abort('blockedbyclient'));
  await page.goto('/');
  await page.getByTestId('play').click({ timeout: 60_000 });
  await playLevel1(page);
  await page.getByTestId('next').click();
  await expect(page.getByTestId('level')).toHaveText('Level 2', { timeout: 30_000 });
  expect(errors).toEqual([]);
});

test('SDK blocked: the rewarded buttons stay labelled but disabled, "Ad unavailable"', async ({ page }) => {
  await page.route(SDK_URL, (r) => r.abort('blockedbyclient'));
  await returning(page);
  await page.goto('/');
  await page.getByTestId('play').click({ timeout: 60_000 });
  await expect(page.getByTestId('level')).toHaveText('Level 6', { timeout: 30_000 });
  for (const b of ['slot', 'undo', 'hammer']) {
    const el = page.getByTestId(`booster-${b}`);
    await expect(el.locator('.cost .adbadge')).toHaveText('AD');
    await expect(el.locator('.adl')).toHaveText('Ad unavailable');
    await expect(el).toBeDisabled();
  }
});
