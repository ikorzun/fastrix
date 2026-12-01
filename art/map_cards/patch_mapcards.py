#!/usr/bin/env python3
"""patch_mapcards (level-design thread; Ivan 2026-12-01 «еще лучше качество картинок для арены на стартовом экране … более динамичные»):
new map-select card pictures.  Each one is a staged frame from the game itself (same camera and geometry, opponents running,
jumping and shooting), polished by an image model or by our own grade/bloom/flash pass.  800x400 webp, centre crop as before.
Replaces MAP_PREV.arena/bunker/room/desert and the Docks DIMG.  Reads cards/<map>.webp from this folder (make_cards.py builds them).
Chain: last before jscheck (after core/patch90g.py).  Usage: patch_mapcards.py in.html out.html"""
import os, re, sys, base64
src, dst = sys.argv[1], sys.argv[2]
HERE = os.path.dirname(os.path.abspath(__file__))
s = open(src, encoding='utf-8').read()
assert 'patch_mapcards' not in s


def uri(k):
    return 'data:image/webp;base64,' + base64.b64encode(open(os.path.join(HERE, 'cards', k + '.webp'), 'rb').read()).decode()


def sub(pat, new):
    global s
    m = re.findall(pat, s)
    assert len(m) == 1, (len(m), pat[:60])
    s = re.sub(pat, lambda _: new, s, count=1)


for k in ('arena', 'bunker', 'room'):
    sub(r'"%s":"data:image/[a-z]+;base64,[A-Za-z0-9+/=]+"' % k, '"%s":"%s"' % (k, uri(k)))
sub(r"MAP_PREV\.desert = 'data:image/[a-z]+;base64,[A-Za-z0-9+/=]+';", "MAP_PREV.desert = '%s';   /* patch_mapcards */" % uri('desert'))
sub(r"const DIMG = 'data:image/[a-z]+;base64,[A-Za-z0-9+/=]+';", "const DIMG = '%s';   /* patch_mapcards */" % uri('docks'))
open(dst, 'w', encoding='utf-8').write(s)
