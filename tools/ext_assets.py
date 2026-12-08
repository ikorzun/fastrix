#!/usr/bin/env python3
"""Move big base64 images (and, with audio=True, sounds) out of the arena html into files. Used by tools/build.py --ext-assets,
or by hand: ext_assets.py IN.html OUT.html ASSET_DIR [--prefix assets/] [--min 2000] [--audio]
Each unique file becomes ASSET_DIR/i_<sha1[:10]>.<webp|png> or a_<sha1[:10]>.mp3 (content hash, so a returning player keeps the cache
across versions); the data URI is replaced by PREFIX + name. Kept inline: the image inside the loader markup (class fl-logo), so the first
paint needs no request. Audio needs perf/extsfx in the game (it fetches 'assets/..' sounds; without that patch they stay silent), fonts are
not touched. Pure text substitution."""
import re, os, base64, hashlib, argparse, sys

EXT = {'image/webp': 'webp', 'image/png': 'png', 'audio/mpeg': 'mp3'}


def extract(s, out_dir, prefix='assets/', min_len=2000, audio=True):
    kinds = 'image/webp|image/png' + ('|audio/mpeg' if audio else '')
    rx = re.compile(r'data:(' + kinds + r');base64,([A-Za-z0-9+/=]{%d,})' % min_len)
    seen, st = {}, {'kept': 0, 'n': 0}
    os.makedirs(out_dir, exist_ok=True)

    def rep(m):
        if 'fl-logo' in s[max(0, m.start() - 160):m.start()]:
            st['kept'] += 1
            return m.group(0)
        raw = base64.b64decode(m.group(2))
        name = '%s_%s.%s' % ('a' if m.group(1).startswith('audio') else 'i', hashlib.sha1(raw).hexdigest()[:10], EXT[m.group(1)])
        if name not in seen:
            with open(os.path.join(out_dir, name), 'wb') as f:
                f.write(raw)
            seen[name] = len(raw)
        st['n'] += 1
        return prefix + name

    out = rx.sub(rep, s)
    return out, {'refs': st['n'], 'files': len(seen), 'bytes': sum(seen.values()), 'kept': st['kept']}


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('src'); ap.add_argument('dst'); ap.add_argument('dir')
    ap.add_argument('--prefix', default='assets/'); ap.add_argument('--min', type=int, default=2000)
    ap.add_argument('--audio', action='store_true')
    a = ap.parse_args()
    s = open(a.src, encoding='utf-8').read()
    out, r = extract(s, a.dir, a.prefix, a.min, a.audio)
    open(a.dst, 'w', encoding='utf-8').write(out)
    print('replaced %(refs)d refs -> %(files)d files (%(bytes)d bytes), kept inline %(kept)d' % r, '| html %.2f -> %.2f MB' % (len(s) / 1e6, len(out) / 1e6))
