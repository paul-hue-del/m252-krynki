'use strict';
/* Д-30 extras for app.js:
   - low-angle (direct / flat) fire from the shell's own physics. Shell 122mmHE (mod Wasteland-Artillery): InitSpeed 240 m/s ±5,
     AirDrag 0.0008, Mass 15 → a = −g − (AirDrag/Mass)·|v|·v. With these numbers the flight matches the measured high-angle
     curve of the server mod WIU_Weapon (WIU_D30Ballistics.c, 45–85°) within 3 m on average, so the same physics is used below 45°.
   - line-of-fire profile: terrain (heightmap) + buildings and tree crowns (window.DSM from tools/build_d30.py, 4 m cells).
   - gun position scores (window.D30POS): how many watch points see a spot, cover around it; best spots per side. */
(function () {
  const G = 9.81, V0 = 240, KD = 0.0008 / 15, MIL = 2 * Math.PI / 6400, DEG = Math.PI / 180, DT = 0.01;
  const MUZZLE = 1.0;          // barrel axis above the ground, m
  const SIGHT = 1.5, AIM = 1.0; // gunner's eye above the gun's ground; aim point above the target's ground
  const LO_MIN = -5 * DEG, LO_MAX = 46 * DEG;

  // shell state when it reaches horizontal distance R (height relative to the gun's ground); null if it never does
  function at(th, R, v0) {
    v0 = v0 || V0;
    let x = 0, y = MUZZLE, vx = v0 * Math.cos(th), vy = v0 * Math.sin(th), t = 0;
    for (;;) {
      const v = Math.hypot(vx, vy), ax = -KD * v * vx, ay = -G - KD * v * vy;
      const vxm = vx + ax * DT / 2, vym = vy + ay * DT / 2, vm = Math.hypot(vxm, vym);
      const nx = x + vxm * DT, ny = y + vym * DT, nvx = vx - KD * vm * vxm * DT, nvy = vy + (-G - KD * vm * vym) * DT;
      if (nx >= R) { const f = (R - x) / (nx - x || 1); return { y: y + f * (ny - y), t: t + f * DT, vx: vx + f * (nvx - vx), vy: vy + f * (nvy - vy) }; }
      if (t > 150 || ny < -3000 || vx < 1) return null;
      x = nx; y = ny; vx = nvx; vy = nvy; t += DT;
    }
  }
  // heights (relative to the gun's ground) at the given horizontal distances
  function heights(th, ds, v0) {
    v0 = v0 || V0;
    let x = 0, y = MUZZLE, vx = v0 * Math.cos(th), vy = v0 * Math.sin(th), t = 0, i = 0;
    const out = new Float32Array(ds.length).fill(NaN);
    while (i < ds.length && ds[i] <= 0) out[i++] = y;
    while (i < ds.length && t < 150 && y > -3000) {
      const v = Math.hypot(vx, vy), ax = -KD * v * vx, ay = -G - KD * v * vy;
      const vxm = vx + ax * DT / 2, vym = vy + ay * DT / 2, vm = Math.hypot(vxm, vym);
      const nx = x + vxm * DT, ny = y + vym * DT;
      vx -= KD * vm * vxm * DT; vy += (-G - KD * vm * vym) * DT;
      while (i < ds.length && ds[i] <= nx) { out[i] = y + (ds[i] - x) / (nx - x || 1) * (ny - y); i++; }
      x = nx; y = ny; t += DT;
    }
    return out;
  }
  // range on flat ground (descending through the muzzle height) — used to calibrate the spread
  function flatRange(th, v0) {
    let x = 0, y = MUZZLE, vx = v0 * Math.cos(th), vy = v0 * Math.sin(th), t = 0;
    for (;;) {
      const v = Math.hypot(vx, vy), ax = -KD * v * vx, ay = -G - KD * v * vy;
      const vxm = vx + ax * DT / 2, vym = vy + ay * DT / 2, vm = Math.hypot(vxm, vym);
      const nx = x + vxm * DT, ny = y + vym * DT;
      vx -= KD * vm * vxm * DT; vy += (-G - KD * vm * vym) * DT;
      if (vy < 0 && ny <= MUZZLE) return x + (y - MUZZLE) / (y - ny || 1) * (nx - x);
      x = nx; y = ny; t += DT;
      if (t > 150) return x;
    }
  }
  // the firing sheet's spread (±60 m at the middle of the high-angle table) as a muzzle-velocity spread
  const DV = 60 / Math.abs(flatRange(65 * DEG, V0 + 1) - flatRange(65 * DEG, V0 - 1)) * 2;

  const cache = new Map();
  // lowest elevation that brings the shell to (R, dh); dh = target ground − gun ground
  function lowSolve(R, dh) {
    const key = Math.round(R * 2) + '|' + Math.round(dh * 10);
    if (cache.has(key)) return cache.get(key);
    const want = dh + AIM, g = th => { const s = at(th, R); return s ? s.y - want : -1e9; };
    let res = null, a = LO_MIN, ga = g(a);
    if (ga > 0) res = { err: 'low', msg: 'Цель ниже −5° — ствол так не опускается.' };
    else {
      for (let b = a + DEG; b <= LO_MAX + 1e-9; b += DEG) {
        const gb = g(b);
        if (gb >= 0) { // bisection inside [a, b]
          for (let k = 0; k < 28; k++) { const m = (a + b) / 2; if (g(m) >= 0) b = m; else a = m; }
          const th = (a + b) / 2, s = at(th, R), sp = at(th, R, V0 + DV), sm = at(th, R, V0 - DV);
          const desc = Math.atan2(-s.vy, s.vx), dH = sp && sm ? Math.abs(sp.y - sm.y) / 2 : NaN;
          const los = Math.atan2(want - SIGHT, R);
          res = { th, el: Math.round(th / MIL), tof: s.t, desc, dH, dR: dH / Math.tan(Math.max(desc, 0.004)), los, over: Math.round((th - los) / MIL) };
          break;
        }
        a = b; ga = gb;
      }
      if (!res) res = { err: 'far', msg: 'Настильной дальности не хватает (до ≈4750 м по ровному).' };
    }
    if (cache.size > 4000) cache.clear();
    cache.set(key, res);
    return res;
  }
  // flat-ground table for the low branch
  function table() {
    const rows = [];
    for (let R = 100; R <= 4700; R += 100) { const s = lowSolve(R, 0); if (s.err) break; rows.push([R, s.el, s.tof, Math.round(s.dR), Math.round(s.dH * 10) / 10]); }
    return rows;
  }

  // ---------- obstacles (buildings / crowns above the ground) ----------
  let DSMB = null, DSMT = null;
  async function load() {
    if (DSMB || !window.DSM) return;
    const bin = Uint8Array.from(atob(window.DSM.b64), c => c.charCodeAt(0));
    const d = new Uint8Array(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    const n = window.DSM.n * window.DSM.n;
    DSMB = d.subarray(0, n); DSMT = d.subarray(n, 2 * n); window.DSM.b64 = null;
    if (window.D30POS) for (const k of ['score', 'exp', 'cover']) {
      const b = Uint8Array.from(atob(window.D30POS[k]), c => c.charCodeAt(0));
      window.D30POS[k] = new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    }
  }
  function obstacle(x, y) {
    if (!DSMB) return { b: 0, t: 0 };
    const D = window.DSM, c = Math.floor(x / D.cell), r = Math.floor(y / D.cell);
    if (c < 0 || r < 0 || c >= D.n || r >= D.n) return { b: 0, t: 0 };
    const i = r * D.n + c; return { b: DSMB[i] / 4, t: DSMT[i] / 4 };
  }

  // ---------- line of fire ----------
  // gun g {x,y,h}, target t {x,y,h} (h = ground heights), hAt(p) = ground height
  function profile(gp, tp, hAt) {
    const R = Math.hypot(tp.x - gp.x, tp.y - gp.y), n = Math.max(2, Math.min(1200, Math.ceil(R / 4)));
    const d = new Float32Array(n + 1), gr = new Float32Array(n + 1), bl = new Float32Array(n + 1), tr = new Float32Array(n + 1);
    for (let i = 0; i <= n; i++) {
      const f = i / n, p = { x: gp.x + (tp.x - gp.x) * f, y: gp.y + (tp.y - gp.y) * f }, o = obstacle(p.x, p.y);
      d[i] = R * f; gr[i] = i === 0 ? gp.h : i === n ? tp.h : (hAt(p) ?? gp.h); bl[i] = o.b; tr[i] = o.t;
    }
    return { R, n, d, gr, bl, tr, gx: gp.x, gy: gp.y, tx: tp.x, ty: tp.y, gh: gp.h, th: tp.h };
  }
  // first thing a line z(d) (absolute heights) runs into; skips the gun's and the target's own cells
  function firstHit(P, z) {
    let soft = null;
    for (let i = 1; i < P.n; i++) {
      const dd = P.d[i]; if (dd < 6 || dd > P.R - 10) continue;
      const zi = z[i], g = P.gr[i];
      if (!(zi === zi)) return { kind: 'ground', d: dd, i, depth: 99 };
      if (zi < g) return { kind: 'ground', d: dd, i, depth: g - zi };
      if (zi < g + P.bl[i] - 0.5) return { kind: 'house', d: dd, i, depth: g + P.bl[i] - zi };
      if (!soft && zi < g + P.tr[i] - 1) soft = { kind: 'trees', d: dd, i, depth: g + P.tr[i] - zi };
    }
    return soft;
  }
  function shellLine(P, th) { const y = heights(th, P.d); const z = new Float32Array(P.n + 1); for (let i = 0; i <= P.n; i++) z[i] = P.gh + y[i]; return z; }
  function sightLine(P) { const z = new Float32Array(P.n + 1), a = P.gh + SIGHT, b = P.th + AIM; for (let i = 0; i <= P.n; i++) z[i] = a + (b - a) * P.d[i] / P.R; return z; }

  // ---------- positions ----------
  function posAt(x, y) {
    const D = window.D30POS; if (!D || !(D.score instanceof Uint8Array)) return null;
    const c = Math.floor(x / D.cell), r = Math.floor(y / D.cell);
    if (c < 0 || r < 0 || c >= D.n || r >= D.n) return null;
    const i = r * D.n + c; return { score: D.score[i] / 255, exp: D.exp[i] / 255, cover: D.cover[i] / 255 };
  }
  // heat picture of the good spots (north up), for an L.imageOverlay
  function heat() {
    const D = window.D30POS; if (!D || !(D.score instanceof Uint8Array)) return null;
    const cv = document.createElement('canvas'); cv.width = cv.height = D.n;
    const ctx = cv.getContext('2d'), im = ctx.createImageData(D.n, D.n), lo = D.good || 150;
    for (let r = 0; r < D.n; r++) for (let c = 0; c < D.n; c++) {
      const s = D.score[r * D.n + c]; if (s < lo) continue;
      const f = Math.min(1, (s - lo) / (255 - lo) * 1.6), o = ((D.n - 1 - r) * D.n + c) * 4;
      im.data[o] = 95; im.data[o + 1] = 209; im.data[o + 2] = 168; im.data[o + 3] = 60 + 110 * f;
    }
    ctx.putImageData(im, 0, 0);
    return cv.toDataURL();
  }

  window.D30X = { V0, KD, MIL, DV, MUZZLE, SIGHT, AIM, load, lowSolve, table, heights, profile, firstHit, shellLine, sightLine, obstacle, posAt, heat };
})();
