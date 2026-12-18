#!/usr/bin/env node
// Poki build check (tools/build.py --poki) in headless Chromium against a stand-in Poki SDK v2.
// Usage: node tools/poki_check.js <arena.html> [workdir]
// Builds a copy with a test hook (window.__ev inside the game, like build_mp.py --test-hook), serves it and runs:
//   new        empty save: a newcomer lands straight in play (training, then the first fight); Poki counts play only
//              from the first input, so no gameplayStart before a key press
//   auto       a returning player is dropped straight into a fight on open: still no gameplayStart before the first input
//   full       ads play (commercialBreak / rewardedBreak call onStart, then resolve after 1.5 s)
//   noads      Poki skips every ad and a blocker stops rewarded videos (resolve at once, rewarded = false)
//   blocked    no SDK at all (an ad blocker): the game must still run and save
//   incognito  localStorage throws: the game must still load and play (Poki requirement)
// full / noads / blocked / incognito open with a returning player's save and the menu first (__fxNoAuto).
// Poki's rules checked (developers.poki.com/guide/requirements-quality): init first, gameLoadingFinished, gameplayStart
// only after an input and never twice in a row (nor gameplayStop), gameplayStop on pause / match end, no SDK call while
// an ad plays, commercialBreak only on the way from «Play again» into the next match (never at the match end or over the
// results), game held and silent with no keys during the ad, reward only when Poki says the video played, Esc pauses,
// space / arrows / wheel do not scroll the page around the game, no own full screen, touch controls on tablets, no
// blood or slime, no other host contacted, no other portal named, save kept over a reload. Exit 1 on any FAIL.
const { chromium } = require('playwright');
const cp = require('child_process'), fs = require('fs'), path = require('path'), http = require('http'), os = require('os');
const HERE = path.dirname(path.dirname(path.resolve(__filename)));
const src = process.argv[2];
if (!src) { console.error('usage: node tools/poki_check.js <arena.html> [workdir]'); process.exit(2); }
const work = process.argv[3] || fs.mkdtempSync(path.join(os.tmpdir(), 'pokicheck-'));
let html = fs.readFileSync(src, 'utf8');
const i = html.lastIndexOf('\nframe();');
if (i < 0) { console.error('no "frame();" call in the source'); process.exit(2); }
html = html.slice(0, i) + '\nwindow.__ev = (c) => eval(c);\n' + html.slice(i);
fs.mkdirSync(work, { recursive: true });
const hooked = path.join(work, path.basename(src));
fs.writeFileSync(hooked, html);
const out = path.join(work, 'poki');
const b = cp.spawnSync('python3', ['-I', path.join(HERE, 'tools', 'build.py'), '--poki', hooked, out], { encoding: 'utf8' });
process.stdout.write(b.stdout); process.stderr.write(b.stderr);
if (b.status !== 0) { console.error('build failed'); process.exit(1); }

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.webp': 'image/webp', '.png': 'image/png', '.mp3': 'audio/mpeg' };
const srv = http.createServer((q, r) => {
  const f = path.join(out, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!f.startsWith(out) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
}).listen(0);
const URL = 'http://127.0.0.1:' + srv.address().port + '/';
const SDK_HOST = 'game-cdn.poki.com';

// The stand-in SDK: the shape of Poki SDK v2 the layer uses (@poki/sdk typings). Calls go to window.__pk (sessionStorage
// keeps the log across a reload). 'ad' / 'noad' marks where an ad is on screen for the "no SDK call during an ad" check.
const RET = JSON.stringify({ arenaProg: JSON.stringify({ lvl: 12, xp: 100, coins: 7193, gems: 297, tut: 1, trn: 1,
  seenTips: ['move', 'look', 'fire', 'jump', 'slow', 'reload', 'wall'], wjN: 9, nb: { ch: 9, m: 9, seen: {} } }) });
const fake = (ads) => `
(function () {
  var log = window.__pk = JSON.parse(sessionStorage.getItem('pklog') || '[]');
  function L(m) { log.push(m); sessionStorage.setItem('pklog', JSON.stringify(log)); }
  var inAd = false;
  function ev(m) { return function () { L((inAd ? 'DURING-AD ' : '') + m); }; }
  function brk(kind, onStart, pay) {
    L(kind);
    if (inAd) L('DURING-AD ' + kind);
    return new Promise(function (ok) {
      if (!${ads}) return setTimeout(function () { L(kind + ' skipped'); ok(kind === 'rewardedBreak' ? false : undefined); }, 30);
      setTimeout(function () { inAd = true; L(kind + ' start'); try { onStart && onStart(); } catch (e) {}
        setTimeout(function () { inAd = false; L(kind + ' end'); ok(pay); }, 1500); }, 300);
    });
  }
  window.PokiSDK = {
    init: function () { L('init'); return Promise.resolve(); },
    gameLoadingFinished: ev('gameLoadingFinished'),
    gameplayStart: ev('gameplayStart'), gameplayStop: ev('gameplayStop'),
    commercialBreak: function (f) { return brk('commercialBreak', f, undefined); },
    rewardedBreak: function (o) { var f = typeof o === 'function' ? o : o && o.onStart; return brk('rewardedBreak', f, true); },
    getDeviceInfo: function () { return { category: 'tablet' }; },
    getLanguage: function () { return 'de'; },
    captureError: function (m) { L('captureError ' + String(m).slice(0, 80)); },
    getURLParam: function () { return ''; }, shareableURL: function () { return Promise.resolve(''); },
    setDebug: function () {}, measure: function () {}, movePill: function () {}
  };
})();`;

let fails = 0;
const plays = (log) => log.filter((x) => /^gameplay/.test(x));
const lastPlay = (log) => plays(log).pop();
const check = (ok, what) => { console.log((ok ? 'PASS ' : 'FAIL ') + what); if (!ok) fails++; };
// never gameplayStart after gameplayStart (or Stop after Stop), and nothing from the game while an ad is on screen
const clean = (log) => { const p = plays(log); for (let k = 1; k < p.length; k++) if (p[k] === p[k - 1]) return 'twice: ' + p[k] + ' at #' + k; const d = log.find((x) => /^DURING-AD/.test(x)); return d ? d : ''; };

async function run(browser, mode) {
  console.log('\n== ' + mode);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, hasTouch: false });
  await ctx.route('**/' + SDK_HOST + '/**', (r) => mode === 'blocked' ? r.abort()
    : r.fulfill({ contentType: 'text/javascript', body: fake(mode !== 'noads') }));
  if (mode === 'incognito') await ctx.addInitScript(() => { Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } }); });
  else if (mode !== 'new') await ctx.addInitScript((v) => { try { if (!localStorage.getItem('fastrix_save')) localStorage.setItem('fastrix_save', v); } catch (e) {} }, RET);
  if (mode !== 'new' && mode !== 'auto') await ctx.addInitScript(() => { window.__fxNoAuto = 1; });
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.request().url().includes(SDK_HOST) ? r.fallback() : r.abort());
  const p = await ctx.newPage(), errs = [], net = [], miss = [];
  p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
  p.on('response', (r) => { if (r.url().startsWith(URL) && r.status() >= 400) miss.push(r.status() + ' ' + r.url().slice(URL.length)); });
  p.on('requestfailed', (q) => { if (q.url().startsWith(URL)) miss.push('failed ' + q.url().slice(URL.length)); });
  p.on('request', (q) => { if (!q.url().startsWith(URL) && !q.url().startsWith('data:') && !q.url().startsWith('blob:')) net.push(q.url()); });
  const pk = () => p.evaluate(() => (window.__pk || []).slice());
  const ev = (c) => p.evaluate((c) => window.__ev(c), c);
  const t0 = Date.now();
  await p.goto(URL);
  await p.waitForFunction(() => window.__fxReady && window.__ev, null, { timeout: 120000 });
  await p.waitForTimeout(1200);
  console.log('ready in', Date.now() - t0, 'ms');
  let log = await pk();
  const sdkOn = mode !== 'blocked';
  if (sdkOn) check(log[0] === 'init' && log.includes('gameLoadingFinished') && log.indexOf('init') < log.indexOf('gameLoadingFinished'), 'init, then gameLoadingFinished: ' + log.slice(0, 3).join(', '));

  if (mode === 'new' || mode === 'auto') {
    await p.waitForTimeout(mode === 'new' ? 6000 : 8000);
    log = await pk();
    const st = await p.evaluate(() => ({ playing: document.body.classList.contains('playing'), tr: !!(window.__fxTr && window.__fxTr.on), live: !!(window.__fx && window.__fx.live && window.__fx.live()) }));
    check(st.playing || st.tr, (mode === 'new' ? 'a newcomer lands straight in play (training or fight)' : 'a returning player lands straight in a fight') + ', no clicks: ' + JSON.stringify(st));
    check(!log.includes('gameplayStart'), 'no gameplayStart before the first input (Poki: not on load)');
    await p.keyboard.down('KeyW'); await p.waitForTimeout(400); await p.keyboard.up('KeyW');
    await p.waitForTimeout(1200);
    log = await pk();
    const live = await p.evaluate(() => !!(window.__fx && window.__fx.live && window.__fx.live()));
    if (live) check(lastPlay(log) === 'gameplayStart', 'gameplayStart on the first key press');
    else console.log('(not live after the press: ' + JSON.stringify(plays(log)) + ')');
    check(!log.some((x) => /^(commercial|rewarded)Break/.test(x)), 'no ad on the way in');
    check(!clean(log), 'SDK events clean: ' + (clean(log) || 'ok'));
    check(errs.length === 0, 'no page errors: ' + JSON.stringify(errs.slice(0, 3)));
    check(miss.length === 0, 'every file of the build found: ' + JSON.stringify(miss.slice(0, 3)));
    await ctx.close(); return;
  }

  if (sdkOn) check(!log.includes('gameplayStart'), 'no gameplayStart in the menu');
  check(await p.evaluate(() => typeof window.__fxRewarded === 'function') === sdkOn, 'rewarded buttons ' + (sdkOn ? 'on' : 'off (no SDK)'));
  if (sdkOn) check(await p.evaluate(() => window.__fxTouch === true), 'touch controls on a tablet (getDeviceInfo)');
  check(await p.evaluate(() => !document.documentElement.requestFullscreen && !document.documentElement.webkitRequestFullscreen), 'no own full screen (Poki has its own)');
  const page = await p.evaluate(() => { const h = document.documentElement.innerHTML;
    return { red: /blood\s*&\s*gore|Let's blood|arenaGore/i.test(h), slime: /Slime splash|Let's slime|arenaGoo/i.test(h), gore: !!window.__gore,
      other: (h.match(/playgama|crazy\s*games/ig) || []).slice(0, 3) }; });
  check(!page.red && !page.slime && !page.gore, 'no blood, no slime (Poki: all ages): ' + JSON.stringify(page));
  check(!page.other.length, 'no other portal named in the page: ' + JSON.stringify(page.other));
  // reward buttons: a video icon on each, none green (the results card's «×2» and every .pb.ad button)
  const rb = await p.evaluate(() => { const box = document.createElement('div'); box.innerHTML = '<div id="rwd"><button class="x2"></button></div><div class="mpop"><button class="pb ad">x</button></div>';
    document.body.appendChild(box); const x2 = getComputedStyle(box.querySelector('.x2')).backgroundColor, ad = box.querySelector('.pb.ad');
    const r = { x2, ad: getComputedStyle(ad).backgroundColor, icon: getComputedStyle(ad, '::before').backgroundImage.slice(0, 30) }; box.remove(); return r; });
  const green = (c) => { const m = /rgba?\((\d+), (\d+), (\d+)/.exec(c); return !!m && +m[2] > +m[1] + 40 && +m[2] > +m[3] + 20; };
  check(!green(rb.x2) && !green(rb.ad) && /svg/.test(rb.icon), 'reward buttons: video icon, not green: ' + JSON.stringify(rb));
  check(!net.some((u) => !u.includes(SDK_HOST)), 'no network requests but the SDK: ' + JSON.stringify(net.filter((u) => !u.includes(SDK_HOST)).slice(0, 3)));
  // the page around the game must not scroll: space / arrows / wheel are taken by the game
  const scroll = await p.evaluate(() => { const r = {};
    for (const k of [' ', 'ArrowDown', 'PageDown']) { const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); document.body.dispatchEvent(e); r[k === ' ' ? 'space' : k] = e.defaultPrevented; }
    const w = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }); document.body.dispatchEvent(w); r.wheel = w.defaultPrevented; return r; });
  check(Object.values(scroll).every(Boolean), 'space, arrows, page keys and wheel do not scroll the page: ' + JSON.stringify(scroll));

  // a match: start, first input, pause (P and Esc), resume, end
  await ev('goPlay(true)');
  await p.waitForTimeout(3500);
  log = await pk();
  if (sdkOn) check(!log.includes('gameplayStart'), 'match on screen but no input yet: no gameplayStart');
  await p.keyboard.down('KeyW'); await p.waitForTimeout(300); await p.keyboard.up('KeyW');
  await p.waitForTimeout(1200);
  log = await pk();
  if (sdkOn) check(log.filter((x) => x === 'gameplayStart').length === 1, 'gameplayStart once on the first input');
  await p.keyboard.press('Escape');   // Poki: Esc pauses
  await p.waitForTimeout(900);
  const escP = await p.evaluate(() => !!window.__ev('pauseOpen'));
  log = await pk();
  check(escP, 'Esc opens the pause menu');
  if (sdkOn) check(lastPlay(log) === 'gameplayStop', 'gameplayStop in the pause menu');
  await p.keyboard.press('Escape');   // and Esc resumes
  await p.waitForTimeout(900);
  const escR = await p.evaluate(() => !window.__ev('pauseOpen'));
  if (!escR) await ev('resumeGame()');
  check(escR, 'Esc closes the pause menu again');
  await p.waitForTimeout(3500);
  log = await pk();
  if (sdkOn) check(lastPlay(log) === 'gameplayStart', 'gameplayStart back in the match');
  await ev('endMatch()');
  await p.waitForTimeout(2500);
  log = await pk();
  if (sdkOn) check(lastPlay(log) === 'gameplayStop', 'gameplayStop at the match end');
  check(!log.some((x) => /^(commercial|rewarded)Break/.test(x)), 'no ad at the match end or over the results');
  // «Play again» → rewards → «Collect»: the commercial break comes here, and the next match waits for it
  await ev("resPick('again')");
  await p.waitForTimeout(1500);
  for (let k = 0; k < 8 && await ev('rw.open && rw.stage') !== 1; k++) { await ev('rwTap()'); await p.waitForTimeout(700); }
  check(!(await pk()).some((x) => /^(commercial|rewarded)Break/.test(x)), 'still no ad on the rewards screen');
  await ev('rwCollect()');
  await p.waitForTimeout(800);
  const mid = await p.evaluate(() => ({ adOpen: !!window.__fxAdOpen, paused: !!window.__fxPaused, audio: window.__fxAudioOn, playing: document.body.classList.contains('playing') }));
  log = await pk();
  // incognito keeps no save: that player is a newcomer, and a newcomer's first match ends with no ad (Ivan 6.12)
  if (mode === 'incognito') check(!log.includes('commercialBreak'), 'no commercialBreak after a newcomer\'s first match');
  else if (sdkOn) check(log.includes('commercialBreak'), 'commercialBreak asked after «Play again»');
  else check(!log.length, 'no SDK, no ad asked');
  if (mode === 'full') {
    check(mid.adOpen && mid.paused && mid.audio === false, 'game held, paused and silent while the ad plays: ' + JSON.stringify(mid));
    const keyed = await p.evaluate(() => { const e = new KeyboardEvent('keydown', { code: 'KeyW', key: 'w', bubbles: true, cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
    check(keyed, 'keys go nowhere during the ad');
  }
  await p.waitForTimeout(mode === 'full' ? 6000 : 4500);
  // the next match may open with the loadout picker: the player presses «Fight!» there
  const fight = await p.evaluate(() => { const b = [...document.querySelectorAll('button,[role=button],.btn,div,span')].reverse()
    .find((e) => /^\s*fight!?\s*$/i.test(e.textContent || '') && e.offsetParent !== null && e.getBoundingClientRect().width > 40);
    if (b) { b.click(); return true; } return false; });
  if (fight) await p.waitForTimeout(4500);
  log = await pk();
  const after = await p.evaluate(() => ({ adOpen: !!window.__fxAdOpen, paused: !!window.__fxPaused, playing: document.body.classList.contains('playing'), audio: window.__fxAudioOn, live: !!(window.__fx && window.__fx.live && window.__fx.live()) }));
  check(!after.adOpen && !after.paused && after.playing, 'next match runs after the break: ' + JSON.stringify(after));
  if (mode === 'full') check(log.indexOf('commercialBreak end') >= 0 && log.indexOf('commercialBreak end') < log.lastIndexOf('gameplayStart') && after.audio !== false, 'gameplayStart and sound only after the ad');
  // rewarded: paid only when Poki says the video played
  if (sdkOn) {
    await ev('endMatch()'); await p.waitForTimeout(1500);
    const got = await p.evaluate(() => new Promise((ok) => { const t0 = Date.now(); window.__fxRewarded((g) => ok([g, Date.now() - t0])); setTimeout(() => ok(['timeout']), 8000); }));
    log = await pk();
    if (mode !== 'noads') check(got[0] === true && log.includes('rewardedBreak end'), 'reward after the video: ' + JSON.stringify(got));
    else check(got[0] === false, 'no reward when no video played (Poki skipped it or a blocker stopped it): ' + JSON.stringify(got));
  }
  if (sdkOn) check(!clean(log), 'SDK events clean (never twice in a row, nothing during an ad): ' + (clean(log) || 'ok'));
  // the save: in the browser, kept over a reload (incognito: kept for the session only, the game still plays)
  const mark = 'pk' + Date.now();
  await p.evaluate((m) => { window.__fxStore.setItem('pokiCheck', m); return window.__fxSaveNow(); }, mark);
  if (mode !== 'incognito') {
    await p.reload();
    await p.waitForFunction(() => window.__fxReady, null, { timeout: 120000 });
    check(await p.evaluate(() => window.__fxStore.getItem('pokiCheck')) === mark, 'save kept over a reload');
  } else check(await p.evaluate(() => window.__fxStore.getItem('pokiCheck')) === mark, 'save kept in memory without localStorage');
  check(errs.length === 0, 'no page errors: ' + JSON.stringify(errs.slice(0, 3)));
  check(miss.length === 0, 'every file of the build found: ' + JSON.stringify(miss.slice(0, 3)));
  await ctx.close();
}

(async () => {
  const browser = await chromium.launch({ args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
  try { for (const m of (process.env.MODES || 'new,auto,full,noads,blocked,incognito').split(',')) await run(browser, m); }
  finally { await browser.close(); srv.close(); }
  console.log(fails ? '\nPOKI CHECK FAIL (' + fails + ')' : '\nPOKI CHECK PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
