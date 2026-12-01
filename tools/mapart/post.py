import json, math, sys, numpy as np
from PIL import Image, ImageFilter, ImageDraw, ImageEnhance, ImageChops
from proj import project
S={s['name']:s for s in json.load(open('fin3.json'))}
TONE={'f_bunker':(1.0,0.97,1.08),'f_desert':(1.08,1.0,0.9),'f_docks':(1.04,1.0,0.95)}
def run(n):
    s=S[n]; im=Image.open('out/'+n+'.png').convert('RGB'); W,H=im.size; cam=s['cam']
    f0=math.hypot(cam[3]-cam[0],cam[5]-cam[2]); fx=(cam[3]-cam[0])/f0; fz=(cam[5]-cam[2])/f0; rx,rz=-fz,fx
    Wp=lambda a,b:(cam[0]+fx*a+rx*b, cam[2]+fz*a+rz*b)
    muz=json.load(open('out/'+n+'.muz.json')); shooters=[w for w in s['who'] if 'at' in w]
    ats=[]
    for w in shooters: x,z=Wp(w['at'][0],w['at'][1]); ats.append((x,w['at'][2],z))
    M=project(cam,s['fov'],W,H,muz); A=project(cam,s['fov'],W,H,ats)
    # 1 grade
    im=ImageEnhance.Contrast(im).enhance(1.12); im=ImageEnhance.Color(im).enhance(1.28)
    a=np.asarray(im).astype(np.float32)/255; a*=np.array(TONE[n]); a=np.clip(a,0,1)
    # 2 speed blur at edges (zoom blur around centre)
    base=Image.fromarray((a*255).astype(np.uint8)); acc=np.zeros_like(a)
    K=6
    for k in range(K):
        sc=1+0.012*k; t=base.resize((round(W*sc),round(H*sc)),Image.BILINEAR); x=(t.width-W)//2; y=(t.height-H)//2
        acc+=np.asarray(t.crop((x,y,x+W,y+H))).astype(np.float32)/255
    acc/=K; yy,xx=np.mgrid[0:H,0:W]; r=np.sqrt(((xx-W/2)/(W/2))**2+((yy-H/2)/(H/2))**2); m=np.clip((r-0.55)/0.6,0,1)[...,None]
    a=a*(1-m)+acc*m
    # 3 tracers + flashes on an additive light layer
    L=Image.new('RGB',(W,H),(0,0,0)); d=ImageDraw.Draw(L)
    for (mx,my,mz),(tx,ty,tz) in zip(M,A):
        if mz<=0.3: continue
        if tz<=0.3: tz=0.3
        # draw from muzzle toward target, extended
        dx,dy=tx-mx,ty-my; ln=math.hypot(dx,dy) or 1; ex,ey=mx+dx/ln*min(ln,W*0.9),my+dy/ln*min(ln,W*0.9)
        wid=max(2,round(10/mz))
        d.line([(mx,my),(ex,ey)],fill=(255,170,60),width=wid)
        R=max(10,90/mz)
        for k,col in [(1.0,(255,120,20)),(0.6,(255,200,90)),(0.3,(255,255,230))]:
            d.ellipse([mx-R*k,my-R*k,mx+R*k,my+R*k],fill=col)
        # star spikes
        for ang in range(0,180,45):
            c,sn=math.cos(math.radians(ang+15)),math.sin(math.radians(ang+15)); l=R*(2.2 if ang%90==0 else 1.4)
            d.line([(mx-c*l,my-sn*l),(mx+c*l,my+sn*l)],fill=(255,220,140),width=max(2,round(R/6)))
    glow=np.asarray(L.filter(ImageFilter.GaussianBlur(14))).astype(np.float32)/255
    core=np.asarray(L.filter(ImageFilter.GaussianBlur(2))).astype(np.float32)/255
    a=1-(1-a)*(1-np.clip(glow*1.6+core*0.9,0,1))
    # 4 bloom
    lum=a.mean(2,keepdims=True); br=np.clip((lum-0.78)/0.22,0,1)*a
    bl=np.asarray(Image.fromarray((br*255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(18))).astype(np.float32)/255
    a=1-(1-a)*(1-bl*0.7)
    # 5 vignette
    v=1-0.38*np.clip(r-0.45,0,1)**1.6; a*=v[...,None]
    Image.fromarray((np.clip(a,0,1)*255).astype(np.uint8)).save('post/'+n+'.png')
import os; os.makedirs('post',exist_ok=True)
for n in (sys.argv[1:] or S): run(n)
