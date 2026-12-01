# Builds cards/<map>.webp (800x400, webp q74) from the chosen sources in src/.
# python3 -I make_cards.py
import os, json
from PIL import Image
H0 = os.path.dirname(os.path.abspath(__file__))
SRC = {  # map key -> (source file in src/, vertical centre of the 2:1 crop, 0..1)
    'arena':  ('arena_ai.png', 0.5),
    'room':   ('room1_ai.png', 0.5),
    'bunker': ('bunker_post.png', 0.5),
    'desert': ('desert_post.png', 0.5),
    'docks':  ('docks_post.png', 0.5),
}
W, H, Q = 800, 400, 74
os.makedirs(os.path.join(H0, 'cards'), exist_ok=True)
rep = {}
for k, (f, cy) in SRC.items():
    im = Image.open(os.path.join(H0, 'src', f)).convert('RGB')
    r = W / im.width; im = im.resize((W, round(im.height * r)), Image.LANCZOS)
    y = min(max(0, round(im.height * cy - H / 2)), im.height - H)
    out = os.path.join(H0, 'cards', k + '.webp'); im.crop((0, y, W, y + H)).save(out, 'WEBP', quality=Q, method=6)
    rep[k] = os.path.getsize(out)
print(json.dumps(rep), 'total KB', sum(rep.values()) // 1024)
