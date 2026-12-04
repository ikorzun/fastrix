window.__st = {
  god() { shieldT = 1e9; document.body.classList.remove('shield'); }, get playing() { return playing; }, get cd() { return [+cdLeft.toFixed(2), cdWait]; },
  bots, yawObj, camera, get map() { return MAP; }, get S() { return S; },
  // cam: [x, y(eye), z, tx, ty, tz]; who: [{ x, z, y, fx, fz, run, air, shoot: [x, y, z], t }]
  stage(cam, who, o) {
    o = o || {}; const A = window.__arena; A.freeze(true); A.showGun(false); if (o.upd && typeof update21 === 'function') update21(0.016);
    window.__muz = []; const pool = bots.filter(b => !(b.dead > 0) && b.g.visible && b.g.parent).sort((a, c) => (c.spawnT || 0) - (a.spawnT || 0)); window.__pool = pool;
    bots.forEach(b => { b.g.visible = false; }); pool.slice(0, who.length).forEach(b => { b.g.visible = true; });
    const f0 = Math.hypot(cam[3] - cam[0], cam[5] - cam[2]), fx = (cam[3] - cam[0]) / f0, fz = (cam[5] - cam[2]) / f0, rx = -fz, rz = fx;
    const W = (a, b) => [cam[0] + fx * a + rx * b, cam[2] + fz * a + rz * b];
    for (const w of who) { if (w.rel) { const p = W(w.rel[0], w.rel[1]); w.x = p[0]; w.z = p[1];
        const g = o.flat ? 0 : groundHeightAt(p[0], p[1], w.fy != null ? w.fy : 0.5, 0.3); w.y = (isFinite(g) ? g : 0) + (w.rel[2] || 0); }
      if (w.face) { const p = W(w.face[0], w.face[1]); w.fx = p[0]; w.fz = p[1]; }
      if (w.at) { const p = W(w.at[0], w.at[1]); w.shoot = [p[0], w.at[2], p[1]]; } }
    who.forEach((w, i) => { const b = pool[i]; if (!b) return;
      b.dead = 0; b.pos.set(w.x, w.y || 0, w.z); b.g.position.copy(b.pos);
      const yw = Math.atan2(-(w.fx - w.x), -(w.fz - w.z)); b.g.rotation.y = yw;
      const sp = w.run || 0; b.vx = -Math.sin(yw) * sp; b.vz = -Math.cos(yw) * sp; b.onGround = !w.air; b.seeT = 0;
      b.foe = w.shoot ? { pos: new THREE.Vector3(w.shoot[0], w.shoot[1] - 1.2, w.shoot[2]), dead: 0 } : null; b.recoilT = w.shoot ? 0.05 : -1;
      if (b.gacts) for (const k in b.gacts) b.gacts[k].time = (w.t || 0) * b.gacts[k].getClip().duration;
      b.vy = w.air ? 5 : 0; if (b.gl) b.gl.ph = w.t || 0; b.animAcc = 0;
      if (!window.NOANIM) for (let k = 0; k < (w.air ? 7 : 24); k++) gobAnimate(b, 0.035, Math.max(sp, 0.01), 3);
      b.g.traverse(q => { if (q.isSprite) q.visible = false; if (q.isMesh) { q.frustumCulled = false; if (q.isSkinnedMesh && q.material) { q.material.opacity = 1; q.material.transparent = false; } } });
      if (w.shoot) { b.g.updateMatrixWorld(true); const m = new THREE.Vector3(); b.gunG.localToWorld(m.set(0, b.muzY != null ? b.muzY : 0.02, b.muzZ || -0.62));
        window.__muz.push(m.clone()); for (let n = 0; n < (w.n || 2); n++) { tracer(m, new THREE.Vector3(...w.shoot), 0xffb04a, 0.3); updateStreaks(0.03 + n * 0.05); } }
    });
    yawObj.position.set(cam[0], cam[1], cam[2]); const yaw = Math.atan2(-(cam[3] - cam[0]), -(cam[5] - cam[2]));
    yawObj.rotation.y = yaw; camera.rotation.x = Math.atan2(cam[4] - cam[1], Math.hypot(cam[3] - cam[0], cam[5] - cam[2]));
    scene.traverse(q => { if (q.isSprite && o.noSprites) q.visible = false; });
    scene.updateMatrixWorld(true); for (const b of pool.slice(0, who.length)) b.g.traverse(q => { if (q.isSkinnedMesh) q.skeleton.update(); });
    renderer.info.render.frame++;
    const url = A.shot(o.w || 1024, o.h || 512, { fov: o.fov || 75 });
    const c = camera.clone(); c.fov = o.fov || 75; c.aspect = (o.w || 1024) / (o.h || 512); c.updateProjectionMatrix(); camera.updateMatrixWorld(true);
    c.matrixWorld.copy(camera.matrixWorld); c.matrixWorldInverse.copy(camera.matrixWorld).invert();
    window.__muzS = window.__muz.map(v => [v.x, v.y, v.z]);
    return url;
  }
};
