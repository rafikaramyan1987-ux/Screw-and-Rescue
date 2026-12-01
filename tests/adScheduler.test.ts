import { afterEach, describe, expect, it, vi } from 'vitest';
import { AD_INTERVAL, AdScheduler } from '../src/platform/adScheduler';
import type { Clock } from '../src/platform/types';
import { Y8Platform, type Y8Sdk } from '../src/platform/y8';

/** A fake clock: time only moves when the test says so. */
function fakeClock(): Clock & { t: number; at: (s: number) => void } {
  const timers: { at: number; fn: () => void }[] = [];
  const c = {
    t: 0,
    now: () => c.t,
    setTimeout: (fn: () => void, ms: number) => {
      const h = { at: c.t + ms, fn };
      timers.push(h);
      return h;
    },
    clearTimeout: (h: unknown) => {
      const i = timers.indexOf(h as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
    /** jump to `s` seconds after the game start */
    at: (s: number) => {
      c.t = s * 1000;
    },
  };
  return c;
}

/** the Y8 rule, as given by the Y8 review: levels finished at these times → interstitials only at 200 s and 400 s */
const FINISHED = [30, 60, 200, 210, 400];

describe('AdScheduler (Y8: interstitials at most once every 180 s)', () => {
  it('levels finished at 30 s, 60 s, 200 s, 210 s, 400 s → interstitials only at 200 s and 400 s', () => {
    const clock = fakeClock();
    const s = new AdScheduler(clock);
    expect(s.interval).toBe(180_000);
    const shown: number[] = [];
    for (const sec of FINISHED) {
      clock.at(sec);
      if (s.canShowInterstitial()) {
        shown.push(sec);
        s.noteAd();
      }
    }
    expect(shown).toEqual([200, 400]);
  });

  it('nothing during the first 180 s after the game starts; never after every level', () => {
    const clock = fakeClock();
    const s = new AdScheduler(clock);
    const shown: number[] = [];
    for (let sec = 10; sec <= 600; sec += 10) {
      clock.at(sec);
      if (s.canShowInterstitial()) {
        shown.push(sec);
        s.noteAd();
      }
    }
    expect(shown).toEqual([180, 360, 540]);
    const c2 = fakeClock();
    const fresh = new AdScheduler(c2);
    c2.at(179.999);
    expect(fresh.canShowInterstitial()).toBe(false);
    c2.at(180);
    expect(fresh.canShowInterstitial()).toBe(true);
  });

  it('the gap counts from the last ad of any kind that interrupted play (a rewarded ad too)', () => {
    const clock = fakeClock();
    const s = new AdScheduler(clock);
    clock.at(190);
    s.noteAd(); // a rewarded ad watched at 190 s
    clock.at(200);
    expect(s.canShowInterstitial()).toBe(false);
    clock.at(369.9);
    expect(s.canShowInterstitial()).toBe(false);
    clock.at(370);
    expect(s.canShowInterstitial()).toBe(true);
    expect(AD_INTERVAL).toBe(180_000);
  });
});

describe('Y8 adapter + AdScheduler (fake clock, stubbed Y8 SDK)', () => {
  afterEach(() => vi.unstubAllGlobals());

  async function y8(clock: Clock) {
    const shown: { type: string; at: number }[] = [];
    const sdk: Y8Sdk = {
      init: (_a, ad) => ad.onReady(),
      onAuth: (cb) => cb(null),
      showAd: (o) => {
        shown.push({ type: o.type, at: clock.now() / 1000 });
        const end = () => {
          o.afterAd?.();
          o.adBreakDone?.({ breakStatus: 'viewed' });
        };
        if (o.type === 'reward') {
          o.beforeReward?.(() => {
            o.beforeAd?.();
            o.adViewed?.();
            end();
          });
        } else {
          o.beforeAd?.();
          end();
        }
        return Promise.resolve();
      },
    };
    const win = Object.assign(new EventTarget(), {
      y8: { sdk: () => sdk, emitReadyEvent: () => win.dispatchEvent(new Event('y8sdk.ready')) },
    });
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
    const p = new Y8Platform(undefined, undefined, clock);
    await p.init();
    return { p, shown };
  }

  it('levels finished at 30 s, 60 s, 200 s, 210 s, 400 s → the Y8 SDK is asked for an interstitial only at 200 s and 400 s', async () => {
    const clock = fakeClock();
    const { p, shown } = await y8(clock);
    // the first Play click right away: inside the first 180 s, no `start` ad
    await p.midgame('preroll');
    for (const sec of FINISHED) {
      clock.at(sec);
      await p.midgame('between'); // Next (or Retry) on the result card
    }
    expect(shown).toEqual([
      { type: 'next', at: 200 },
      { type: 'next', at: 400 },
    ]);
  });

  it('a rewarded ad restarts the 180 s; rewarded ads themselves are never held back (the player asked for them)', async () => {
    const clock = fakeClock();
    const { p, shown } = await y8(clock);
    clock.at(150);
    await expect(p.requestAd('rewarded')).resolves.toBe('finished');
    clock.at(200);
    await p.midgame('between'); // 50 s after the rewarded ad: skipped
    clock.at(329);
    await p.midgame('between'); // 179 s: skipped
    clock.at(330);
    await p.midgame('between'); // 180 s: shown
    clock.at(331);
    await expect(p.requestAd('rewarded')).resolves.toBe('finished');
    expect(shown.map((s) => `${s.type}@${s.at}`)).toEqual(['reward@150', 'next@330', 'reward@331']);
  });
});
