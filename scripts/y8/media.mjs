// Y8 media, all into submission-y8/media/, from the real game (the web build: same game, no ad SDK — so no ads can
// ever show in the recording — with test hooks):
//  - screenshot-760x570-{1..4}.jpg (Standard Screenshots) and screenshot-1280x720-{1..4}.jpg (Widescreen Screenshots):
//    four moments of ACTIVE gameplay (no result card, no menu), each rendered natively at both sizes: level 1 with the
//    tutorial hand, level 15 mid-level, level 12 ice + lock, level 33 mid-level
//  - promo-landscape-1920x1080.jpg (Landscape Promo): the approved cover, submission/cover-1920x1080.png
//  - promo-portrait-1080x1920.jpg (Portrait Promo) and promo-card-760x570.jpg (Game Card Promo): the same cover scene +
//    logo (`?cover=portrait|landscape`, as scripts/shoot.mjs) rendered natively at those sizes
//  - gameplay-1280x720.mp4: 30 s, ONE continuous take recorded with Playwright's recordVideo (1280x720 page, 1280x720
//    video) while the built-in solver bot plays level 33 (one tap every 1.4 s: the level is not finished within the take,
//    so no result card; no menu, no tip pop-up, no ad). No cuts. Software WebGL renders about one frame per second in
//    this headless browser, so the game is stepped one 1/30 s frame per fixed wall-clock slot while recordVideo runs,
//    and the take is then retimed uniformly (every slot → 1/30 s) to real game speed: H.264, 30 fps, no sound
//   npm run build && node scripts/y8/media.mjs [--only shots,promos,video]
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { chromium } from 'playwright';
import web from '../web/game.mjs';
import { jpegInfo, videoInfo } from '../media-info.mjs';

const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : ['shots', 'promos', 'video'];
const OUT = 'submission-y8/media';
const MB = 1024 * 1024;
const PORT = Number(process.env.ART_PORT ?? 4185);
mkdirSync(OUT, { recursive: true });
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
const base = `http://localhost:${PORT}/`;
for (let i = 0; i < 60; i++) { try { await fetch(base); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

/** active gameplay only: the web store's first three moments + level 33 mid-level (instead of the result card) */
const SHOTS = [...web.shots.slice(0, 3), { ...web.shots[1], name: 'mid-level: level 33, a few screws in the toolboxes', query: '?q=high&capture=1&level=33' }];

const jpg = (png, out, w, h) => {
  execFileSync('convert', [png, '-strip', '-sampling-factor', '4:2:0', '-quality', '90', '-interlace', 'JPEG', out]);
  rmSync(png, { force: true });
  const i = jpegInfo(out);
  if (i.w !== w || i.h !== h || i.bytes >= 2 * MB) throw new Error(`${out}: ${i.w}x${i.h}, ${i.bytes} bytes`);
  console.log(`${out} (${(i.bytes / 1024).toFixed(0)} KB)`);
};

try {
  if (only.includes('shots')) {
    for (const [w, h] of [[760, 570], [1280, 720]]) {
      for (const [k, shot] of SHOTS.entries()) {
        const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
        page.on('pageerror', (e) => console.error('pageerror', e.message));
        if (shot.save) await page.addInitScript(shot.save);
        await page.goto(`${base}${shot.query ?? ''}`);
        await web.ready(page.mainFrame(), page);
        await shot.run(page.mainFrame(), page);
        await page.waitForTimeout(300);
        const png = `${OUT}/.tmp.png`;
        await page.screenshot({ path: png });
        await page.close();
        jpg(png, `${OUT}/screenshot-${w}x${h}-${k + 1}.jpg`, w, h);
        console.log(`  ${shot.name}`);
      }
    }
  }

  if (only.includes('promos')) {
    const png = `${OUT}/.tmp.png`;
    execFileSync('convert', ['submission/cover-1920x1080.png', png]);
    jpg(png, `${OUT}/promo-landscape-1920x1080.jpg`, 1920, 1080);
    for (const [w, h, cover, file] of [[1080, 1920, 'portrait', 'promo-portrait-1080x1920.jpg'], [760, 570, 'square', 'promo-card-760x570.jpg']]) {
      const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
      page.on('pageerror', (e) => console.error('pageerror', e.message));
      await page.goto(`${base}?capture=1&q=high&level=4&auto=1&cover=${cover}`);
      await page.waitForFunction(() => window.__game, null, { timeout: 120000 });
      await page.evaluate(() => window.__game.step(1 / 30, 78));
      // the logo takes the top: the toolboxes stay out of the shot (as the game's own portrait / square covers do)
      await page.evaluate(() => {
        for (const b of window.__game.game.view.boxes) b.g.visible = false;
        window.__game.step(1 / 30);
      });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(300);
      await page.screenshot({ path: png });
      await page.close();
      jpg(png, `${OUT}/${file}`, w, h);
    }
  }

  if (only.includes('video')) {
    const [W, H, FPS, LEVEL, BOT] = [1280, 720, 30, 33, 1.4];
    const SECONDS = Number(process.env.Y8_VIDEO_SECONDS ?? 30); // (a shorter take only to try the script out)
    const FRAMES = SECONDS * FPS;
    const dir = `${OUT}/.frames-video`;
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, recordVideo: { dir, size: { width: W, height: H } } });
    const rec0 = Date.now(); // recordVideo starts with the page
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('pageerror', e.message));
    await page.goto(`${base}?capture=1&q=high&level=${LEVEL}&auto=1`);
    await page.waitForFunction(() => window.__game?.state().mode === 'play', null, { timeout: 120000 });
    await page.evaluate((bot) => { window.__game.game.botDelay = bot; }, BOT);
    await page.evaluate(() => document.fonts.ready);
    // one game frame: advance 1/30 s, CSS animations follow the game clock, wait until it is on screen
    const frame = () => page.evaluate(async (ms) => {
      window.__game.step(1 / 30);
      for (const a of document.getAnimations()) {
        if (a.playState !== 'paused') a.pause();
        a.currentTime = (Number(a.currentTime) || 0) + ms;
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return window.__game.state();
    }, 1000 / FPS);
    // the slot: comfortably longer than the slowest frame, so each frame is held steady on screen before the next
    const timeRender = async () => {
      const t = Date.now();
      await page.evaluate(async () => { window.__game.game.pipe.render(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); });
      return Date.now() - t;
    };
    for (let i = 0; i < 4; i++) await timeRender(); // shaders compiled, caches warm
    const times = [];
    for (let i = 0; i < 6; i++) times.push(await timeRender());
    const worst = Math.max(...times);
    const SLOT = Math.max(1000, Math.ceil((worst * 1.6) / 100) * 100);
    console.log(`  recording: ${FRAMES} frames, one per ${SLOT} ms (frames take ${times.join(', ')} ms)`);
    const t0 = Date.now();
    let st = null;
    let late = 0;
    for (let f = 0; f < FRAMES + 2; f++) {
      st = await frame();
      if (st.mode !== 'play') throw new Error(`frame ${f}: level ${st.level} is ${st.mode} (the take must stay in play: no result card)`);
      if (f % 150 === 0) console.log(`  ${(f / FPS).toFixed(0)} s: level ${st.level}, ${st.taps} taps`);
      const wait = t0 + (f + 1) * SLOT - Date.now();
      if (wait > 0) await page.waitForTimeout(wait);
      else late++;
    }
    // a frame that overran its slot would show one frame late in the retimed video
    if (late > 3) throw new Error(`${late} frames overran their ${SLOT} ms slot: run again on a less busy machine`);
    const ui = await page.evaluate(() => ({ overlays: document.querySelectorAll('.overlay, [data-testid=result], [data-testid=lost]').length, ads: document.querySelectorAll('.adbadge').length }));
    if (ui.overlays || ui.ads) throw new Error(`the take shows a card / menu or an ad badge: ${JSON.stringify(ui)}`);
    const video = page.video();
    await ctx.close();
    const webm = await video.path();
    // the take, from the first game frame on (sampled late in each slot, once the frame is on screen), retimed: one slot → 1/30 s
    const start = (t0 - rec0 + 0.8 * SLOT) / 1000;
    const k = (SLOT / 1000) * FPS;
    const out = `${OUT}/gameplay-${W}x${H}.mp4`;
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', start.toFixed(3), '-i', webm, '-vf', `setpts=(PTS-STARTPTS)/${k},fps=${FPS}`, '-t', String(SECONDS), '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', out]);
    rmSync(dir, { recursive: true, force: true });
    const v = videoInfo(out);
    if (v.w !== W || v.h !== H || v.codec !== 'h264' || Math.abs(v.seconds - SECONDS) > 0.1 || v.bytes >= 50 * MB) throw new Error(`${out}: ${JSON.stringify(v)}`);
    console.log(`${out} (${(v.bytes / MB).toFixed(1)} MB, ${v.seconds.toFixed(1)} s; level ${st.level} still in play after ${st.taps} taps)`);
  }
} finally {
  await browser.close();
  server.kill();
}
