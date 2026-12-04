// node stage.js <scenes.json> [only-name]  -> mapart/out/<name>.png ; scenes: [{ name, map, q, cam, who, fov, train }]
const { chromium } = require('playwright'); const fs = require('fs'); const SP = __dirname + '/..';
const scenes = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).filter(s => !process.argv[3] || process.argv[3].split(',').includes(s.name));
const OUT = __dirname + '/out'; fs.mkdirSync(OUT, { recursive: true });
const src = fs.readFileSync(SP + '/srv/v90.html', 'utf8'); if (!fs.existsSync(SP + '/srv/s90.html') || fs.statSync(__dirname + '/stage_hook.js').mtimeMs > fs.statSync(SP + '/srv/s90.html').mtimeMs)
  fs.writeFileSync(SP + '/srv/s90.html', src.replace('\nframe();', '\n' + fs.readFileSync(__dirname + '/stage_hook.js', 'utf8') + '\nframe();'));
(async () => { const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const groups = {}; for (const s of scenes) (groups[(s.q || '') + '#' + s.map + (s.train ? 'T' : '')] = groups[(s.q || '') + '#' + s.map + (s.train ? 'T' : '')] || []).push(s);
  for (const key in groups) { const L = groups[key], s0 = L[0];
    const p = await (await b.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
    await p.route('**/three.min.js', r => r.fulfill({ path: SP + '/srv/three.min.js', contentType: 'application/javascript' }));
    await p.route('**/fonts.googleapis.com/**', r => r.abort()); await p.route('**/fonts.gstatic.com/**', r => r.abort());
    await p.addInitScript(() => { try { localStorage.setItem('arenaTouch', JSON.stringify({ q: 'high' })); const o = { lvl: 12, tut: 1, matches: 30 }; localStorage.setItem('arenaProg', JSON.stringify(o)); } catch (e) {} });
    const errs = []; p.on('pageerror', e => errs.push(e.message));
    await p.goto('http://127.0.0.1:8791/s90.html' + (s0.q || '') + '#' + s0.map); await p.waitForFunction(() => window.__st && window.__arena && window.__fxL && !window.__fxL.on, null, { timeout: 120000 }); await p.waitForTimeout(3000);
    { const k = s0.map; await p.evaluate(() => { const g = document.querySelector('#lgPop [data-a="close"]'); if (g) g.click(); }); await p.waitForTimeout(300);
      await p.evaluate(k => document.querySelector(`#mapBtns .map[data-m="${k}"]`).scrollIntoView(), k); await p.waitForTimeout(300);
      await p.click(`#mapBtns .map[data-m="${k}"]`, { force: true });
      const t0 = Date.now(); while (Date.now() - t0 < 90000) { const st = await p.evaluate(() => ({ pl: window.__st.playing, cd: window.__st.cd })).catch(() => null);
        if (st && st.pl && st.cd[0] <= 0) break; if (st && st.cd[1]) await p.mouse.click(640, 360); await p.waitForTimeout(250); }
      await p.evaluate(() => window.__st.god()); await p.waitForTimeout(9000); }
    if (s0.train) await p.evaluate(tt => { const HC = 5 + 3 + 161.8 / 15, k0 = Math.floor(Date.now() / 1000 / HC), tgt = (2 * Math.floor(k0 / 2)) * HC + tt, off = tgt * 1000 - Date.now(), dn = Date.now.bind(Date); Date.now = () => dn() + off; }, s0.train);
    if (s0.train) await p.waitForTimeout(400);
    console.log(key, 'map', await p.evaluate(() => window.__st.map), 'S', await p.evaluate(() => window.__st.S));
    if (process.env.NOANIM) await p.evaluate(() => { window.NOANIM = 1; });
    for (const s of L) { const url = await p.evaluate(s => window.__st.stage(s.cam, s.who || [], { fov: s.fov, noSprites: true, w: s.w, h: s.h, upd: !!s.train, flat: s.flat }), s);
      fs.writeFileSync(`${OUT}/${s.name}.png`, Buffer.from(url.split(',')[1], 'base64')); fs.writeFileSync(`${OUT}/${s.name}.muz.json`, JSON.stringify(await p.evaluate(() => window.__muzS))); console.log(' ', s.name, 0 && await p.evaluate(() => { const b = window.__pool[0], r = []; b.g.traverse(o => { if (o.isMesh) { const v = new window.__arena.THREE.Vector3(); o.getWorldPosition(v); r.push([o.type, o.name, o.visible, o.layers.mask, o.material && o.material.visible, o.material && +(o.material.opacity||0).toFixed(2), [v.x, v.y, v.z].map(q => +q.toFixed(1)).join(',')].join(' ')); } }); return r.join('\n'); })); }
    if (errs.length) console.log('errs', errs.slice(0, 3)); await p.close(); }
  await b.close(); })();
