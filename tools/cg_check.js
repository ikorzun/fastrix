#!/usr/bin/env node
// CrazyGames build check (tools/build.py --crazygames) in headless Chromium against stand-in SDKs.
// Usage: node tools/cg_check.js <arena.html> [workdir]
// Builds a copy with a test hook (window.__ev inside the game, like build_mp.py --test-hook), serves it and runs:
//   full     stand-in SDK in a Full Launch: ads play (adStarted/adFinished), Data module on
//   basic    stand-in SDK in a Basic Launch: every ad refused (adsDisabled), Data module switched off
//   blocked  no SDK at all (an ad blocker): the game must still run and save in the browser
//   new      Full Launch with an empty save: a newcomer lands straight in play (training, then the first fight)
// full / basic / blocked start with a returning player's save (a newcomer skips the menu, and no midgame comes
// after a newcomer's first match: Ivan 6.12 «со 2-го матча»).
// Checks: loadingStart/Stop, gameplayStart/Stop only around a live match, no ad at the match end or over the results,
// the midgame only after «Play again», the next match waits for it, rewarded pays only after adFinished, the
// game is paused and silent during an ad, no red blood (the splat mode only as slime; GOO=purple for purple), the save reaches the Data module and survives a reload. Exit 1 on any FAIL.
const { chromium } = require('playwright');
const cp = require('child_process'), fs = require('fs'), path = require('path'), http = require('http'), os = require('os');
const HERE = path.dirname(path.dirname(path.resolve(__filename)));
const src = process.argv[2];
if (!src) { console.error('usage: node tools/cg_check.js <arena.html> [workdir]'); process.exit(2); }
const work = process.argv[3] || fs.mkdtempSync(path.join(os.tmpdir(), 'cgcheck-'));
let html = fs.readFileSync(src, 'utf8');
const i = html.lastIndexOf('\nframe();');
if (i < 0) { console.error('no "frame();" call in the source'); process.exit(2); }
html = html.slice(0, i) + '\nwindow.__ev = (c) => eval(c);\n' + html.slice(i);
fs.mkdirSync(work, { recursive: true });
const hooked = path.join(work, path.basename(src));
fs.writeFileSync(hooked, html);
const out = path.join(work, 'cg');
// MP_URL set: the online build (tools/build_mp.py: the room code + our relay), otherwise the offline one
// pictures and sounds are files in assets/ (--crazygames default since 15.12); INLINE=1 checks the one-page build
const extra = (process.env.GOO ? ['--goo=' + process.env.GOO] : []).concat(process.env.INLINE ? ['--inline-assets'] : []);
const b = process.env.MP_URL
  ? cp.spawnSync('python3', ['-I', path.join(HERE, 'tools', 'build_mp.py'), hooked, out, '--crazygames', '--mp-url=' + process.env.MP_URL].concat(extra), { encoding: 'utf8' })
  : cp.spawnSync('python3', ['-I', path.join(HERE, 'tools', 'build.py'), '--crazygames'].concat(extra, [hooked, out]), { encoding: 'utf8' });
process.stdout.write(b.stdout); process.stderr.write(b.stderr);
if (b.status !== 0) { console.error('build failed'); process.exit(1); }

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.webp': 'image/webp', '.png': 'image/png', '.mp3': 'audio/mpeg' };
const srv = http.createServer((q, r) => {
  const f = path.join(out, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!f.startsWith(out) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
}).listen(0);
const URL = 'http://127.0.0.1:' + srv.address().port + '/';
const MPU = (process.env.MP_URL || '').replace(/\/+$/, '');   // MP_URL=<relay>: the online build; the relay is the one other host allowed

// The stand-in SDK: the shape of CrazyGames HTML5 SDK v3 the layer uses. Calls go to window.__cg (sessionStorage keeps
// the log and the Data module across a reload).
const RET = JSON.stringify({ arenaProg: JSON.stringify({ lvl: 12, xp: 100, coins: 7193, gems: 297, tut: 1, trn: 1,
  seenTips: ['move', 'look', 'fire', 'jump', 'slow', 'reload', 'wall'], wjN: 9, nb: { ch: 9, m: 9, seen: {} } }) });
const fake = (flow, data, fresh) => `
(function () {
  var log = window.__cg = JSON.parse(sessionStorage.getItem('cglog') || '[]');
  function L(m) { log.push(m); sessionStorage.setItem('cglog', JSON.stringify(log)); }
  var D = JSON.parse(sessionStorage.getItem('cgdata') || ${JSON.stringify(fresh ? '{}' : JSON.stringify({ fastrix_save: RET }))});
  function off() { var e = new Error('Data module disabled'); e.code = 'dataModuleDisabled'; throw e; }
  window.CrazyGames = { SDK: {
    environment: 'crazygames', init: function () { L('init'); return Promise.resolve(); },
    ad: { initInfo: { launchFlow: '${flow}' }, requestAd: function (t, cb) { L('requestAd ' + t);
      if ('${flow}' === 'basic') return setTimeout(function () { cb.adError({ code: 'adsDisabled', message: 'basic' }); }, 30);
      setTimeout(function () { L('adStarted ' + t); cb.adStarted && cb.adStarted();
        setTimeout(function () { L('adFinished ' + t); cb.adFinished && cb.adFinished(); }, 1500); }, 300); } },
    game: { settings: { muteAudio: false }, addSettingsChangeListener: function (f) { window.__cgMute = f; },
      loadingStart: function () { L('loadingStart'); }, loadingStop: function () { L('loadingStop'); },
      gameplayStart: function () { L('gameplayStart'); }, gameplayStop: function () { L('gameplayStop'); }, happytime: function () { L('happytime'); } },
    user: { systemInfo: { locale: 'de-DE', device: { type: 'mobile' } } },
    data: { getItem: function (k) { ${data ? '' : 'off();'} return Object.prototype.hasOwnProperty.call(D, k) ? D[k] : null; },
      setItem: function (k, v) { ${data ? '' : 'off();'} D[k] = String(v); sessionStorage.setItem('cgdata', JSON.stringify(D)); L('data.setItem ' + k); },
      removeItem: function (k) { delete D[k]; }, clear: function () { D = {}; } }
  } };
})();`;

let fails = 0;
const lastPlay = (log) => log.filter((x) => /^gameplay/.test(x)).pop();   // Data module saves can log in between
const check = (ok, what) => { console.log((ok ? 'PASS ' : 'FAIL ') + what); if (!ok) fails++; };

async function run(browser, mode) {
  console.log('\n== ' + mode);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, hasTouch: true });
  await ctx.route('**/sdk.crazygames.com/**', (r) => mode === 'blocked' ? r.abort()
    : r.fulfill({ contentType: 'text/javascript', body: fake(mode === 'basic' ? 'basic' : 'full', mode !== 'basic', mode === 'new') }));
  // a returning player's save in the browser too (Basic: Data module off; blocked: no SDK)
  if (mode !== 'new') await ctx.addInitScript((v) => { try { if (!localStorage.getItem('fastrix_save')) localStorage.setItem('fastrix_save', v); } catch (e) {} }, RET);
  // since v193 a returning player goes straight into a match on open (FX_AUTOFIGHT); mode 'auto' checks that, the others
  // look at the menu first, so they switch it off
  if (mode !== 'new' && mode !== 'auto') await ctx.addInitScript(() => { window.__fxNoAuto = 1; });
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.request().url().includes('sdk.crazygames.com') ? r.fallback() : r.abort());
  const p = await ctx.newPage(), errs = [], net = [], miss = [];
  p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
  p.on('response', (r) => { if (r.url().startsWith(URL) && r.status() >= 400) miss.push(r.status() + ' ' + r.url().slice(URL.length)); });
  p.on('requestfailed', (q) => { if (q.url().startsWith(URL)) miss.push('failed ' + q.url().slice(URL.length)); });
  p.on('request', (q) => { if (!q.url().startsWith(URL) && !(MPU && q.url().startsWith(MPU))) net.push(q.url()); });
  const cg = () => p.evaluate(() => (window.__cg || []).slice());
  const ev = (c) => p.evaluate((c) => window.__ev(c), c);
  const t0 = Date.now();
  await p.goto(URL);
  await p.waitForFunction(() => window.__fxReady && window.__ev, null, { timeout: 120000 });
  await p.waitForTimeout(1200);
  console.log('menu ready in', Date.now() - t0, 'ms');
  let log = await cg();
  if (mode === 'auto') {
    await p.waitForTimeout(8000);
    log = await cg();
    const st = await p.evaluate(() => ({ playing: document.body.classList.contains('playing'), auto: /FX_AUTOFIGHT|__fxNoAuto/.test(document.documentElement.innerHTML) }));
    if (!st.auto) console.log('(this arena has no auto start: menu on open)');
    else check(log.includes('gameplayStart') && st.playing, 'a returning player lands straight in a match: ' + JSON.stringify(st));
    check(log.indexOf('loadingStop') >= 0 && (log.indexOf('gameplayStart') < 0 || log.indexOf('loadingStop') < log.indexOf('gameplayStart')), 'loadingStop before gameplayStart');
    check(!log.some((x) => /^requestAd/.test(x)), 'no ad on the way in');
    check(errs.length === 0, 'no page errors: ' + JSON.stringify(errs.slice(0, 3)));
    check(miss.length === 0, 'every file of the build found: ' + JSON.stringify(miss.slice(0, 3)));
    await ctx.close(); return;
  }
  if (mode === 'new') {
    await p.waitForTimeout(6000);
    log = await cg();
    const st = await p.evaluate(() => ({ playing: document.body.classList.contains('playing'), tr: !!(window.__fxTr && window.__fxTr.on) }));
    check(log[0] === 'init' && log.includes('loadingStop'), 'init, loadingStart, loadingStop: ' + log.slice(0, 4).join(', '));
    check(log.includes('gameplayStart') && (st.playing || st.tr), 'a newcomer lands straight in play, no clicks: ' + JSON.stringify(st));
    check(!log.some((x) => /^requestAd/.test(x)), 'no ad for a newcomer on the way in');
    check(errs.length === 0, 'no page errors: ' + JSON.stringify(errs.slice(0, 3)));
    check(miss.length === 0, 'every file of the build found: ' + JSON.stringify(miss.slice(0, 3)));
    await ctx.close(); return;
  }
  if (mode !== 'blocked') {
    check(log[0] === 'init' && log.includes('loadingStart') && log.includes('loadingStop'), 'init, loadingStart, loadingStop: ' + log.slice(0, 4).join(', '));
    check(!log.includes('gameplayStart'), 'no gameplayStart in the menu');
  }
  check(await p.evaluate(() => typeof window.__fxRewarded === 'function') === (mode === 'full'), 'rewarded buttons ' + (mode === 'full' ? 'on (Full Launch)' : 'off'));
  check(await p.evaluate(() => window.__fxTouch === true) === (mode !== 'blocked'), 'touch controls from the SDK device type');
  check(await p.evaluate(() => !document.documentElement.requestFullscreen && !document.documentElement.webkitRequestFullscreen), 'no own full screen (the portal has its own)');
  const gore = await p.evaluate(() => { const h = document.documentElement.innerHTML;
    return { red: /blood\s*&\s*gore|Let's blood|arenaGore/i.test(h), mode: !!window.__gore, goo: !!(window.__gore && window.__gore.goo),
      col: window.__gore && window.__gore.col, row: /Slime splash/.test(h) }; });
  check(!gore.red && (!gore.mode || (gore.goo && gore.row)), 'no red blood, no 18+ mode (PEGI 12)' + (gore.mode ? ': slime, row «Slime splash»' : ': no splat mode in this arena') + ' ' + JSON.stringify(gore));
  check(!net.some((u) => !/sdk\.crazygames\.com/.test(u)), 'no network requests but the SDK: ' + JSON.stringify(net.filter((u) => !/sdk\.crazygames\.com/.test(u)).slice(0, 3)));

  // a match: start, play, end
  await ev('goPlay(true)');
  await p.waitForTimeout(4500);
  log = await cg();
  if (mode !== 'blocked') check(log.filter((x) => x === 'gameplayStart').length === 1, 'gameplayStart once the match is live');
  await ev("showStart('Paused')");   // the game's own pause menu
  await p.waitForTimeout(800);
  log = await cg();
  if (mode !== 'blocked') check(lastPlay(log) === 'gameplayStop', 'gameplayStop in the pause menu');
  await ev('resumeGame()');
  await p.waitForTimeout(4500);
  log = await cg();
  if (mode !== 'blocked') check(lastPlay(log) === 'gameplayStart', 'gameplayStart back in the match');
  await ev('endMatch()');
  await p.waitForTimeout(2500);
  log = await cg();
  if (mode !== 'blocked') check(log[log.length - 1] === 'gameplayStop' || log.lastIndexOf('gameplayStop') > log.lastIndexOf('gameplayStart'), 'gameplayStop at the match end');
  check(!log.some((x) => /^requestAd/.test(x)), 'no ad at the match end or over the results');
  // «Play again» → rewards → «Collect»: the midgame comes here, and the next match waits for it
  await ev("resPick('again')");
  await p.waitForTimeout(1500);
  for (let k = 0; k < 8 && await ev('rw.open && rw.stage') !== 1; k++) { await ev('rwTap()'); await p.waitForTimeout(700); }
  check(!(await cg()).some((x) => /^requestAd/.test(x)), 'still no ad on the rewards screen');
  await ev('rwCollect()');
  await p.waitForTimeout(800);
  const mid = await p.evaluate(() => ({ adOpen: !!window.__fxAdOpen, paused: !!window.__fxPaused, audio: window.__fxAudioOn, cd: !document.getElementById('cdown').hidden }));
  log = await cg();
  if (mode === 'full') {
    check(log.includes('requestAd midgame'), 'midgame requested after «Play again»');
    check(mid.adOpen && mid.paused && mid.audio === false, 'game held, paused and silent while the ad plays: ' + JSON.stringify(mid));
  } else check(log.includes('requestAd midgame') === false, 'no ad asked (Basic Launch or no SDK)');
  await p.waitForTimeout(6000);
  // since v18x the next match may open with the loadout picker: the player presses «Fight!» there
  const fight = await p.evaluate(() => { const b = [...document.querySelectorAll('button,[role=button],.btn,div,span')].reverse()
    .find((e) => /^\s*fight!?\s*$/i.test(e.textContent || '') && e.offsetParent !== null && e.getBoundingClientRect().width > 40);
    if (b) { b.click(); return true; } return false; });
  if (fight) await p.waitForTimeout(4500);
  log = await cg();
  const after = await p.evaluate(() => ({ adOpen: !!window.__fxAdOpen, paused: !!window.__fxPaused, playing: document.body.classList.contains('playing'), audio: window.__fxAudioOn, live: !!(window.__fx && window.__fx.live && window.__fx.live()) }));
  check(!after.adOpen && !after.paused && after.playing, 'next match runs after the ad: ' + JSON.stringify(after));
  if (mode === 'full') check(log.indexOf('adFinished midgame') < log.lastIndexOf('gameplayStart') && after.audio !== false, 'gameplayStart and sound only after adFinished');
  // rewarded (Full only): paid after adFinished
  if (mode === 'full') {
    await ev('endMatch()'); await p.waitForTimeout(1500);
    const got = await p.evaluate(() => new Promise((ok) => { const t0 = Date.now(); window.__fxRewarded((g) => ok([g, Date.now() - t0])); setTimeout(() => ok(['timeout']), 8000); }));
    log = await cg();
    check(got[0] === true && log.includes('adFinished rewarded'), 'rewarded pays after the ad: ' + JSON.stringify(got));
  }
  // the save: into the Data module (Full) or the browser (Basic: module off; blocked), kept over a reload
  const mark = 'cg' + Date.now();
  await p.evaluate((m) => { window.__fxStore.setItem('cgCheck', m); return window.__fxSaveNow(); }, mark);
  log = await cg();
  if (mode === 'full') check(log.includes('data.setItem fastrix_save'), 'save goes to the Data module');
  const size = await p.evaluate(() => JSON.stringify(window.__fxStore._d).length);
  check(size < 1e6, 'save size ' + size + ' B (Data module limit 1 MB)');
  await p.reload();
  await p.waitForFunction(() => window.__fxReady, null, { timeout: 120000 });
  check(await p.evaluate(() => window.__fxStore.getItem('cgCheck')) === mark, 'save kept over a reload');
  check(errs.length === 0, 'no page errors: ' + JSON.stringify(errs.slice(0, 3)));
  check(miss.length === 0, 'every file of the build found: ' + JSON.stringify(miss.slice(0, 3)));
  await ctx.close();
}

(async () => {
  const browser = await chromium.launch({ args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
  try { for (const m of (process.env.MODES || 'new,auto,full,basic,blocked').split(',')) await run(browser, m); }
  finally { await browser.close(); srv.close(); }
  console.log(fails ? '\nCG CHECK FAIL (' + fails + ')' : '\nCG CHECK PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
