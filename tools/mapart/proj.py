import json, math, numpy as np
def project(cam, fov, W, H, pts):
    c=np.array(cam[:3],float); t=np.array(cam[3:],float)
    # yaw from xz, pitch from atan2 as in hook
    yaw=math.atan2(-(t[0]-c[0]),-(t[2]-c[2])); pitch=math.atan2(t[1]-c[1], math.hypot(t[0]-c[0],t[2]-c[2]))
    f=np.array([-math.sin(yaw)*math.cos(pitch), math.sin(pitch), -math.cos(yaw)*math.cos(pitch)])
    r=np.cross(f,[0,1,0]); r/=np.linalg.norm(r); u=np.cross(r,f)
    th=math.tan(math.radians(fov)/2); out=[]
    for p in pts:
        d=np.array(p)-c; z=d@f; x=(d@r)/(z*th*W/H); y=(d@u)/(z*th)
        out.append(((x+1)/2*W,(1-y)/2*H,z))
    return out
