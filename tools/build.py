#!/usr/bin/env python3
"""Build a Playgama-ready archive from any single-file version of the arena.

Usage:  python3 -I tools/build.py [--no-bridge | --crazygames [--goo=purple] | --poki] <arena.html> [out_dir]
        (run from /mnt/project-files/shooter_game)

--crazygames builds the CrazyGames archive instead: the CrazyGames HTML5 SDK v3
plus tools/cg_bridge.js (the same window.bridge surface over that SDK) in place
of Playgama Bridge, the same boot layer and hooks, no Playgama file, word or
config in the output (the build stops otherwise), offline play only.

--poki builds the Poki archive: the Poki SDK v2 plus tools/poki_bridge.js (the same
window.bridge surface over PokiSDK), no other portal's file, word or config, no
blood or slime (Poki is for all ages: no visible body fluids), pictures and sounds as
files, offline play (an online server needs Poki's approval first: no --mp-url yet).

The single-file HTML stays the source of truth while the main arena thread
keeps editing it. This step only rewires what Playgama forbids (rule 1.2.5:
no external resources) and checks the result; it never edits game code.

  - three.js r128 from cdnjs  -> vendor/three.min.js (same version, local)
  - Google Fonts (Bangers, Nunito, Fira Sans Extra Condensed) -> vendor/fonts.css + woff2 files
  - Playgama Bridge (stage 1): SDK first in <head>, game scripts start only
    after bridge.initialize() and the save load, localStorage -> Bridge
    storage, pause/audio events, game_ready, interstitial after each match
    (tools/bridge_boot.js + hooks below). --no-bridge skips this.
  - reports anything still loaded from the network and other known blockers
  - writes out_dir/ and out_dir.zip (index.html at the archive root)
"""
import json, subprocess, os, re, shutil, sys, zipfile

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VENDOR = os.path.join(HERE, 'vendor')

THREE_RE = re.compile(r'<script\s+src="https://cdnjs\.cloudflare\.com/ajax/libs/three\.js/r128/three\.min\.js"\s*>\s*</script>')
FONTS_RE = re.compile(r'<link[^>]+href="https://fonts\.googleapis\.com/[^"]*"[^>]*>')
PRECONNECT_RE = re.compile(r'<link[^>]+rel="preconnect"[^>]*>')
EXTERNAL_RE = re.compile(r'''(?:src|href)\s*=\s*["'](https?:)?//''', re.I)
CSS_URL_RE = re.compile(r'''url\(\s*["']?https?://''', re.I)
BRIDGE_CDN = 'https://bridge.playgama.com/v2/stable/playgama-bridge.js'
CG_SDK = 'https://sdk.crazygames.com/crazygames-sdk-v3.js'
CG_JS = os.path.join(HERE, 'tools', 'cg_bridge.js')
CG_TITLE = 'Fastrix: FPS Arena Shooter'   # no "Online": the CrazyGames build plays offline (tools/cg_bridge.js)
POKI_SDK = 'https://game-cdn.poki.com/scripts/v2/poki-sdk.js'
POKI_JS = os.path.join(HERE, 'tools', 'poki_bridge.js')
POKI_TITLE = 'Fastrix'   # Poki shows its own page title; the page keeps the game's name only
TARGET = 'playgama'   # or 'crazygames' (--crazygames), 'poki' (--poki)
MP_URL = ''           # --mp-url=https://... : the CrazyGames build's room relay (tools/cg_mp); empty = offline
BOOT_JS = os.path.join(HERE, 'tools', 'bridge_boot.js')
GAME_VER = 'dev'
# Names the hooks rely on in the main game script; the build stops if one is gone.
HOOK_NAMES = ('function endMatch', 'function frame', 'function initAudio', 'function showStart',
              'function rwCollect', 'rwState', 'rw', 'playing', 'matchOver', 'actx',
              'function resumeGame', 'pauseOpen', 'pmMode', 'pvCur', 'function startCd', 'function newMatch',
              'matchT', 'MATCH_TIME')
HOOKS_JS = r'''
;/* fastrix bridge hooks (tools/build.py) */
window.__fx = {
  pause: function (src) { if (window.__fxAdOpen) return; if (playing && matchOver <= 0) { window.__fxPauseBy = 'host'; showStart(window.__fxLang && window.__fxLang.indexOf('ru') !== 0 ? 'Paused' : '\u041f\u0430\u0443\u0437\u0430'); window.__fxPauseBy = ''; window.__fxHostMenu = pauseOpen; } },
  // Esc pauses a running match (Poki asks for it; the game's own Esc only closes the menu, and opens it through the
  // pointer-lock exit, which a touch or unlocked mouse never has). Same menu as the P key.
  escPause: function () { try { if (playing && matchOver <= 0 && !pauseOpen) { showStart(window.__fxLang && window.__fxLang.indexOf('ru') !== 0 ? 'Paused' : '\u041f\u0430\u0443\u0437\u0430'); return true; } } catch (e) {} return false; },
  // the host's pause is over: close the pause menu it opened, unless the player has moved on inside it
  unpause: function () { var m = window.__fxHostMenu; window.__fxHostMenu = false; try { if (m && pauseOpen && pmMode === 'pause' && pvCur === 'main' && matchOver <= 0) resumeGame(); } catch (e) {} },
  audio: function (on) { window.__fxAudioOn = on; try { if (actx) { if (on) actx.resume(); else actx.suspend(); } } catch (e) {} },
  // a match is on screen and running: not over (results, rewards), no pause menu (CrazyGames gameplayStart/Stop)
  live: function () { try { return !!playing && matchOver <= 0 && !pauseOpen; } catch (e) { return false; } },
  // straight back to the menu, the way the pause menu's «Leave» does it (CrazyGames: a friend's invite taken mid-match)
  toMenu: function () { try { if (typeof dthQuit === 'function') dthQuit(); } catch (e) {} try { newMatch(); enterStartMode(); return true; } catch (e) { return false; } }
};
(function () {
  // Interstitial (Ivan 28.11 14:16, 14:23): never during a match and never over the results. Only when
  // the player has picked «Play again» and taken the rewards, right before the next match is set up,
  // and the next match waits until the ad is closed (or did not come), so a slow ad can never open mid-match.
  // Ivan 6.12 16:51 «Да, со 2-го матча»: no interstitial after a newcomer's first match. __nb.first() (economy
  // patch_onboard) is true while the ending match is the first one; it saves NB.m inside endMatch, so read it before.
  var em = endMatch; endMatch = function () { var first = false; try { first = !!(window.__nb && window.__nb.first()); } catch (e) {}
    window.__fxAdOwed = !first; return em.apply(this, arguments); };
  var rc = rwCollect, gating = false;
  rwCollect = function () {
    var self = this, args = arguments;
    if (window.__fxAdOwed && window.__fxAdGate && rw.open && rw.stage === 1 && rwState && rwState.after !== 'menu') {
      if (gating) return; gating = true; window.__fxAdOwed = false;
      window.__fxAdGate(function () { gating = false; rc.apply(self, args); });
      return;
    }
    if (rwState && rwState.after === 'menu') window.__fxAdOwed = false;
    return rc.apply(this, arguments);
  };
  // Own analytics events (review of v75, item 6): where new players drop off. Bridge records game_ready, ads and
  // sessions by itself; these are only what the game knows. Names stay fixed, values go into the data.
  var T = window.__fxT || null;
  var A = function (name, data) { try { if (T) return T.send(name, data); var B = window.bridge; if (B && B.analytics && B.analytics.send) B.analytics.send(name, data || {}); } catch (e) {} };
  var aMap = function () { try { return String(MAP) + (window.__fxDocks && MAP === 'arena' ? '_docks' : ''); } catch (e) { return ''; } };
  var aMode = function () { try { return String(MD.mode || 'dm'); } catch (e) { return ''; } };
  var aLvl = function () { try { return prog.lvl | 0; } catch (e) { return 0; } };
  var aOn = function () { return !!(window.__net && window.__net.on); };
  if (T) T.ctx = function () { var o = { map: aMap(), online: aOn(), level: aLvl() }; try { o.quality = String(TQ.tier || ''); } catch (e) {} return o; };
  // why a match stops for the pause menu (review 1.12): the host's pause is reported by bridge_boot, the rest here
  var ss0 = showStart; showStart = function () {
    var was = pauseOpen, r = ss0.apply(this, arguments);
    if (!was && pauseOpen && window.__fxPauseBy !== 'host') try {
      var ty = String((window.event && window.event.type) || ''), why = ty === 'visibilitychange' ? 'hidden' : ty === 'pointerlockchange' ? 'lock'
        : ty === 'keydown' ? 'key' : /^(click|pointer|touch|mouse)/.test(ty) ? 'button' : ty ? 'other' : 'deferred';
      A('game_paused', { source: why });
    } catch (e) {}
    return r;
  };
  var aN = 0, aT0 = 0, aFirstKill = false, aTut = null, aIn = false, aLen = 0;
  // A match starts at the countdown of a fresh clock. «Play again» runs newMatch() + startCd() and never goPlay,
  // so hooking goPlay (until 6.12) lost every match after the first one in a row. aIn stops a resume during the
  // countdown from counting twice; aLen is the clock the match really got (the first match is 3 min, not 8).
  var sc = startCd; startCd = function () {
    var fresh = !aIn && matchOver <= 0 && matchT >= MATCH_TIME - 0.001, r = sc.apply(this, arguments);
    if (fresh && !(window.__fxTr && window.__fxTr.on)) try { aIn = true; aLen = Math.max(0, +matchT || 0);   /* the controls training (patch_training) is not a match */
      aN = T ? T.matchStart() : aN + 1; if (!aT0) aT0 = Date.now(); A('match_started', { mode: aMode(), match_n: aN, length_sec: Math.round(aLen) }); } catch (e) {}
    return r;
  };
  var nm = newMatch; newMatch = function () { aIn = false; return nm.apply(this, arguments); };
  var em2 = endMatch; endMatch = function () {
    var was = matchOver > 0, r = em2.apply(this, arguments);
    if (!was && matchOver > 0) try {
      var place = typeof boardOrder === 'function' && meF ? boardOrder().indexOf(meF) + 1 : 0;
      A('match_ended', { mode: aMode(), kills: meF ? meF.sk | 0 : 0, deaths: meF ? meF.sd | 0 : 0, place: place,
        duration_sec: Math.round(Math.max(0, (aIn ? aLen : MATCH_TIME) - Math.max(0, +matchT || 0))), length_sec: Math.round(aIn ? aLen : MATCH_TIME), match_n: aN });
      aIn = false; if (T) T.matchEnd();
      if (place === 1 && window.bridge && typeof window.bridge.happytime === 'function') window.bridge.happytime();
    } catch (e) {}
    return r;
  };
  if (typeof addXp === 'function') { var ax = addXp; addXp = function () { var l0 = aLvl(), r = ax.apply(this, arguments), l1 = aLvl(); if (l1 > l0) A('level_up', { level: l1 }); return r; }; }
  if (typeof chOpenStart === 'function') { var co = chOpenStart; chOpenStart = function (i) { var t = ''; try { t = META.slots[i] ? META.slots[i].t : ''; } catch (e) {} var r = co.apply(this, arguments); if (t) A('chest_opened', { chest: String(t), source: 'slot' }); return r; }; }
  if (typeof chOpenFree === 'function') { var cf = chOpenFree; chOpenFree = function (t) { var r = cf.apply(this, arguments); A('chest_opened', { chest: String(t), source: 'free' }); return r; }; }
  // meta actions (telemetry 29.11): a call counts as done when it saved progress or moved coins/gems; nope() paths do neither
  if (typeof saveProg === 'function') { var svp = saveProg; saveProg = function () { if (T) T.saves++; return svp.apply(this, arguments); }; }
  var META_ACT = { skinBuy: 'skin_buy', whSpin: 'wheel_spin', lgClaim: 'login_reward', q4Claim: 'quest_claim',
    s4Buy: 'shop_buy', m5Claim: 'pass_claim', m5Buy: 'pass_premium_buy', w6Buy: 'shop_roll_buy', s6Craft: 'craft', s6Claim: 'collection_set_claim',
    m3Up: 'weapon_star_up', ngUp: 'grenade_star_up', kfEquip: 'killfx_equip' };
  var metaWrap = function (fn, id) { return function () {
    var c0 = 0, g0 = 0, s0 = T ? T.saves : 0; try { c0 = coins; g0 = gems; } catch (e) {}
    var r = fn.apply(this, arguments);
    try { var dc = coins - c0, dg = gems - g0; if ((T && T.saves !== s0) || dc || dg) A('meta_action', { action: id, coins_delta: dc | 0, gems_delta: dg | 0 }); } catch (e) {}
    return r; }; };
  for (var mk in META_ACT) { try { if (typeof eval(mk) === 'function') eval(mk + ' = metaWrap(' + mk + ', META_ACT[mk])'); } catch (e) {} }
  if (typeof window.gsBuyForm === 'function' && !window.gsBuyForm.__fxT) { window.gsBuyForm = metaWrap(window.gsBuyForm, 'weapon_form_buy'); window.gsBuyForm.__fxT = 1; }   // the weapon constructor keeps buyForm private
  setInterval(function () {
    try {
      if (!aFirstKill && meF && meF.sk > 0 && playing) { aFirstKill = true; A('first_kill', { sec: aT0 ? Math.round((Date.now() - aT0) / 1000) : 0, match_n: aN }); if (T) T.step('first_kill'); }
      var tut = !!(prog && prog.tut); if (aTut === false && tut) { A('tutorial_completed', { sec: aT0 ? Math.round((Date.now() - aT0) / 1000) : 0 }); if (T) T.step('tutorial_done'); } aTut = tut;
    } catch (e) {}
  }, 1000);
  var fr = frame; frame = function () { if (window.__fxPaused) { requestAnimationFrame(frame); return; } return fr.apply(this, arguments); };
  var ia = initAudio; initAudio = function () { var r = ia.apply(this, arguments); if (window.__fxAudioOn === false && actx) { try { actx.suspend(); } catch (e) {} } return r; };
})();
'''
TOUCH_RE = re.compile(r"matchMedia\('\(pointer: coarse\)'\)\.matches \|\| 'ontouchstart' in window")
STORE_TITLE = 'Fastrix: FPS Arena Shooter Online'   # rule 3.5.1: matches the Playgama form title
SCRIPT_RE = re.compile(r'<script(\s[^>]*)?>(.*?)</script>', re.S | re.I)


def inject_bridge(html):
    """Park the game's scripts behind Bridge init and wire the required steps."""
    main_idx, parked = None, []

    def park(m):
        attrs, body = m.group(1) or '', m.group(2)
        if re.search(r'type\s*=\s*["\']application/json', attrs):
            return m.group(0)
        src = re.search(r'src\s*=\s*["\']([^"\']+)', attrs)
        if src:
            parked.append(src.group(1))
            return '<script type="text/x-fastrix" data-src="%s"></script>' % src.group(1)
        body = re.sub(r'\blocalStorage\b', 'window.__fxStore', body)
        # rule 1.5.4: touch controls follow Bridge device.type, not the pointer or screen
        body = TOUCH_RE.sub(lambda m: "(window.__fxTouch !== undefined ? window.__fxTouch : (%s))" % m.group(0), body)
        parked.append(len(body))
        return '<script type="text/x-fastrix">%s</script>' % body

    html = SCRIPT_RE.sub(park, html)
    # The main game script is the largest inline one: append the hooks to it.
    blocks = [(m.start(1), m.end(1)) for m in re.finditer(r'<script type="text/x-fastrix">(.*?)</script>', html, re.S)]
    if not blocks:
        sys.exit('bridge: no game scripts found')
    a, b = max(blocks, key=lambda x: x[1] - x[0])
    main = html[a:b]
    missing = [n for n in HOOK_NAMES if n not in main]
    if missing:
        sys.exit('bridge: hook anchors missing in the game script: %s' % ', '.join(missing))
    # The game runs inside one IIFE: the hooks go inside it, before the final
    # "})();", so they see endMatch, frame, actx and the rest.
    tail = re.search(r'\}\s*\)\s*\(\s*\)\s*;?\s*$', main)
    main = main[:tail.start()] + HOOKS_JS + main[tail.start():] if tail else main + HOOKS_JS
    html = html[:a] + main + html[b:]
    boot = open(BOOT_JS, encoding='utf-8').read().replace('__FX_VER__', GAME_VER)
    if TARGET == 'crazygames':
        cg = open(CG_JS, encoding='utf-8').read()
        if MP_URL:   # online through our own room relay (tools/cg_mp), the only other host this build talks to
            cg = 'window.__FX_MP_URL = %s;\n' % json.dumps(MP_URL) + cg
        head = '<script src="%s"></script>\n<script>%s</script>\n<script>%s</script>\n' % (CG_SDK, cg, boot)
    elif TARGET == 'poki':
        pk = open(POKI_JS, encoding='utf-8').read()
        head = '<script src="%s"></script>\n<script>%s</script>\n<script>%s</script>\n' % (POKI_SDK, pk, boot)
    else:
        head = '<script src="%s"></script>\n<script>%s</script>\n' % (BRIDGE_CDN, boot)
    html = re.sub(r'<head>\s*', lambda m: m.group(0) + head, html, count=1)
    title = CG_TITLE if TARGET == 'crazygames' else POKI_TITLE if TARGET == 'poki' else STORE_TITLE
    html = re.sub(r'<title>[^<]*</title>', '<title>%s</title>' % title, html, count=1)
    return html, len(parked)


FETCH_RE = re.compile(r'''(?:fetch|import)\(\s*["'`]https?://''', re.I)


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    use_bridge = '--no-bridge' not in sys.argv
    global TARGET, MP_URL
    if '--crazygames' in sys.argv:
        if not use_bridge:
            sys.exit('--crazygames and --no-bridge do not go together')
        TARGET = 'crazygames'
        MP_URL = next((a.split('=', 1)[1] for a in sys.argv if a.startswith('--mp-url=')), '')
        if MP_URL and not re.match(r'^https://[a-z0-9.-]+(/[A-Za-z0-9._/-]*)?$', MP_URL) and not re.match(r'^http://127\.0\.0\.1:[0-9]+$', MP_URL):
            sys.exit('--mp-url must be an https address (or http://127.0.0.1:port for tests)')
    if '--poki' in sys.argv:
        if not use_bridge or TARGET == 'crazygames':
            sys.exit('--poki goes alone (no --no-bridge, no --crazygames)')
        if any(a.startswith('--mp-url=') for a in sys.argv):
            sys.exit('--poki: no online yet. Poki blocks every outside host until the relay is approved in its CSP settings '
                     'and the game links a hosted privacy policy')
        TARGET = 'poki'
    src = args[0]
    global GAME_VER   # telemetry game_version: arena version from the file name + tools commit, e.g. v80+e6ab95a
    mv = re.search(r'_v(\d+[a-z]?)\.html$', os.path.basename(src))
    try: rev = subprocess.run(['git', '-C', HERE, 'rev-parse', '--short', 'HEAD'], capture_output=True, text=True, timeout=5).stdout.strip()
    except Exception: rev = ''
    GAME_VER = ('v' + mv.group(1) if mv else 'dev') + ('+' + rev if rev else '')
    out = args[1] if len(args) > 1 else os.path.join(HERE, {'crazygames': 'dist_cg', 'poki': 'dist_poki'}.get(TARGET, 'dist'))
    html = open(src, encoding='utf-8').read()

    html, n3 = THREE_RE.subn('<script src="three.min.js"></script>', html)
    if n3 != 1:
        sys.exit('three.js r128 cdnjs tag not found exactly once (found %d): check the source' % n3)
    html, nf = FONTS_RE.subn('<link rel="stylesheet" href="fonts.css">', html)
    html = PRECONNECT_RE.sub('', html)

    # The artifact source is a page fragment: claude.ai adds the document
    # skeleton at publish time. A standalone archive needs its own.
    if not re.search(r'<!doctype', html[:200], re.I):
        html = ('<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'
                '<meta name="viewport" content="width=device-width, initial-scale=1, '
                'maximum-scale=1, user-scalable=no, viewport-fit=cover">\n'
                # rule 1.6.3: the page itself never scrolls (browser default body margin is 8 px)
                '<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden}</style>\n</head>\n<body>\n'
                + html + '\n</body>\n</html>\n')

    nparked = 0
    if use_bridge:
        # Tester mode (economy thread, patch_tester.py) never ships to Playgama: cut its marked spans.
        html, nt1 = re.subn(r'<!--FX_TESTER-->.*?<!--/FX_TESTER-->', '', html, flags=re.S)
        html, nt2 = re.subn(r'/\*FX_TESTER\{\*/.*?/\*\}FX_TESTER\*/', '', html, flags=re.S)
        if nt1 or nt2:
            print('tester  : cut %d html + %d js spans' % (nt1, nt2))
        if 'FX_TESTER' in html or '__fxTester' in html:
            sys.exit('bridge: tester mode code is still in the build after cutting its spans: stop')
        html, nparked = inject_bridge(html)
        # the game's browser storage is rewritten to window.__fxStore: the boot layer must create it, or nothing saves
        for need in ('window.__fxStore = {', 'getItem: function', 'store._d = o', "e.key === 'Escape'"):
            if need not in html:
                sys.exit('bridge: boot layer lost %r (saves / Esc rule): stop' % need)

    if TARGET == 'crazygames':
        # No red blood here: CrazyGames takes PEGI 12 games only (Ivan 5.12 21:57 «Только Playgama и Pages»).
        # Ivan 5.12 22:40 «замени кровь другой жидкостью, зеленой или фиолетовой»: with patch_gore r3 the mode ships as
        # slime (cut its /*FX_BLOOD{*/ spans, colour green or --goo=purple, no age gate, row «Slime splash»).
        # An arena with the mode but no slime variant (r1/r2) loses the whole mode, as before.
        gcol = next((a.split('=', 1)[1] for a in sys.argv if a.startswith('--goo=')), 'green')
        if gcol not in ('green', 'purple'):
            sys.exit('crazygames: --goo colour must be green or purple')
        if 'FX_BLOOD{' in html:
            html, nb = re.subn(r'/\*FX_BLOOD\{\*/.*?/\*\}FX_BLOOD\*/', '', html, flags=re.S)
            html, nc = re.subn(r"/\*FX_GOOCOL\*/'green'", "/*FX_GOOCOL*/'%s'" % gcol, html)
            if nc != 1:
                sys.exit('crazygames: slime colour marker not found: stop')
            print('goo     : cut %d blood span(s), slime %s (CrazyGames: no blood)' % (nb, gcol))
        else:
            html, ng = re.subn(r'/\*FX_GORE\{\*/.*?/\*\}FX_GORE\*/', '', html, flags=re.S)
            if 'FX_GORE' in html:
                sys.exit('crazygames: blood mode code is still in the build after cutting its span: stop')
            if ng:
                print('gore    : cut %d span(s) (CrazyGames: no 18+ mode, no slime variant in this arena)' % ng)
        for bad in ('FX_BLOOD', 'Blood & gore', "Let's blood", 'arenaGore', '#e3121f'):
            if bad in html:
                sys.exit('crazygames: blood look is still in the build (%r): stop' % bad)
        html = re.sub(r'Playgama Bridge', 'portal SDK', html)
        html = re.sub(r'(?i)playgama', 'portal', html)
        for need in ("window.CrazyGames && window.CrazyGames.SDK", CG_SDK, 'window.__fxAdGate', 'window.__fxStore = {'):
            if need not in html:
                sys.exit('crazygames: %r missing in the build: stop' % need)

    if TARGET == 'poki':
        # Poki is for all ages: no visible body fluids, so neither the 18+ blood mode nor the CrazyGames slime ships.
        # Code outside the span reads window.__gore defensively and finds nothing.
        html, ng = re.subn(r'/\*FX_GORE\{\*/.*?/\*\}FX_GORE\*/', '', html, flags=re.S)
        if ng:
            print('gore    : cut %d span(s) (Poki: no blood, no slime)' % ng)
        for bad in ('FX_GORE', 'FX_BLOOD', 'Blood & gore', "Let's blood", 'Slime splash', "Let's slime", 'arenaGore', 'arenaGoo'):
            if bad in html:
                sys.exit('poki: blood or slime is still in the build (%r): stop' % bad)
        html = re.sub(r'Playgama Bridge', 'portal SDK', html)
        html = re.sub(r'(?i)playgama', 'portal', html)
        html = re.sub(r'(?i)crazy\s*games', 'portal', html)
        for need in ('window.PokiSDK', POKI_SDK, 'window.__fxKeepEsc', '!window.__fxKeepEsc', 'window.__fxAdGate', 'window.__fxStore = {'):
            if need not in html:
                sys.exit('poki: %r missing in the build: stop' % need)

    problems = []
    for rx, what in ((EXTERNAL_RE, 'src/href to the network'), (CSS_URL_RE, 'css url() to the network'),
                     (FETCH_RE, 'fetch/import from the network')):
        for m in rx.finditer(html):
            sdk_url = {'crazygames': CG_SDK, 'poki': POKI_SDK}.get(TARGET, BRIDGE_CDN)
            if html.startswith(sdk_url, m.end() - 2) or sdk_url in html[m.start():m.start() + 90]:
                continue  # the portal's SDK itself is loaded from its CDN by design
            line = html.count('\n', 0, m.start()) + 1
            problems.append('BLOCKER 1.2.5 %s at line %d: %s' % (what, line, html[m.start():m.start() + 90].replace('\n', ' ')))

    notes = []
    def count(pat, label):
        c = len(re.findall(pat, html))
        if c:
            notes.append('%s: %d' % (label, c))
    count(r'\blocalStorage\b', 'TODO 3.2.1 localStorage uses left (move to bridge.storage)')
    count(r'createOscillator', 'TODO 3.3.2 synthesized sounds (createOscillator)')
    # ★ ☆ ♥ are ordinary font glyphs, not emoji
    count(r'(?![★☆♥])[\U0001F300-\U0001FAFF☀-➿]', 'TODO 4.3.2 emoji characters in the file')
    count(r'Esc\s*[—-]', 'TODO 1.5.2 game text mentions Esc (browser reserves it)')
    if TARGET == 'playgama' and 'playgama-bridge.js' not in html:
        notes.append('TODO 1.1.1 Playgama Bridge script not added yet (stage 1)')

    if not use_bridge and os.path.isdir(os.path.join(VENDOR, 'home_icon')):
        tags = ('<link rel="manifest" href="manifest.webmanifest">\n<link rel="apple-touch-icon" sizes="180x180" href="icons/fastrix-180.png">\n'
                '<link rel="icon" type="image/png" sizes="32x32" href="icons/favicon-32.png">\n<link rel="icon" type="image/png" sizes="192x192" href="icons/fastrix-192.png">\n'
                '<meta name="apple-mobile-web-app-title" content="FASTRIX">\n<meta name="application-name" content="FASTRIX">\n'
                '<meta name="apple-mobile-web-app-capable" content="yes">\n<meta name="mobile-web-app-capable" content="yes">\n'
                '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">\n<meta name="theme-color" content="#1b1036">\n')
        html = re.sub(r'<head>\s*', lambda m: m.group(0) + tags, html, count=1)
    if os.path.isdir(out):
        shutil.rmtree(out)
    os.makedirs(out)
    ext = None
    # CrazyGames (15.12): files by default, the 6 MB page kept players waiting before loadingStart; --inline-assets keeps one page
    if '--ext-assets' in sys.argv or (TARGET in ('crazygames', 'poki') and '--inline-assets' not in sys.argv):   # review 7.12: big images + sounds as files next to index.html (hash names), the page itself shrinks 11 -> 5 MB
        import importlib.util
        sp = importlib.util.spec_from_file_location('ext_assets', os.path.join(HERE, 'tools', 'ext_assets.py')); ea = importlib.util.module_from_spec(sp); sp.loader.exec_module(ea)
        html, ext = ea.extract(html, os.path.join(out, 'assets'))
    open(os.path.join(out, 'index.html'), 'w', encoding='utf-8').write(html)
    shutil.copy(os.path.join(VENDOR, 'three.min.js'), out)
    if nf:
        shutil.copy(os.path.join(VENDOR, 'fonts.css'), out)
        shutil.copytree(os.path.join(VENDOR, 'fonts'), os.path.join(out, 'fonts'))
    hi = os.path.join(VENDOR, 'home_icon')
    if not use_bridge and os.path.isdir(hi):   # the tester page (Pages): square icon and name when added to a phone's home screen (Ivan 29.11 12:44)
        os.makedirs(os.path.join(out, 'icons'))
        for f in os.listdir(hi):
            shutil.copy(os.path.join(hi, f), out if f.endswith('.webmanifest') else os.path.join(out, 'icons'))
    cfg = os.path.join(HERE, 'playgama-bridge-config.json')
    if os.path.exists(cfg) and TARGET == 'playgama':
        shutil.copy(cfg, out)
    lic = os.path.join(out, 'licenses')
    os.makedirs(lic)
    for f in os.listdir(VENDOR):
        if f.startswith('LICENSE'):
            shutil.copy(os.path.join(VENDOR, f), lic)

    if TARGET in ('crazygames', 'poki'):
        others = [b'playgama'] + ([b'crazygames', b'crazy games'] if TARGET == 'poki' else [])
        for root, _, files in os.walk(out):
            for f in files:
                p = os.path.join(root, f)
                data = f.lower().encode() + b' ' + open(p, 'rb').read().lower()
                for w in others:
                    if w in data:
                        sys.exit('%s: "%s" left in %s: stop' % (TARGET, w.decode(), os.path.relpath(p, out)))

    zpath = out.rstrip('/') + '.zip'
    with zipfile.ZipFile(zpath, 'w', zipfile.ZIP_DEFLATED) as z:
        for root, _, files in os.walk(out):
            for f in files:
                p = os.path.join(root, f)
                z.write(p, os.path.relpath(p, out))

    size = sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(out) for f in fs)
    print('source  :', src)
    print('built   :', out, '(%.1f MB unpacked)' % (size / 1e6))
    print('archive :', zpath, '(%.1f MB)' % (os.path.getsize(zpath) / 1e6))
    if ext: print('assets  : %(refs)d refs -> %(files)d files in assets/ (%(bytes)d bytes)' % ext)
    print('replaced: three.js tag x%d, Google Fonts link x%d' % (n3, nf))
    print('target  :', TARGET if use_bridge else 'pages')
    print('bridge  :', 'on, %d game scripts start after bridge.initialize()' % nparked if use_bridge else 'off (--no-bridge)')
    for p in problems:
        print(p)
    for n in notes:
        print(n)
    print('external loads left:', len(problems))
    sys.exit(1 if problems else 0)


if __name__ == '__main__':
    main()
