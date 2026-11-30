// Y8 media, all into submission-y8/media/, from the real game (the web build: same game, no ad SDK — so no ads can
// ever show in the recording — with test hooks):
//  - screenshot-760x570-{1..4}.jpg (Standard Screenshots) and screenshot-1280x720-{1..4}.jpg (Widescreen Screenshots):
//    four moments of ACTIVE gameplay (no result card, no menu), each rendered natively at both sizes: level 1 with the
//    tutorial hand, level 15 mid-level, level 12 ice + lock, level 33 mid-level
//  - promo-landscape-1920x1080.jpg (Landscape Promo): the approved cover, submission/cover-1920x1080.png
//  - promo-portrait-1080x1920.jpg (Portrait Promo) and promo-card-760x570.jpg (Game Card Promo): the same cover scene +
//    logo (`?cover=portrait|landscape`, as scripts/shoot.mjs) rendered natively at those sizes
//  - gameplay-1280x720.mp4: ONE continuous take, recorded in REAL TIME with Playwright's recordVideo (1280x720 page and
//    video): the built-in solver bot plays level 33 at real game speed (one tap every 1.4 s, so the level is not finished
//    within the take: no result card; no menu, no tip pop-up, no ad). Nothing is retimed, sped up or cut: only the
//    loading before the first gameplay frame is left out and the take ends after 32 s; H.264, no sound.
//    Real speed needs a machine with a GPU: the script measures the frame rate first and refuses below 24 fps
//    (software WebGL in a headless container renders 1-3 fps). Run it there with: node scripts/y8/media.mjs --only video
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
    const [W, H, SECONDS, LEVEL, BOT, MIN_FPS] = [1280, 720, 32, 33, 1.4, 24];
    const dir = `${OUT}/.frames-video`;
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const gpu = process.env.Y8_VIDEO_BROWSER_ARGS ? process.env.Y8_VIDEO_BROWSER_ARGS.split(' ') : [];
    const live = gpu.length ? await chromium.launch({ args: gpu, headless: process.env.HEADED !== '1' }) : browser;
    const ctx = await live.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, recordVideo: { dir, size: { width: W, height: H } } });
    const rec0 = Date.now(); // recordVideo starts with the page
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('pageerror', e.message));
    // real time: the game's own requestAnimationFrame loop, no capture hooks driving it
    await page.goto(`${base}?q=high&level=${LEVEL}`);
    await page.waitForFunction(() => window.__game?.state().mode === 'play', null, { timeout: 120000 });
    const fps = await page.evaluate(() => new Promise((r) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 2000) requestAnimationFrame(f); else r(n / 2); }; requestAnimationFrame(f); }));
    if (fps < MIN_FPS) {
      await ctx.close();
      rmSync(dir, { recursive: true, force: true });
      throw new Error(`the game renders ${fps.toFixed(1)} fps here: a real-speed take needs >= ${MIN_FPS} fps (run on a machine with a GPU, e.g. Y8_VIDEO_BROWSER_ARGS="--use-angle=default --enable-gpu" HEADED=1)`);
    }
    // the take starts here: the bot begins playing the level from its first move
    const t0 = Date.now();
    await page.evaluate((bot) => { const g = window.__game.game; g.botDelay = bot; g.autoplay = true; }, BOT);
    await page.waitForTimeout(SECONDS * 1000 + 500);
    const st = await page.evaluate(() => window.__game.state());
    const ui = await page.evaluate(() => document.querySelectorAll('.overlay, [data-testid=result], [data-testid=lost], .adbadge').length);
    if (st.mode !== 'play' || ui) throw new Error(`the take must stay in play with no card, menu or ad: ${JSON.stringify(st)}, ${ui} overlays`);
    const video = page.video();
    await ctx.close();
    if (live !== browser) await live.close();
    const webm = await video.path();
    const out = `${OUT}/gameplay-${W}x${H}.mp4`;
    // no retiming: the same frames at their recorded times, only the loading before t0 left out
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', ((t0 - rec0) / 1000).toFixed(3), '-i', webm, '-t', String(SECONDS), '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', out]);
    rmSync(dir, { recursive: true, force: true });
    const v = videoInfo(out);
    if (v.w !== W || v.h !== H || v.codec !== 'h264' || v.seconds < 30 || v.seconds > 40 || v.bytes >= 50 * MB) throw new Error(`${out}: ${JSON.stringify(v)}`);
    console.log(`${out} (${(v.bytes / MB).toFixed(1)} MB, ${v.seconds.toFixed(1)} s at ${fps.toFixed(0)} fps; level ${st.level} still in play after ${st.taps} taps)`);
  }
} finally {
  await browser.close();
  server.kill();
}
