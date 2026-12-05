/* Fastrix: live updates of the game files in the Android app (tools/build_android.py puts this after android_bridge.js).
 *
 * The app carries a full copy of the game, so it starts offline and fast. New game versions reach players without
 * a Google Play review: the game is JavaScript running in the WebView, which Google Play's Device and Network Abuse
 * policy allows to be updated from our server; anything native (plugins, permissions, SDKs) still ships as a store
 * update, and a bundle names the lowest native build it needs (min_native).
 *
 * Flow (Capgo capacitor-updater in manual mode, no Capgo servers, stats off):
 *  1. at start: tell the native side the bundle runs (notifyAppReady), or it rolls back to the last good one;
 *  2. our own guard on top: a downloaded bundle that twice fails to reach the menu (game_ready) is dropped and the
 *     copy inside the app comes back; that version is never taken again;
 *  3. some seconds after the menu is up: read the channel (stable.json), and when it names another version that
 *     this shell can run, download the zip in the background (sha256 checked) and keep it for the next cold start.
 *     A running match is never interrupted: the new version starts only after the app is closed and opened again.
 */
(function () {
  'use strict';
  var CFG = window.__fxAndroid || {};
  var Cap = window.Capacitor || null;
  var U = null, Prefs = null, AppP = null;
  try { if (Cap && Cap.isNativePlatform && Cap.isNativePlatform() && Cap.Plugins) { U = Cap.Plugins.CapacitorUpdater || null; Prefs = Cap.Plugins.Preferences || null; AppP = Cap.Plugins.App || null; } } catch (e) {}
  var KEY = 'fx_update_state';
  function log() { try { var s = '[fastrix-update] ' + [].slice.call(arguments).join(' '); console.log(s); (window.__fxAndLog = window.__fxAndLog || []).push(s); } catch (e) {} }
  function load() { if (!Prefs) return Promise.resolve({}); return Prefs.get({ key: KEY }).then(function (r) { try { return JSON.parse((r && r.value) || '{}') || {}; } catch (e) { return {}; } }, function () { return {}; }); }
  function save(st) { if (!Prefs) return Promise.resolve(); return Prefs.set({ key: KEY, value: JSON.stringify(st) }).catch(function () {}); }
  function cmp(a, b) {   // game versions look like v137, v137b, v137+abc1234: compare the number, then the letter
    var pa = /^v(\d+)([a-z]?)/.exec(a || '') || [0, 0, ''], pb = /^v(\d+)([a-z]?)/.exec(b || '') || [0, 0, ''];
    return (+pa[1] - +pb[1]) || (pa[2] < pb[2] ? -1 : pa[2] > pb[2] ? 1 : 0);
  }

  var api = window.__fxUpd = { state: null, current: null, native: 0, ready: function () {}, check: function () { return Promise.resolve('off'); } };
  if (!U) { log('off (not in the app)'); return; }

  // 1. the bundle's JavaScript runs: say so at once, before anything slow (Capgo rolls back otherwise)
  try { U.notifyAppReady(); } catch (e) {}

  var started = Promise.all([load(), U.current().catch(function () { return null; }),
    AppP ? AppP.getInfo().catch(function () { return null; }) : Promise.resolve(null)]).then(function (r) {
    var st = r[0] || {}, cur = r[1], info = r[2];
    api.state = st; api.current = cur && cur.bundle ? cur.bundle : null;
    api.native = info ? parseInt(info.build, 10) || 0 : 0;
    var id = api.current ? api.current.id : 'builtin';
    log('running', CFG.ver, 'bundle', id, 'native', api.native);
    // the app copy runs: nothing queued from an earlier session applies any more (also after a backup restore on a new phone)
    if (id === 'builtin' && st.next) { st.next = null; save(st); }
    // 2. our guard: a downloaded bundle gets two starts to reach the menu
    if (id !== 'builtin' && st.pending === id) {
      st.tries = (st.tries | 0) + 1;
      if (st.tries > 2) {
        log('bundle', id, 'never reached the menu: back to the app copy');
        st.bad = (st.bad || []).concat([st.pendingVer]).slice(-20); st.pending = null; st.tries = 0;
        return save(st).then(function () { return U.reset({ toLastSuccessful: false }); });
      }
      return save(st);
    }
  });

  api.ready = function () {
    started.then(function () {
      var st = api.state || {}, id = api.current ? api.current.id : 'builtin';
      if (st.pending === id && id !== 'builtin') { log('bundle', id, 'is good'); st.pending = null; st.tries = 0; st.good = st.pendingVer; save(st); }
      setTimeout(function () { api.check().then(function (r) { log('check:', r); }); }, 15000);
    });
  };

  var checking = false;
  api.check = function () {
    if (checking) return Promise.resolve('busy');
    if (!CFG.updateUrl) return Promise.resolve('no channel');
    checking = true;
    var st = api.state || {};
    return fetch(CFG.updateUrl + (CFG.updateUrl.indexOf('?') < 0 ? '?' : '&') + 't=' + Math.floor(Date.now() / 60000), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (m) {
        if (!m || !m.version || !m.url || !m.sha256) return 'no release';
        if (m.version === CFG.ver) return 'up to date (' + CFG.ver + ')';
        if (!m.rollback && cmp(m.version, CFG.ver) <= 0) return 'channel is older (' + m.version + ')';
        if ((st.bad || []).indexOf(m.version) >= 0) return 'skipped bad ' + m.version;
        if ((m.min_native | 0) > api.native) return 'needs a store update (native ' + m.min_native + ')';
        if (st.next === m.version) return 'already waiting: ' + m.version;
        log('downloading', m.version);
        return U.download({ url: m.url, version: m.version, checksum: String(m.sha256).toLowerCase() }).then(function (b) {
          return U.setMultiDelay({ delayConditions: [{ kind: 'kill' }] }).catch(function () {}).then(function () { return U.next({ id: b.id }); }).then(function () {
            st.pending = b.id; st.pendingVer = m.version; st.tries = 0; st.next = m.version; api.state = st;
            return save(st).then(function () { return 'next start runs ' + m.version; });
          });
        });
      })
      .catch(function (e) { return 'failed: ' + (e && (e.message || e.code) || e); })
      .then(function (r) { checking = false; return r; });
  };
})();
