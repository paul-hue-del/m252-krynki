'use strict';
/* Full-resolution terrain texture (0.25 m/px) from ground/<C>_<G>.webp blocks of 512 m (tools/build_ground.py).
   Drawn under «Объём» from tile zoom 3 up; below that the ordinary 'sat' tiles show. */
(function () {
  const SIZE = window.MAPCFG.size, MPP0 = SIZE / 256, BLOCK = 512, PPM = 4, NB = Math.ceil(SIZE / BLOCK);
  const base = window.GROUND_BASE || 'ground/';
  const cache = new Map(); // key -> {p: Promise<Image>, t: last use}
  function block(c, g) {
    const k = c + '_' + g;
    let e = cache.get(k);
    if (!e) {
      e = { p: new Promise(ok => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = base + k + '.webp'; }) };
      cache.set(k, e);
      const limit = window.innerWidth <= 760 ? 6 : 14;
      if (cache.size > limit) { // forget the least recently used blocks (each is up to 16 MB decoded)
        const old = [...cache.entries()].sort((a, b) => a[1].t - b[1].t).slice(0, cache.size - limit);
        for (const [kk] of old) cache.delete(kk);
      }
    }
    e.t = performance.now();
    return e.p;
  }
  window.GroundLayer = L.GridLayer.extend({
    options: { tileSize: 256, minZoom: 3, maxZoom: 8, maxNativeZoom: 8, noWrap: true, keepBuffer: 2, zIndex: 2 },
    createTile(coords, done) {
      const ts = this.getTileSize().x, dpr = Math.min(2, window.devicePixelRatio || 1);
      const cv = document.createElement('canvas'), n = Math.round(ts * dpr);
      cv.width = cv.height = n; cv.style.width = cv.style.height = ts + 'px';
      const mpp = MPP0 / Math.pow(2, coords.z) * 256 / n;
      const X0 = coords.x * n * mpp, Y1 = SIZE - coords.y * n * mpp, X1 = X0 + n * mpp, Y0 = Y1 - n * mpp;
      const jobs = [];
      for (let c = Math.max(0, Math.floor(X0 / BLOCK)); c <= Math.min(NB - 1, Math.floor(X1 / BLOCK)); c++)
        for (let g = Math.max(0, Math.floor(Y0 / BLOCK)); g <= Math.min(NB - 1, Math.floor(Y1 / BLOCK)); g++)
          if (X1 > 0 && Y1 > 0 && X0 < SIZE && Y0 < SIZE) jobs.push(block(c, g).then(img => ({ c, g, img })));
      Promise.all(jobs).then(list => {
        const ctx = cv.getContext('2d');
        ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
        for (const { c, g, img } of list) {
          if (!img) continue;
          const bx0 = c * BLOCK, by0 = g * BLOCK, bx1 = bx0 + img.naturalWidth / PPM, by1 = by0 + img.naturalHeight / PPM;
          const ox0 = Math.max(X0, bx0), ox1 = Math.min(X1, bx1), oy0 = Math.max(Y0, by0), oy1 = Math.min(Y1, by1);
          if (ox1 <= ox0 || oy1 <= oy0) continue;
          // where a block edge falls inside the tile, stretch by half a pixel so neighbouring blocks leave no hairline
          const gx = bx1 < X1 ? 0.5 : 0, gy = by0 > Y0 ? 0.5 : 0;
          ctx.drawImage(img, (ox0 - bx0) * PPM, (by1 - oy1) * PPM, (ox1 - ox0) * PPM, (oy1 - oy0) * PPM,
            (ox0 - X0) / mpp, (Y1 - oy1) / mpp, (ox1 - ox0) / mpp + gx, (oy1 - oy0) / mpp + gy);
        }
        done(null, cv);
      });
      return cv;
    },
  });
})();

/* «Объём» — top-down view with real roofs: sprites rendered from the game models (tools/build_roofs.py),
   lit per instance (the sun stays in the same place whatever the building's yaw), extruded shadows, tree crowns.
   Data: window.ROOFS (data/roofs.js) + atlases data/roofs_rgba.webp (albedo + coverage), data/roofs_nrm.webp (normals).
   World: metres from the SW corner, x east, y north. Leaflet CRS.Simple, SIZE / 256 m per pixel at zoom 0 (Krynki 17, Novoinovka 16). */
(function () {
  let R;
  const SIZE = window.MAPCFG.size, MPP0 = SIZE / 256;
  const SUN_AZ = 315 * Math.PI / 180, SUN_ALT = 42 * Math.PI / 180;  // light from the north-west, shadows to the south-east
  const SH = 1 / Math.tan(SUN_ALT);
  const SHX = -Math.sin(SUN_AZ) * SH, SHY = Math.cos(SUN_AZ) * SH;   // shadow offset per metre of height (screen x, screen y)
  const CELL = 64, NC = Math.ceil(SIZE / CELL);
  const base = window.ROOFS_BASE || 'data/';
  // Local files have opaque origins in Chrome. Drawing is allowed, reading WebP pixels is not.
  const local = location.protocol === 'file:';

  async function unzip(b64) {
    const bin = window.decodeBytes(b64);
    const s = new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(s).arrayBuffer();
  }
  function img(src) {
    return new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error(src)); i.src = src; });
  }

  let ready = null;
  const D = {};
  function load() {
    if (ready) return ready;
    ready = (async () => {
      if (!window.ROOFS) await window.loadMapData('roofs');
      R = window.ROOFS;
      const [ib, tb, ia, na] = await Promise.all([unzip(R.inst), unzip(R.trees), img(base + 'roofs_rgba.webp'), local ? null : img(base + 'roofs_nrm.webp')]);
      R.inst = R.trees = null;
      D.atlas = ia; D.natlas = na;
      // objects: sprite, x*10, z*10, yaw*65536/360, scale*1000
      const u = new Uint16Array(ib), n = u.length / 5;
      D.obj = [];
      for (let i = 0; i < n; i++) {
        const s = R.spr[u[i * 5]], sc = u[i * 5 + 4] / 1000;
        const o = { s: u[i * 5], x: u[i * 5 + 1] / 10, y: u[i * 5 + 2] / 10, yaw: u[i * 5 + 3] / 65536 * 360, k: sc, ord: i };
        // bounding radius of the sprite around the model origin (+ shadow)
        const ox = s[4], oz = s[5], w = s[2] * s[7], h = s[3] * s[7];
        o.r = Math.max(Math.hypot(ox, oz), Math.hypot(ox + w, oz), Math.hypot(ox, oz - h), Math.hypot(ox + w, oz - h)) * sc + s[6] * sc * SH;
        D.obj.push(o);
      }
      // trees: x, z (dm) u16, type u8, scale*100 u8
      const dv = new DataView(tb), nt = tb.byteLength / 6;
      D.tx = new Float32Array(nt); D.ty = new Float32Array(nt); D.tt = new Uint8Array(nt); D.ts = new Float32Array(nt);
      for (let i = 0; i < nt; i++) {
        D.tx[i] = dv.getUint16(i * 6, true) / 10; D.ty[i] = dv.getUint16(i * 6 + 2, true) / 10;
        D.tt[i] = dv.getUint8(i * 6 + 4); D.ts[i] = dv.getUint8(i * 6 + 5) / 100;
      }
      // spatial grid
      D.gObj = Array.from({ length: NC * NC }, () => []);
      for (const o of D.obj) {
        const c0 = Math.max(0, Math.floor((o.x - o.r) / CELL)), c1 = Math.min(NC - 1, Math.floor((o.x + o.r) / CELL));
        const r0 = Math.max(0, Math.floor((o.y - o.r) / CELL)), r1 = Math.min(NC - 1, Math.floor((o.y + o.r) / CELL));
        for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) D.gObj[r * NC + c].push(o);
      }
      const cnt = new Uint32Array(NC * NC + 1);
      const cellOf = i => Math.min(NC - 1, Math.floor(D.ty[i] / CELL)) * NC + Math.min(NC - 1, Math.floor(D.tx[i] / CELL));
      for (let i = 0; i < nt; i++) cnt[cellOf(i) + 1]++;
      for (let i = 0; i < NC * NC; i++) cnt[i + 1] += cnt[i];
      D.tStart = cnt.slice(); D.tIdx = new Uint32Array(nt);
      const fill = cnt.slice();
      for (let i = 0; i < nt; i++) D.tIdx[fill[cellOf(i)]++] = i;
      D.crowns = R.ttypes.map((t, i) => crown(t[2], i));
    })().catch(error => {
      ready = null;
      throw error;
    });
    return ready;
  }

  // ---------- sprites: per-pixel lighting for a given yaw, cached ----------
  const pix = new Map(), lit = new Map(), sil = new Map();
  const GAM = Float32Array.from({ length: 256 }, (_, v) => Math.pow(v / 255, 0.85)); // lifts very dark debris a little
  function spritePixels(si) {
    let p = pix.get(si);
    if (p) return p;
    const s = R.spr[si], w = s[2], h = s[3];
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(D.atlas, s[0], s[1], w, h, 0, 0, w, h);
    const a = g.getImageData(0, 0, w, h).data;
    g.clearRect(0, 0, w, h);
    g.drawImage(D.natlas, s[0], s[1], w, h, 0, 0, w, h);
    const nm = g.getImageData(0, 0, w, h).data;
    p = { a, nm, w, h };
    pix.set(si, p);
    return p;
  }
  function litSprite(si, yaw) {
    const key = si * 400 + Math.round(((yaw % 360) + 360) % 360);
    let c = lit.get(key);
    if (c) return c;
    const p = spritePixels(si), w = p.w, h = p.h;
    const az = SUN_AZ - yaw * Math.PI / 180;
    const lx = Math.sin(az) * Math.cos(SUN_ALT), ly = Math.sin(SUN_ALT), lz = Math.cos(az) * Math.cos(SUN_ALT);
    c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d');
    const out = g.createImageData(w, h), o = out.data, a = p.a, nm = p.nm;
    // the terrain texture under it is brightened x1.45 at build time; objects get the same exposure (flat roof ~1.35)
    for (let i = 0; i < w * h * 4; i += 4) {
      if (!a[i + 3]) continue;
      const nx = nm[i] / 127.5 - 1, ny = nm[i + 1] / 127.5 - 1, nz = nm[i + 2] / 127.5 - 1;
      const d = Math.max(0, nx * lx + ny * ly + nz * lz);
      const k = 255 * (0.6 + 1.1 * d);
      o[i] = Math.min(255, GAM[a[i]] * k); o[i + 1] = Math.min(255, GAM[a[i + 1]] * k); o[i + 2] = Math.min(255, GAM[a[i + 2]] * k); o[i + 3] = a[i + 3];
    }
    g.putImageData(out, 0, 0);
    if (lit.size > 6000) lit.clear();
    lit.set(key, c);
    return c;
  }
  function silhouette(si) {
    let c = sil.get(si);
    if (c) return c;
    const s = R.spr[si];
    c = document.createElement('canvas'); c.width = s[2]; c.height = s[3];
    const g = c.getContext('2d');
    g.drawImage(D.atlas, s[0], s[1], s[2], s[3], 0, 0, s[2], s[3]);
    g.globalCompositeOperation = 'source-in'; g.fillStyle = '#000'; g.fillRect(0, 0, s[2], s[3]);
    sil.set(si, c);
    return c;
  }

  // ---------- trees ----------
  const TREE_COL = [[44, 66, 40], [88, 112, 56], [64, 92, 46], [78, 96, 52], [110, 98, 72]];
  function crown(ci, seed) {
    const S = 64, c = document.createElement('canvas'); c.width = c.height = S;
    const g = c.getContext('2d'), [r, gg, b] = TREE_COL[ci];
    let x = seed * 9301 + 49297;
    const rnd = () => { x = (x * 9301 + 49297) % 233280; return x / 233280; };
    // a few overlapping lumps, lit from the north-west
    const lumps = ci === 0 ? 5 : 7;
    for (let k = 0; k < lumps; k++) {
      const a = rnd() * Math.PI * 2, d = k ? 9 + rnd() * 10 : 0, rr = k ? 12 + rnd() * 6 : 22;
      const cx = S / 2 + Math.cos(a) * d, cy = S / 2 + Math.sin(a) * d;
      const gr = g.createRadialGradient(cx - rr * 0.35, cy - rr * 0.35, rr * 0.1, cx, cy, rr);
      gr.addColorStop(0, `rgb(${Math.min(255, r * 1.45)},${Math.min(255, gg * 1.4)},${Math.min(255, b * 1.35)})`);
      gr.addColorStop(0.7, `rgb(${r},${gg},${b})`);
      gr.addColorStop(1, `rgba(${r * 0.6},${gg * 0.6},${b * 0.6},0.0)`);
      g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, rr, 0, Math.PI * 2); g.fill();
    }
    return c;
  }

  // ---------- tile drawing ----------
  function drawTile(cv, coords, tsize) {
    const z = coords.z, mpp = MPP0 / Math.pow(2, z) * 256 / tsize;
    const X0 = coords.x * tsize * mpp, Y1 = SIZE - coords.y * tsize * mpp, X1 = X0 + tsize * mpp, Y0 = Y1 - tsize * mpp;
    const g = cv.getContext('2d');
    const sx = x => (x - X0) / mpp, sy = y => (Y1 - y) / mpp;
    if (X1 < 0 || Y1 < 0 || X0 > SIZE || Y0 > SIZE) return;
    // gather objects and trees around the tile (cell margin covers crowns and shadows)
    const c0 = Math.max(0, Math.floor(X0 / CELL) - 1), c1 = Math.min(NC - 1, Math.floor(X1 / CELL) + 1);
    const r0 = Math.max(0, Math.floor(Y0 / CELL) - 1), r1 = Math.min(NC - 1, Math.floor(Y1 / CELL) + 1);
    const seen = new Set(), objs = [];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) for (const o of D.gObj[r * NC + c]) {
      if (seen.has(o)) continue; seen.add(o);
      if (o.x + o.r < X0 || o.x - o.r > X1 || o.y + o.r < Y0 || o.y - o.r > Y1) continue;
      objs.push(o);
    }
    objs.sort((a, b) => a.ord - b.ord);
    const tiny = 0.6 / mpp; // px per 0.6 m
    // shadows into a separate canvas, then one translucent pass (no double-dark overlaps)
    const shc = document.createElement('canvas'); shc.width = shc.height = tsize;
    const sg = shc.getContext('2d');
    for (const o of objs) {
      const s = R.spr[o.s], hm = s[6] * o.k;
      if (hm < 0.3) continue;
      const len = hm / mpp;
      const steps = Math.min(28, Math.max(1, Math.ceil(len * SH / 1.5)));
      const si = silhouette(o.s);
      for (let k = 1; k <= steps; k++) {
        const f = k / steps * len;
        setXf(sg, o, s, mpp, sx(o.x) + SHX * f, sy(o.y) + SHY * f);
        sg.drawImage(si, 0, 0);
      }
    }
    sg.setTransform(1, 0, 0, 1, 0, 0);
    const treeOn = R.nt && mpp < 6;
    if (treeOn) {
      sg.fillStyle = '#000';
      forTrees(c0, c1, r0, r1, X0, X1, Y0, Y1, (x, y, t, sc) => {
        const T = R.ttypes[t];
        if (T[2] === 4) return;
        // the crown sits high: its shadow is the crown disc pushed away by about a third of the tree height
        const rr = T[0] * sc / mpp * 0.95, h = Math.min(T[1] * 0.35, T[0] * 2.2) * sc / mpp;
        if (rr < 0.4) return;
        sg.beginPath(); sg.arc(sx(x) + SHX * h, sy(y) + SHY * h, rr, 0, Math.PI * 2); sg.fill();
      });
    }
    g.globalAlpha = 0.38; g.drawImage(shc, 0, 0); g.globalAlpha = 1;
    // buildings and props
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    for (const o of objs) {
      const s = R.spr[o.s];
      if (Math.max(s[2], s[3]) * s[7] * o.k < 0.6 * mpp) continue;
      setXf(g, o, s, mpp, sx(o.x), sy(o.y));
      if (local) g.drawImage(D.atlas, s[0], s[1], s[2], s[3], 0, 0, s[2], s[3]);
      else g.drawImage(litSprite(o.s, o.yaw), 0, 0);
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    // trees
    if (R.nt) {
      if (!treeOn) {
        g.fillStyle = 'rgb(58,84,48)';
        forTrees(c0, c1, r0, r1, X0, X1, Y0, Y1, (x, y, t, sc) => { const rr = Math.max(0.7, R.ttypes[t][0] * sc / mpp); g.fillRect(sx(x) - rr, sy(y) - rr, rr * 2, rr * 2); });
      } else {
        forTrees(c0, c1, r0, r1, X0, X1, Y0, Y1, (x, y, t, sc) => {
          const T = R.ttypes[t];
          if (T[2] === 4) return; // stumps, fallen and dead trees: no crown
          const rr = T[0] * sc / mpp;
          if (rr < 0.4) return;
          g.drawImage(D.crowns[t], sx(x) - rr * 1.05, sy(y) - rr * 1.05, rr * 2.1, rr * 2.1);
        });
      }
    }
  }
  function setXf(g, o, s, mpp, px, py) {
    const res = s[7], th = o.yaw * Math.PI / 180, cs = Math.cos(th), sn = Math.sin(th), k = o.k / mpp;
    const ox = s[4], oz = s[5];
    g.setTransform(k * res * cs, k * res * sn, -k * res * sn, k * res * cs, px + k * (ox * cs + oz * sn), py + k * (ox * sn - oz * cs));
  }
  function forTrees(c0, c1, r0, r1, X0, X1, Y0, Y1, fn) {
    const m = 12;
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const cell = r * NC + c;
      for (let j = D.tStart[cell]; j < D.tStart[cell + 1]; j++) {
        const i = D.tIdx[j], x = D.tx[i], y = D.ty[i];
        if (x < X0 - m || x > X1 + m || y < Y0 - m || y > Y1 + m) continue;
        fn(x, y, D.tt[i], D.ts[i]);
      }
    }
  }

  window.VolLayer = L.GridLayer.extend({
    options: { tileSize: 256, minZoom: -2, maxZoom: 8, maxNativeZoom: 8, noWrap: true, updateWhenZooming: false, keepBuffer: 2, zIndex: 3 },
    createTile(coords, done) {
      const ts = this.getTileSize().x, dpr = Math.min(2, window.devicePixelRatio || 1);
      const cv = document.createElement('canvas');
      cv.width = cv.height = Math.round(ts * dpr);
      cv.style.width = cv.style.height = ts + 'px';
      load().then(() => {
        setTimeout(() => {
          try { if (cv.isConnected) drawTile(cv, coords, cv.width); } catch (e) { console.error(e); }
          done(null, cv);
        }, 0);
      }).catch(e => { console.error('roofs', e); done(null, cv); });
      return cv;
    },
  });
})();
