import { type Clock, realClock } from './types';

/** Y8: at least this long between two ads that interrupt play, and no interstitial this long after the game starts (ms). */
export const AD_INTERVAL = 180_000;

/**
 * Interstitial pacing (Y8 rule): an interstitial (level end, retry, menu…) is shown only if at least `interval` has
 * passed since the last ad of ANY kind that interrupted play (interstitial or rewarded), and never during the first
 * `interval` after the game started. Never one after every level: a skipped break simply continues the game.
 * The clock is injected, so the rule is unit-tested with a fake clock (tests/adScheduler.test.ts).
 */
export class AdScheduler {
  /** the game start counts as the last interruption: nothing during the first `interval` */
  private last: number;
  constructor(
    private clock: Clock = realClock,
    readonly interval = AD_INTERVAL,
  ) {
    this.last = clock.now();
  }

  /** ms since the last ad (or the game start) */
  get since(): number {
    return this.clock.now() - this.last;
  }

  /** an interstitial may be shown now */
  canShowInterstitial(): boolean {
    return this.since >= this.interval;
  }

  /** an ad of any kind interrupted play (call when it starts, and again when it ends: the gap counts from its end) */
  noteAd(): void {
    this.last = this.clock.now();
  }
}
