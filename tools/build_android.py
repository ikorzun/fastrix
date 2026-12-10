#!/usr/bin/env python3
"""Build the Android (Google Play) web bundle from any single-file version of the arena.

Usage:  python3 -I tools/build_android.py <arena.html> [out_dir] [--offline] [--debug]
        default out_dir: android/www (what the Capacitor shell packs into the app)

Same source and the same layers as the Playgama build, so nothing is ported by hand:
  1. tools/mp_patch.js goes into the arena (online quick match, as tools/build_mp.py does); --offline skips it
  2. tools/build.py packs it (local three.js and fonts, bridge_boot.js storage/pause/ads gate, game hooks, telemetry)
  3. this script swaps the Playgama CDN script for the Android layer:
       playgama-bridge.js  local copy of @playgama/bridge (android/node_modules), used ONLY for online rooms
                           (Bridge SaaS multiplayer, same rooms as the Playgama build); no loading screen, no ads
       tools/android_bridge.js   window.bridge over the Capacitor plugins (saves, AdMob, pause, back button)
       tools/android_update.js   live updates of the game files without a store review (android/README.md)
  Blood & gore 18+ (patch_gore, its /*FX_GORE{*/ span) never ships in the app (Ivan 5.12: Playgama and Pages only; it would
  change the IARC answers): cut here before build.py (and build.py --no-gore once it has it); the build stops if any trace is left.
  4. checks that nothing loads from the network, writes out_dir/ and out_dir.zip (the live-update bundle) with
     version.json (game version, minimum native build).
  Big pictures and sounds go to out_dir/assets/ as files (build.py --ext-assets, the same layout as the Playgama build)
  when the arena has the game's external-sounds patch (perf/extsfx); an older arena keeps them inside the page.
  --inline-assets keeps them inside the page anyway.

android/ads.json (optional) holds the real AdMob unit ids; without it the build uses Google's test units.
"""
import hashlib, json, os, re, shutil, subprocess, sys, tempfile, zipfile

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ANDROID = os.path.join(HERE, 'android')
PG_CDN_TAG = '<script src="https://bridge.playgama.com/v2/stable/playgama-bridge.js"></script>'
PG_LOCAL = os.path.join(ANDROID, 'node_modules', '@playgama', 'bridge', 'dist', 'playgama-bridge.js')
TITLE = 'FASTRIX'
# Lowest native shell (versionCode) that can run bundles from this build. Raise it when the web side starts to
# need something new from the shell (a plugin, a permission): older apps then wait for the store update.
MIN_NATIVE = 1
# The update channel the app reads (android_update.js). It is in the bundle, not the shell, so a later bundle can move it.
UPDATE_URL = 'https://ikorzun.github.io/fastrix/android/stable.json'
HOOK_MARK = ';/* fastrix bridge hooks (tools/build.py) */'
# Inside the game's IIFE, next to build.py's hooks: what the back button needs to know (android_bridge.js)
ANDROID_HOOK = r'''
;/* fastrix android hooks (tools/build_android.py) */
window.__fxA = {
  live: function () { try { return !!playing && matchOver <= 0 && !pauseOpen; } catch (e) { return false; } },
  paused: function () { try { return !!pauseOpen && matchOver <= 0; } catch (e) { return false; } },
  // back in the pause menu: its main page resumes the match, a sub-page (settings…) stays for its own back arrow
  resume: function () { try { if (pauseOpen && pmMode === 'pause' && pvCur === 'main') { resumeGame(); return true; } } catch (e) {} return false; },
  // back on the rewards screen after a match: take the rewards and go to the lobby, the way the results screen's «Menu»
  // does (no ad, no new match), also when «Play again» led here. Cards still coming in are shown at once first, as a tap
  // on that screen does. While the rewards fly to the wallet (1.5 s) the screen is already leaving: 'wait'.
  rewards: function () {
    try {
      if (!rw.open) return '';
      if (rw.stage === 0) rwTap();
      if (rw.stage !== 1) return 'wait';
      if (rwState) rwState.after = 'menu';
      rwCollect(); return 'to lobby';
    } catch (e) { return ''; }
  }
};
// Rewarded-ad hook (LEAK RULE): the game's auto-claim (ui patch87y acWrapAd) wraps the page-wide window.__fxRewarded
// once per page, from inside the arena that first shows a reward. After an in-place map switch that wrapper kept the
// old arena in memory (+12 scenes, v101-v173, only in platform builds: the plain game has no window.__fxRewarded) and
// the next arenas' auto-claim never saw an ad. Each arena now gives the page's own function back when it is killed.
try {
  var fxRw0 = window.__fxRewarded;
  if (typeof fxRw0 === 'function' && !fxRw0.__ac87 && typeof __LS !== 'undefined')
    __LS.push([{ removeEventListener: function () { try { if (typeof window.__fxRewarded === 'function' && window.__fxRewarded !== fxRw0) window.__fxRewarded = fxRw0; } catch (e) {} } }]);
} catch (e) {}
// ad privacy choices row in the lobby settings, only where AdMob/UMP says it is required (window.__fxPrivReq)
try {
  var fxRs0 = renderSettings;
  renderSettings = function () {
    var r = fxRs0.apply(this, arguments);
    try {
      var sb = setGrid.querySelector('.sbx');
      if (window.__fxPrivReq && sb && !sb.querySelector('[data-fxpriv]')) {
        var g = document.createElement('div'); g.className = 'tgrp';
        g.innerHTML = '<h5>Privacy</h5><div class="trow"><span>Ad privacy choices</span><button type="button" class="sec2" data-fxpriv="1">Open</button></div>';
        var hp = sb.querySelector('#setHelp'); sb.insertBefore(g, hp || null);
      }
    } catch (e) {}
    return r;
  };
} catch (e) {}
'''
# Names the Android hook and the Back key (android_bridge.js closeTop) use in the game, besides build.py's own list:
# the build stops if one is gone, so a renamed screen is looked at before Back starts minimising the app there.
ANDROID_NAMES = ('function rwTap', 'function rwCollect', 'rwState', 'function resumeGame', 'pmMode', 'pvCur',
                 'function renderSettings', "chOpenEl.id = 'chOpen'", 'id="rwd"', 'id="resMenu"', "back.id = 'lobBack'", 'id="lobby"')
# The game fetches its sounds from assets/ only with perf/extsfx; without it --ext-assets would leave the game silent
# (review thread 7.12: both markers must be there, the same check as the Playgama release script)
EXTSFX_MARKS = ('/*FX_EXTSFX*/', 'fxlSfxExt = true; fetch(SFX_SRC[k])')
EXTERNAL_RE = re.compile(r'''(?:src|href)\s*=\s*["'](https?:)?//''', re.I)
# What would let Blood & gore 18+ be switched on: its span markers, save key, settings row text, its functions, or anything
# that defines window.__gore. Other parts of the game only READ window.__gore (the damage panel picks its colours by it,
# from v145 on): with nothing defining it, they stay in the normal look, so those reads are allowed.
GORE_TRACES = ('FX_GORE', 'arenaGore', 'Blood & gore', 'Blood &amp; gore', 'goreSet', 'gSplat')
GORE_DEF_RE = re.compile(r'__gore\s*=(?!=)')
# The «FIRST BLOOD!» kill stamp's icon is a drop of blood: the app's content-rating answers say no blood (Ivan 5.12 21:57),
# so in the app that stamp shows the red crosshair from the same icon set (8.12; the words stay). The build stops if the
# stamp table changes or the drop is used anywhere else, so a new use is looked at before it ships.
ICON_SWAPS = (('"s_first_blood":FXI.blood', '"s_first_blood":FXI.crosshair'),)
BLOOD_ICON_RE = re.compile(r'''FXI\s*(?:\.\s*blood\b|\[\s*["']blood["']\s*\])''')
CSS_URL_RE = re.compile(r'''url\(\s*["']?https?://''', re.I)
FETCH_RE = re.compile(r'''(?:fetch|import)\(\s*["'`]https?://''', re.I)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    if not args:
        sys.exit(__doc__)
    src = args[0]
    out = args[1] if len(args) > 1 else os.path.join(ANDROID, 'www')
    offline, debug = '--offline' in sys.argv, '--debug' in sys.argv
    if not os.path.exists(PG_LOCAL):
        sys.exit('android: %s missing: run "npm ci" in android/ first' % PG_LOCAL)

    html = open(src, encoding='utf-8').read()
    # Blood & gore 18+ is not in the Google Play app (Ivan 5.12 21:57, card «Только Playgama и Pages»)
    html, ngore = re.subn(r'/\*FX_GORE\{\*/.*?/\*\}FX_GORE\*/', '', html, flags=re.S)
    print('gore    : cut %d span(s)' % ngore)
    if not offline:
        patch = open(os.path.join(HERE, 'tools', 'mp_patch.js'), encoding='utf-8').read()
        i = html.rfind('\nframe();')
        if i < 0:
            sys.exit('android: no "frame();" call found in ' + src)
        html = html[:i] + '\n' + patch + html[i:]

    with tempfile.TemporaryDirectory() as tmp:
        p = os.path.join(tmp, os.path.basename(src))   # same file name: build.py reads the version from it
        open(p, 'w', encoding='utf-8').write(html)
        stage = os.path.join(tmp, 'stage')
        bp = os.path.join(HERE, 'tools', 'build.py')
        bp_src = open(bp, encoding='utf-8').read()
        flags = ['--no-gore'] if '--no-gore' in bp_src else []
        ext = all(m in html for m in EXTSFX_MARKS) and '--inline-assets' not in sys.argv
        if ext:
            if '--ext-assets' not in bp_src:
                sys.exit('android: the arena has external sounds (perf/extsfx) but tools/build.py has no --ext-assets')
            flags.append('--ext-assets')
        print('assets  : %s' % ('files in assets/ (perf/extsfx in the arena)' if ext else 'inside the page'))
        r = subprocess.run([sys.executable, '-I', bp] + flags + [p, stage], capture_output=True, text=True)
        sys.stdout.write(''.join('  build.py| ' + l + '\n' for l in r.stdout.splitlines()))
        if r.returncode != 0:
            sys.stderr.write(r.stderr)
            sys.exit('android: build.py failed')
        idx = os.path.join(stage, 'index.html')
        page = open(idx, encoding='utf-8').read()
        if ext:   # every assets/ name the page asks for must be a file in the bundle (no network in the app)
            refs = set(re.findall(r'assets/([ia]_[0-9a-f]{10}\.(?:webp|png|mp3))', page))
            missing = sorted(n for n in refs if not os.path.isfile(os.path.join(stage, 'assets', n)))
            if not refs or missing:
                sys.exit('android: asset files missing from the bundle: %s' % (missing[:5] or 'no assets/ references'))
            print('assets  : %d names in the page, all in assets/' % len(refs))

        mver = re.search(r"\bVER = '([^']*)'", page)
        game_ver = mver.group(1) if mver else 'dev'

        if page.count(HOOK_MARK) != 1:
            sys.exit('android: build.py hook block not found exactly once')
        gone = [n for n in ANDROID_NAMES if n not in page]
        if gone:
            sys.exit('android: names the Back key hooks need are gone from the game: %s' % ', '.join(gone))
        page = page.replace(HOOK_MARK, ANDROID_HOOK + HOOK_MARK)
        if page.count(PG_CDN_TAG) != 1:
            sys.exit('android: Playgama CDN script tag not found exactly once')
        ads = {}
        ads_file = os.path.join(ANDROID, 'ads.json')
        if os.path.exists(ads_file):
            ads = json.load(open(ads_file, encoding='utf-8'))
        cfg = {'ver': game_ver, 'minNative': MIN_NATIVE, 'updateUrl': UPDATE_URL, 'ads': ads, 'debug': debug}
        layer = (
            '<script>window.__fxAndroid = %s;</script>\n'
            '<script src="playgama-bridge.js"></script>\n'
            '<script>%s</script>\n<script>%s</script>'
        ) % (json.dumps(cfg), open(os.path.join(HERE, 'tools', 'android_bridge.js'), encoding='utf-8').read(),
             open(os.path.join(HERE, 'tools', 'android_update.js'), encoding='utf-8').read())
        page = page.replace(PG_CDN_TAG, layer)
        page = re.sub(r'<title>[^<]*</title>', '<title>%s</title>' % TITLE, page, count=1)
        for trace in GORE_TRACES:
            if trace in page:
                sys.exit('android: Blood & gore 18+ is still in the page (%r): it must not ship in the app' % trace)
        mdef = GORE_DEF_RE.search(page)
        if mdef:
            sys.exit('android: something still defines window.__gore: %r' % page[mdef.start() - 60:mdef.end() + 40])
        print('gore    : no trace; %d read-only window.__gore check(s) left, nothing defines it' % page.count('__gore'))
        for old, new in ICON_SWAPS:
            if page.count(old) != 1:
                sys.exit('android: kill stamp icon %r found %d times, expected once: look at the game\'s stamp icons' % (old, page.count(old)))
            page = page.replace(old, new)
        mblood = BLOOD_ICON_RE.search(page)
        if mblood:
            sys.exit('android: the blood-drop icon is still used: %r' % page[mblood.start() - 60:mblood.end() + 20])
        print('icons   : «FIRST BLOOD!» stamp shows the crosshair, the blood-drop icon is not used')
        # the online layer reads window.bridge.multiplayer: refuse a build that lost it
        if not offline and 'joinOrCreateRoom' not in page:
            sys.exit('android: mp_patch is missing from the page')

        problems = []
        for rx, what in ((EXTERNAL_RE, 'src/href to the network'), (CSS_URL_RE, 'css url() to the network'), (FETCH_RE, 'fetch/import from the network')):
            for m in rx.finditer(page):
                line = page.count('\n', 0, m.start()) + 1
                problems.append('%s at line %d: %s' % (what, line, page[m.start():m.start() + 90].replace('\n', ' ')))
        if problems:
            for pr in problems:
                print('BLOCKER', pr)
            sys.exit('android: the page still loads from the network')

        if os.path.isdir(out):
            shutil.rmtree(out)
        shutil.copytree(stage, out)
        open(os.path.join(out, 'index.html'), 'w', encoding='utf-8').write(page)
        shutil.copy(PG_LOCAL, os.path.join(out, 'playgama-bridge.js'))
        shutil.copy(os.path.join(ANDROID, 'node_modules', '@playgama', 'bridge', 'LICENSE'), os.path.join(out, 'licenses', 'LICENSE_playgama_bridge.txt'))
        # Bridge on Android: online rooms only (token), no Playgama loading screen, no Playgama ads
        bcfg = json.load(open(os.path.join(HERE, 'playgama-bridge-config.json'), encoding='utf-8'))
        bcfg['loadingScreenType'] = 'none'
        bcfg.setdefault('advertisement', {})
        for kind in ('interstitial', 'rewarded', 'banner'):
            bcfg['advertisement'][kind] = {'disable': True}
        json.dump(bcfg, open(os.path.join(out, 'playgama-bridge-config.json'), 'w'), indent=2)
        vinfo = {'version': game_ver, 'min_native': MIN_NATIVE, 'online': not offline, 'ext_assets': ext}
        json.dump(vinfo, open(os.path.join(out, 'version.json'), 'w'), indent=2)

    zpath = out.rstrip('/') + '.zip'
    with zipfile.ZipFile(zpath, 'w', zipfile.ZIP_DEFLATED) as z:
        for root, _, files in os.walk(out):
            for f in sorted(files):
                fp = os.path.join(root, f)
                z.write(fp, os.path.relpath(fp, out))
    sha = hashlib.sha256(open(zpath, 'rb').read()).hexdigest()
    size = sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(out) for f in fs)
    print('android : %s (%.1f MB unpacked), game version %s, online %s' % (out, size / 1e6, game_ver, 'off' if offline else 'on'))
    print('bundle  : %s (%.1f MB) sha256 %s' % (zpath, os.path.getsize(zpath) / 1e6, sha))
    print('channel : %s, min native %d' % (UPDATE_URL, MIN_NATIVE))


if __name__ == '__main__':
    main()
