'use strict';
/* M252 Krynki — 2D map + firing solutions for a list of targets. World coords: metres from SW corner, x east, y north.
   Ballistics (T, parseGrid, interp, solve, azMils, corrVector) live in ballistics.js (copied from m252-krynki.html). */
const MC = window.MAPCFG, NOVY = MC.id === 'novy';  // chosen map (maps.js): Krynki or Novoinovka
const SIZE = MC.size, MPP0 = SIZE / 256;        // map edge in metres, metres per pixel at zoom 0
const $ = id => document.getElementById(id);
const LL = (x, y) => L.latLng(y, x);
const XY = ll => ({ x: ll.lng, y: ll.lat });
const BOUNDS = L.latLngBounds(LL(0, 0), LL(SIZE, SIZE));
const CRS = L.extend({}, L.CRS.Simple, { transformation: new L.Transformation(1 / MPP0, 0, -1 / MPP0, 256) });
// tile pyramid: local build = 256px z0..5; the published artifact uses 512px tiles (window.TILESET)
const TS = window.TILESET || { url: MC.base + 'tiles/{l}/{z}/{x}/{y}.jpg', size: 256, zoomOffset: 0, minNative: 0, maxNative: 5 };
const KEY = MC.key;
const touch = matchMedia('(pointer: coarse)').matches;
// what follows the player across devices (artifact db); the rest (view, layers, panels) stays per browser
const SYNC_KEYS = ['weapon', 'gun', 'm', 'mAlt', 'mLock', 'targets', 'sel', 'shell', 'ring', 'tbl', 'user', 'ren', 'traj'];

// ---------- state ----------
const S = { weapon: 'M252', gun: {}, m: null, mAlt: '', mLock: false, targets: [], sel: null, shell: 'HE', ring: 'auto', tbl: 'wiu', layer: 'map', traj: 'hi',
  rings: true, places: true, hex: true, all: false, grid: true, roads: false, pos: false, view: null, user: [], ren: {}, panClosed: false, layClosed: true, updated: 0 };
if (window.innerWidth <= 760) S.panClosed = true; // phone: sheet starts folded to the solution
try { Object.assign(S, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) {}
const newId = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const mkTarget = (x, y, alt) => ({ id: newId(), x: +x, y: +y, x0: +x, y0: +y, alt: alt == null ? '' : String(alt) });
if (S.t && !(S.targets && S.targets.length)) { const t = mkTarget(S.t.x, S.t.y, S.tAlt); if (S.t0) { t.x0 = S.t0.x; t.y0 = S.t0.y; } S.targets = [t]; S.sel = t.id; } // older single-target save
delete S.t; delete S.t0; delete S.tAlt; delete S.arm;
// weapons: each keeps its own position, lock, shell and charge; targets are shared
const WEAPONS = {
  M252: { title: 'Миномёт M252', kind: 'Миномёт', pin: 'M', shells: [['HE', 'HE'], ['SMOKE', 'Smoke'], ['ILLUM', 'Illum']], charges: true },
  D30: { title: 'Гаубица Д-30', kind: 'Гаубица', pin: 'Д', shells: [['OF', 'ОФ']], charges: false },
  DOZHDIK: { title: 'Дождик', kind: 'Орудие', pin: 'Дж', shells: [['TABLE', 'Лист']], charges: false, tableOnly: true },
};
const GUN_KEYS = ['m', 'mAlt', 'mLock', 'shell', 'ring'];
if (!WEAPONS[S.weapon]) S.weapon = 'M252';
if (!S.gun || typeof S.gun !== 'object') S.gun = {};
const W = () => WEAPONS[S.weapon] || WEAPONS.M252;
if (!W().shells.some(x => x[0] === S.shell)) S.shell = W().shells[0][0];
if (!Array.isArray(S.targets)) S.targets = [];
// URL hash for tests / local sharing: #m=x,y[,h]&t=x,y[,h];x,y[,h]&shell=HE&layer=map&z=2&c=x,y
try {
  const H = Object.fromEntries(location.hash.slice(1).split('&').filter(s => s.includes('=')).map(kv => kv.split('=').map(decodeURIComponent)));
  if (H.m) { const v = H.m.split(',').map(Number); S.m = { x: v[0], y: v[1] }; S.mAlt = v.length > 2 ? String(v[2]) : ''; S.mLock = false; }
  if (H.t) { S.targets = H.t.split(';').map(s => { const v = s.split(',').map(Number); return mkTarget(v[0], v[1], v.length > 2 ? v[2] : ''); }); S.sel = S.targets[0].id; }
  if (H.shell && W().shells.some(x => x[0] === H.shell)) S.shell = H.shell;
  if (H.layer) S.layer = H.layer;
  if (H.z) { const c = (H.c || SIZE / 2 + ',' + SIZE / 2).split(',').map(Number); S.view = { c: { lat: c[1], lng: c[0] }, z: +H.z }; }
} catch (e) {}
if (!S.targets.some(t => t.id === S.sel)) S.sel = S.targets.length ? S.targets[S.targets.length - 1].id : null;
let fitted = false, arm = null, dragId = null;
const pickSync = () => { const o = {}; for (const k of SYNC_KEYS) o[k] = S[k] === undefined ? null : S[k]; return o; };
let lastJ = JSON.stringify(pickSync());
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(Object.assign({}, S, { view: fitted ? { c: map.getCenter(), z: map.getZoom() } : S.view }))); } catch (e) {}
}
function commit() { // data changed by the user: store locally, then (if signed in) in the account
  const j = JSON.stringify(pickSync());
  if (j !== lastJ) { lastJ = j; S.updated = Date.now(); scheduleSync(); }
  save();
}

// ---------- formatting ----------
const pad = (v, w) => (v < 0 ? '-' : '') + String(Math.floor(Math.abs(v))).padStart(w, '0');
const g4 = p => pad(p.x / 10, 4) + ' ' + pad(p.y / 10, 4);
const fmtH = h => h == null ? '—' : (Math.round(h * 10) / 10).toFixed(1);
const inMap = p => p.x >= 0 && p.y >= 0 && p.x <= SIZE && p.y <= SIZE;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sgn = v => (Math.round(v) > 0 ? '+' : Math.round(v) < 0 ? '−' : '') + Math.abs(Math.round(v));
// The new sheet does not identify its mil circle; use compass degrees for its azimuth.
const azDegrees = az => (Math.round(az / 6400 * 3600) / 10 % 360).toFixed(1);
const fmtAz = az => W().tableOnly ? azDegrees(az) + '°' : Math.round(az);
const fmtEl = b => (b.heightApprox ? '≈' : '') + b.el;

// ---------- heightmap (gzip(int16 row deltas) in heightmap.js) ----------
let HM = null;
async function loadHM() {
  const m = window.HM_META;
  const bin = window.decodeBytes(window.HM_B64);
  const stream = new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'));
  const d = new Int16Array(await new Response(stream).arrayBuffer());
  const out = new Uint16Array(d.buffer); // overwrite each decoded delta after reading it
  for (let r = 0; r < m.h; r++) { let acc = 0; const o = r * m.w; for (let c = 0; c < m.w; c++) { acc += d[o + c]; out[o + c] = acc; } }
  HM = out; window.HM_B64 = null;
}
function heightAt(p) {
  const m = window.HM_META;
  if (!HM || !p || !inMap(p)) return null;
  const gx = p.x / m.cell, gy = p.y / m.cell;
  const c0 = Math.min(Math.floor(gx), m.w - 2), r0 = Math.min(Math.floor(gy), m.h - 2), fx = gx - c0, fy = gy - r0, W = m.w;
  const raw = HM[r0 * W + c0] * (1 - fx) * (1 - fy) + HM[r0 * W + c0 + 1] * fx * (1 - fy) + HM[(r0 + 1) * W + c0] * (1 - fx) * fy + HM[(r0 + 1) * W + c0 + 1] * fx * fy;
  return raw * m.scale + m.offset;
}
function altOf(p, ov) { // {v, auto, src}
  const auto = heightAt(p);
  if (ov !== '' && ov != null && !isNaN(+ov)) return { v: +ov, auto, src: 'вручную' };
  return { v: auto == null ? 0 : auto, auto, src: auto == null ? 'нет' : 'карта' };
}

// ---------- map ----------
const map = L.map('map', { crs: CRS, minZoom: -2, maxZoom: 8, zoomSnap: 0.25, zoomDelta: 0.5, wheelPxPerZoomLevel: 110,
  zoomControl: false, attributionControl: false, doubleClickZoom: false, boxZoom: false });
const TL = {};
const tiles = n => L.tileLayer(TS.url.replace('{l}', n), { tileSize: TS.size, zoomOffset: TS.zoomOffset, minNativeZoom: TS.minNative, maxNativeZoom: TS.maxNative,
  minZoom: -2, maxZoom: 8, noWrap: true, bounds: BOUNDS, keepBuffer: 3 });
// two views: «Карта» (the in-game map, red zones drawn in it) and «Объём» (terrain texture + full-resolution ground,
// buildings with real roofs, shadows and trees from the game models — vol.js) with the red zones as vectors on top
TL.map = tiles('map');
const ground = () => window.GroundLayer && MC.ground ? [new window.GroundLayer({ bounds: BOUNDS })] : [];
TL.vol = L.layerGroup([tiles('sat'), ...ground(), ...(window.VolLayer ? [new window.VolLayer({ bounds: BOUNDS })] : [])]);
function setLayer(n) {
  if (n === 'sat' || n === 'relief') n = n === 'sat' ? 'vol' : 'map'; // views removed in v14
  if (!Object.hasOwn(TL, n)) n = 'map';
  if (map.hasLayer(TL[n])) return;
  for (const k in TL) if (map.hasLayer(TL[k])) map.removeLayer(TL[k]);
  TL[n].addTo(map); S.layer = n;
  document.querySelectorAll('#layers button').forEach(b => b.classList.toggle('on', b.dataset.l === n));
  save();
}
L.rectangle(BOUNDS, { color: '#000', weight: 2, fill: false, interactive: false }).addTo(map);

// ---------- red zones of the mains (WIU_Core): safe zone frame, 200 m approach (hatched), 400 m artillery standoff (dashed) ----------
// Frames measured on the map texture (centres of its 11 m red lines). Rules from WIU_Core Scripts/Game/Approach/WIU_ApproachZones.c:
// the enemy cannot spawn or build in the approach; artillery, mortars and drones do no damage while the shooter is within 400 m of a zone.
// Map 0.1.41 (Dec 2026): frames moved — SW x<=454 y<=952 (was 655/999), NE x>=3761 y>=3871 (was 3297/3649).
// WIU #2 Hardcore has neither the approach nor the 400 m rule (WIU_Hardcore Scripts/Game/Hardcore/WIU_HexNoApproach.c): no zones on Novoinovka.
const ZONES = NOVY ? [] : [{ x0: -1e5, y0: -1e5, x1: 454, y1: 952 }, { x0: 3761, y0: 3871, x1: 1e5, y1: 1e5 }];
const APPROACH = 200, STANDOFF = 400;
const zoneDist = p => Math.min(...ZONES.map(z => Math.hypot(Math.max(z.x0 - p.x, 0, p.x - z.x1), Math.max(z.y0 - p.y, 0, p.y - z.y1))));
const zoneSvg = L.svg({ padding: 0.5 });
function zoneLayer() {
  const g = L.layerGroup(), opt = { renderer: zoneSvg, interactive: false };
  for (const z of ZONES) {
    // the zone's corner that faces the map; its other edges run off the map
    const cx = z.x1 < SIZE ? z.x1 : z.x0, cy = z.y1 < SIZE ? z.y1 : z.y0, sx = z.x1 < SIZE ? 1 : -1, sy = z.y1 < SIZE ? 1 : -1;
    const xe = sx > 0 ? 0 : SIZE, ye = sy > 0 ? 0 : SIZE;
    const off = d => {
      const pts = [LL(xe, cy + sy * d), LL(cx, cy + sy * d)], a0 = Math.atan2(sy, 0), da = ((Math.atan2(0, sx) - a0) * 180 / Math.PI + 540) % 360 - 180;
      for (let k = 1; k < 12; k++) { const a = a0 + da * Math.PI / 180 * k / 12; pts.push(LL(cx + d * Math.cos(a), cy + d * Math.sin(a))); }
      return pts.concat([LL(cx + sx * d, cy), LL(cx + sx * d, ye)]);
    };
    const frame = [LL(xe, cy), LL(cx, cy), LL(cx, ye)];
    L.polygon([off(APPROACH).concat(frame.slice().reverse())], Object.assign({ stroke: false, fillColor: 'url(#wiuHatch)', fillOpacity: 1 }, opt)).addTo(g);
    L.polyline(off(APPROACH), Object.assign({ color: '#ff2a1a', weight: 1, opacity: .55 }, opt)).addTo(g);
    L.polyline(off(STANDOFF), Object.assign({ color: '#ff2a1a', weight: 1.5, opacity: .85, dashArray: '9 7' }, opt)).addTo(g);
    L.polyline(frame, Object.assign({ color: '#ff1a1a', weight: 4.5, opacity: .95 }, opt)).addTo(g); // wide enough to show around the 1 km grid line at y 1000
  }
  g.on('add', () => setTimeout(() => {
    const svg = zoneSvg._container; if (!svg || svg.querySelector('#wiuHatch')) return;
    const ns = 'http://www.w3.org/2000/svg', defs = document.createElementNS(ns, 'defs'), p = document.createElementNS(ns, 'pattern'), ln = document.createElementNS(ns, 'line');
    p.setAttribute('id', 'wiuHatch'); p.setAttribute('patternUnits', 'userSpaceOnUse'); p.setAttribute('width', '9'); p.setAttribute('height', '9'); p.setAttribute('patternTransform', 'rotate(45)');
    ln.setAttribute('x1', '0'); ln.setAttribute('y1', '0'); ln.setAttribute('x2', '0'); ln.setAttribute('y2', '9'); ln.setAttribute('stroke', '#ff2a1a'); ln.setAttribute('stroke-width', '2.5'); ln.setAttribute('stroke-opacity', '.55');
    p.appendChild(ln); defs.appendChild(p); svg.insertBefore(defs, svg.firstChild);
  }));
  return g;
}
TL.vol.addLayer(zoneLayer());
// ---------- «Соты» (WIU #2 Hardcore): 36 hexes, capture circles of 100 m; who holds a zone changes every match and is not drawn ----------
const CAPTURE = 100;
const hexLayer = L.layerGroup();
function drawHex() {
  hexLayer.clearLayers();
  const H = window.HEX;
  if (!H || !S.hex) { map.removeLayer(hexLayer); return; }
  const R = H.w / Math.sqrt(3), opt = { interactive: false };
  for (const pass of [0, 1]) for (const c of H.cells) { // key zones last, so their outline stays on top
    if (!!c.key !== !!pass) continue;
    const pts = [0, 1, 2, 3, 4, 5].map(k => { const a = (30 + 60 * k) * Math.PI / 180; return LL(c.cx + R * Math.cos(a), c.cy + R * Math.sin(a)); });
    L.polygon(pts, Object.assign(c.key ? { color: '#ffd24a', weight: 2.5, opacity: .9, fillColor: '#ffd24a', fillOpacity: .07 }
      : { color: '#ffffff', weight: 1.25, opacity: .5, fill: !!c.mob, fillColor: '#ff2a1a', fillOpacity: .12 }, opt)).addTo(hexLayer);
    if (!c.mob) L.circle(LL(c.x, c.y), Object.assign({ radius: CAPTURE, color: '#ffd24a', weight: 1.5, opacity: .8, dashArray: '5 5', fillColor: '#ffd24a', fillOpacity: .05 }, opt)).addTo(hexLayer);
  }
  hexLayer.addTo(map);
}
function initialView() {
  if (fitted || !map.getSize().x || !map.getSize().y) return;
  fitted = true;
  const wide = window.innerWidth > 760;
  if (S.view && S.view.c && S.view.z > -2) map.setView(S.view.c, S.view.z, { animate: false });
  else map.fitBounds(BOUNDS, { paddingTopLeft: [20, 70], paddingBottomRight: [wide ? 390 : 20, wide ? 20 : Math.round(window.innerHeight * 0.3)], animate: false });
}
map.setView(LL(SIZE / 2, SIZE / 2), 0, { animate: false });
initialView();
new ResizeObserver(() => { map.invalidateSize(); initialView(); drawGrid(); }).observe($('map'));
setLayer(S.layer);

// ---------- grid overlay: 100 m lines, labels like the in-game map (1 km '01', 100 m '012') ----------
const gc = $('grid'), gctx = gc.getContext('2d');
function drawGrid() {
  const sz = map.getSize(), dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.round(sz.x * dpr), h = Math.round(sz.y * dpr);
  if (gc.width !== w || gc.height !== h) { gc.width = w; gc.height = h; gc.style.width = sz.x + 'px'; gc.style.height = sz.y + 'px'; }
  const c = gctx; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, sz.x, sz.y);
  $('map').dataset.z = Math.floor(map.getZoom());
  $('map').classList.toggle('overview', NOVY && map.getZoom() < 2);
  if (!S.grid || !sz.x) return;
  const b = map.getBounds(), mpp = (b.getEast() - b.getWest()) / sz.x, px100 = 100 / mpp;
  const toPx = (x, y) => map.latLngToContainerPoint(LL(x, y));
  const x0 = Math.max(0, b.getWest()), x1 = Math.min(SIZE, b.getEast()), y0 = Math.max(0, b.getSouth()), y1 = Math.min(SIZE, b.getNorth());
  if (x1 <= x0 || y1 <= y0) return;
  const lines = (step, style, width) => {
    c.strokeStyle = style; c.lineWidth = width; c.beginPath();
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) { const a = toPx(x, y0), q = toPx(x, y1); c.moveTo(Math.round(a.x) + .5, a.y); c.lineTo(Math.round(q.x) + .5, q.y); }
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) { const a = toPx(x0, y), q = toPx(x1, y); c.moveTo(a.x, Math.round(a.y) + .5); c.lineTo(q.x, Math.round(a.y) + .5); }
    c.stroke();
  };
  if (px100 >= 300) lines(10, 'rgba(255,255,255,.10)', 1);
  if (px100 >= 16) { lines(100, 'rgba(0,0,0,.22)', 2); lines(100, 'rgba(255,255,255,.28)', 1); }
  else if (px100 >= 8) lines(100, 'rgba(255,255,255,.12)', 1);
  lines(1000, 'rgba(0,0,0,.45)', 2.5); lines(1000, 'rgba(255,255,255,.7)', 1);
  const ls = px100 >= 40 ? 100 : 1000;
  const lab = v => ls >= 1000 ? pad(v / 1000, 2) : pad(v / 100, 3);
  c.font = '600 11px "IBM Plex Mono",ui-monospace,Menlo,monospace'; c.lineJoin = 'round'; c.textAlign = 'left';
  const txt = (t, x, y) => { c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,.8)'; c.strokeText(t, x, y); c.fillStyle = 'rgba(255,255,255,.92)'; c.fillText(t, x, y); };
  const top = Math.max(toPx(0, SIZE).y, 64) + 12, left = Math.max(toPx(0, 0).x, 0) + 4, bottom = Math.min(toPx(0, 0).y, sz.y) - 5;
  for (let x = Math.ceil(x0 / ls) * ls; x <= x1; x += ls) { const p = toPx(x, 0); if (p.x > 24 && p.x < sz.x - 30) { txt(lab(x), p.x + 3, top); txt(lab(x), p.x + 3, bottom); } }
  for (let y = Math.ceil(y0 / ls) * ls; y <= y1; y += ls) { const p = toPx(0, y); if (p.y > top + 8 && p.y < sz.y - 20) txt(lab(y), left, p.y - 4); }
}
let gridFrame = 0;
map.on('move zoom resize viewreset', () => {
  if (!gridFrame) gridFrame = requestAnimationFrame(() => { gridFrame = 0; drawGrid(); });
});

// ---------- overlays ----------
const mIcon = () => L.divIcon({ className: 'pinwrap', html: `<span class="pin m${S.mLock ? ' locked' : ''}">${W().pin}${S.mLock ? ' ▪' : ''}</span>`, iconSize: [0, 0] });
const tIcon = (n, sel) => L.divIcon({ className: 'pinwrap', html: `<span class="pin t ${sel ? 'sel' : 'dim'}">${n}</span>`, iconSize: [0, 0] });
let mMk = null, mKey = '';
const tMk = new Map(); // target id -> {m: marker, key}
const line = L.polyline([], { color: '#ffffff', weight: 2, opacity: .85, interactive: false }).addTo(map);
const sideLines = L.layerGroup().addTo(map);
const ringLayer = L.layerGroup().addTo(map);
const dispCircle = L.circle(LL(0, 0), { radius: 1, color: '#ef5b4c', weight: 1.5, fillOpacity: .12, interactive: false });
const roadLayer = L.layerGroup((window.ROADS || []).map(r => L.polyline(r.map(p => LL(p[0], p[1])), { color: '#fff3c4', weight: 3, opacity: .55, interactive: false })));
function drawRoads() { if (S.roads) roadLayer.addTo(map); else map.removeLayer(roadLayer); }

function syncMortarMarker() {
  if (!S.m) { if (mMk) map.removeLayer(mMk); mMk = null; return; }
  if (!mMk) {
    mMk = L.marker(LL(S.m.x, S.m.y), { icon: mIcon(), draggable: true, autoPan: true, zIndexOffset: 900, keyboard: false }).addTo(map);
    mMk.on('drag', e => { if (S.mLock) return; S.m = XY(e.target.getLatLng()); update(false); });
    mMk.on('dragend', () => update());
    mKey = '';
  } else mMk.setLatLng(LL(S.m.x, S.m.y));
  const key = (S.mLock ? 'L' : 'U') + S.weapon;
  if (key !== mKey) { mMk.setIcon(mIcon()); mKey = key; if (S.mLock) mMk.dragging.disable(); else mMk.dragging.enable(); }
}
function syncTargetMarkers() {
  const alive = new Set();
  S.targets.forEach((t, i) => {
    alive.add(t.id);
    const sel = t.id === S.sel, key = (i + 1) + (sel ? 's' : '');
    let e = tMk.get(t.id);
    if (!e) {
      const m = L.marker(LL(t.x, t.y), { icon: tIcon(i + 1, sel), draggable: true, autoPan: true, zIndexOffset: sel ? 1000 : 800, keyboard: false }).addTo(map);
      const id = t.id;
      m.on('dragstart', () => { dragId = id; if (S.sel !== id) { S.sel = id; update(false); } });
      m.on('drag', ev => { const tt = S.targets.find(x => x.id === id); if (!tt) return; const p = XY(ev.target.getLatLng()); tt.x = tt.x0 = p.x; tt.y = tt.y0 = p.y; update(false); });
      m.on('dragend', () => { dragId = null; update(); });
      m.on('click', () => { if (S.sel !== id) { S.sel = id; update(); } });
      e = { m, key }; tMk.set(t.id, e);
    } else {
      if (dragId !== t.id) e.m.setLatLng(LL(t.x, t.y));
      if (e.key !== key && dragId !== t.id) { e.m.setIcon(tIcon(i + 1, sel)); e.m.setZIndexOffset(sel ? 1000 : 800); e.key = key; }
    }
  });
  for (const [id, e] of tMk) if (!alive.has(id)) { map.removeLayer(e.m); tMk.delete(id); }
}

// ---------- targets & mortar ----------
const selT = () => S.targets.find(t => t.id === S.sel) || null;
const panTo = p => { if (!map.getBounds().pad(-0.15).contains(LL(p.x, p.y))) map.panTo(LL(p.x, p.y)); };
function note(text) { $('msg').textContent = text; }
function addTarget(p, pan) { const t = mkTarget(p.x, p.y); S.targets.push(t); S.sel = t.id; update(); if (pan) panTo(p); }
function removeTarget(id) {
  const i = S.targets.findIndex(t => t.id === id); if (i < 0) return;
  S.targets.splice(i, 1);
  if (S.sel === id) S.sel = (S.targets[i] || S.targets[i - 1] || {}).id || null;
  update();
}
function selectStep(d) { if (!S.targets.length) return; const i = S.targets.findIndex(t => t.id === S.sel); const t = S.targets[(i + d + S.targets.length) % S.targets.length]; S.sel = t.id; update(); panTo(t); }
function setMortar(p, pan) {
  if (S.mLock) { note(W().kind + ' закреплён' + (S.weapon === 'D30' ? 'а' : '') + ' — сними замок, чтобы переставить (L).'); return; }
  S.m = { x: +p.x, y: +p.y }; update(); if (pan) panTo(S.m);
}
function setLock(v) { S.mLock = !!v; setArm(null); update(); }
function setWeapon(w) {
  if (!WEAPONS[w] || w === S.weapon) return;
  S.gun[S.weapon] = Object.fromEntries(GUN_KEYS.map(k => [k, S[k]]));
  const g = S.gun[w] || {};
  S.weapon = w; S.m = g.m || null; S.mAlt = g.mAlt || ''; S.mLock = !!g.mLock;
  S.shell = g.shell && W().shells.some(x => x[0] === g.shell) ? g.shell : W().shells[0][0];
  S.ring = W().charges ? (g.ring || 'auto') : 'auto';
  setArm(null); buildWeaponUI(); renderTable(); update();
}
function buildWeaponUI() {
  const w = W();
  setSeg('weaponSeg', S.weapon);
  $('panTitle').textContent = w.title;
  $('gunCap').innerHTML = `${w.kind} · <b>${w.pin}</b>`;
  $('mLock').title = 'Закрепить: ' + w.kind.toLowerCase() + ' не сдвинется (L)';
  $('shellSeg').innerHTML = w.shells.map(([v, n]) => `<button data-v="${v}">${n}</button>`).join('');
  setSeg('shellSeg', S.shell); setSeg('ringSeg', S.ring);
  $('ringBox').hidden = !w.charges;
  $('trajBox').hidden = !LOW(); setSeg('trajSeg', S.traj === 'lo' ? 'lo' : 'hi');
  $('oRingBox').hidden = !w.charges; $('shellBox').hidden = w.shells.length < 2;
  $('ringsCap').textContent = w.charges ? 'Заряды' : w.tableOnly ? 'По таблице' : 'Траектория';
  $('chkHint').textContent = w.tableOnly ? 'Дальность по исходному углу для равных высот. Поправка на высоту показана в основном результате.' : 'Тот же заряд и угол в игре — стрелка «Дальность» в прицеле должна показать эту дальность (±30 м).';
}
function setArm(w) { arm = w; $('bPlaceM').classList.toggle('armed', w === 'm'); map.getContainer().style.cursor = w === 'm' ? 'cell' : ''; }

// ---------- solutions ----------
// M252: only the WIU server table (Adult Mortars mod, data/wiu_table.js); the vanilla T stays in ballistics.js untouched, unused
const TBL = () => S.weapon === 'DOZHDIK' ? window.DOZHDIK_T : S.weapon === 'D30' ? window.D30_T : (window.T_WIU || T);
const shellTable = () => TBL()[S.shell] || null;
const verified = ring => ((window.T_WIU_VERIFIED || {})[S.shell] || []).includes(String(ring));
const TBL_NOTE = {
  dozhdik: 'Дождик: 19 строк с фото игровой таблицы, 1600–5200 м; средняя дисперсия 100 м. Между строками — линейная интерполяция. Высоты берутся с карты или вводятся вручную. Поправка ≈ по углу падения θc: эквивалентная дальность = дальность + Δh / tan(θc). Это приближение, в игре не проверено; при большом перепаде высот точность снижается. Полёт указан для равных высот, ветер не учтён. Угол — в тысячных листа, азимут — в градусах. За пределами листа данных нет.',
  wiu: 'На сервере стоит мод Adult Mortars: мины летят почти вдвое дальше. HE на 4 кольцах сверено с книжкой и прицелом в игре; заряды 0–3 (с ≈) расходятся с таблицами мода, местами на сотни тысячных, поэтому «Авто» берёт 4-й везде, где он достаёт.',
  d30: 'Лист стрельбы Д-30 из игры, один в один: ОФ, две страницы — 900–2700 и 2800–4700 м (+ край 4748 м на 45°), средняя дисперсия 60 м.',
  d30lo: 'Настильная (ниже 45°) — расчёт по параметрам снаряда из мода: 240 м/с, сопротивление 0,0008, 15 кг. Та же физика совпадает с замером навесной стрельбы в среднем до 3 м. Первый выстрел — пристрелочный.' };
// Д-30 can also fire below 45° (barrel −5…85°): flat trajectory from the shell's physics (d30.js)
const LOW = () => S.weapon === 'D30' && !!window.D30X;
const isLo = () => LOW() && S.traj === 'lo';
function solveFor(t) {
  if (!S.m || !t) return null;
  const dx = t.x - S.m.x, dy = t.y - S.m.y, R = Math.hypot(dx, dy), az = azMils(dx, dy);
  const targetAlt = altOf(t, t.alt), gunAlt = altOf(S.m, S.mAlt), dh = targetAlt.v - gunAlt.v;
  if (S.weapon === 'DOZHDIK') {
    const heightKnown = targetAlt.src !== 'нет' && gunAlt.src !== 'нет';
    return Object.assign({ R, az, dh, heightKnown }, window.solveDozhdik(R, heightKnown ? dh : NaN));
  }
  if (!shellTable()) return { R, az, dh, out: [], best: null, msg: 'Для Illum на сервере WIU таблицы пока нет — сверяйся с подсказкой дальности в прицеле.' };
  const r = Object.assign({ R, az, dh }, solve(R, dh, S.shell, S.ring, TBL()));
  if (S.weapon === 'M252' && r.best && !verified(r.best.ring)) { // charges 0-3 do not match the mod's own tables: take a verified one if it reaches
    const v = S.ring === 'auto' && r.out.find(o => o.ok && verified(o.ring) && o.el <= 1540);
    if (v) r.best = v;
    else if (S.shell === 'HE' || S.shell === 'SMOKE') r.msg = [r.msg, 'Заряд ' + r.best.ring + '≈ неточный: угол может сильно врать, проверь по таблице в игре.'].filter(Boolean).join(' ');
  }
  if (LOW()) {
    r.lo = window.D30X.lowSolve(R, dh); r.hi = r.best;
    if (isLo()) { r.best = r.lo.err ? null : { el: r.lo.el, ring: 'lo', tof: r.lo.tof, disp: Math.max(1, Math.round(r.lo.dR || 0)) }; r.msg = r.lo.err ? r.lo.msg : ''; }
  }
  return r;
}
// Position metadata is shared by both weapons. Load it only once a point or the layer is used.
let terrainState = 'idle';
function ensureTerrain() {
  if (terrainState !== 'idle' || !(S.pos || S.m || LOW())) return;
  terrainState = 'loading';
  (async () => {
    if (!window.DSM) await window.loadMapData('d30');
    if (!window.DSM || !window.D30POS) throw new Error('Missing map data');
    await window.D30X.load();
    terrainState = 'ready';
  })().catch(err => {
    terrainState = 'error';
    console.warn('d30 data', err);
    $('showPos').disabled = true;
    $('showPos').closest('label').append(' · ошибка загрузки');
  }).then(() => { drawPos(); update(false); });
}
let cur = null;
function update(persist = true) {
  ensureTerrain();
  syncMortarMarker(); syncTargetMarkers();
  // mortar block
  const ma = altOf(S.m, S.mAlt), mg = $('mGrid'), mh = $('mAlt');
  if (document.activeElement !== mg) mg.value = S.m ? g4(S.m) : '';
  if (document.activeElement !== mh) mh.value = S.mAlt;
  mh.placeholder = ma.auto == null ? 'h' : String(Math.round(ma.auto));
  mg.disabled = mh.disabled = S.mLock; $('bPlaceM').disabled = S.mLock;
  $('mLock').setAttribute('aria-pressed', S.mLock); $('mLockTxt').textContent = S.mLock ? 'Закреплён' : 'Закрепить';
  $('lockArc').setAttribute('d', S.mLock ? 'M5 7V5a3 3 0 0 1 6 0v2' : 'M5 7V5a3 3 0 0 1 6 0');
  $('mMeta').innerHTML = S.m
    ? `<span>h <b>${Math.round(ma.v)}</b> м${ma.src === 'вручную' ? ' · вручную' : ''}${ma.src === 'нет' ? ' <span class="w">введи высоту</span>' : ''}${inMap(S.m) ? '' : ' <span class="w">вне карты</span>'}</span>${posMeta()}`
    : touch ? 'Удерживай палец на карте или введи сетку' : 'ПКМ по карте или сетка 045 123';
  // targets
  const sols = S.targets.map(solveFor), si = S.targets.findIndex(t => t.id === S.sel), st = si >= 0 ? S.targets[si] : null;
  cur = si >= 0 ? sols[si] : null;
  $('tCount').textContent = S.targets.length;
  $('tlist').innerHTML = S.targets.length ? S.targets.map((t, i) => {
    const s = sols[i], b = s && s.best;
    return `<div class="trow${t.id === S.sel ? ' sel' : ''}" data-id="${t.id}"><span class="num">${i + 1}</span><span class="g">${g4(t)}</span><span class="r">${s ? Math.round(s.R) : '—'}</span><span class="r">${s ? fmtAz(s.az) : ''}</span><span class="e">${b ? fmtEl(b) + (W().charges ? '·' + b.ring : '') : (s ? '—' : '')}</span><button class="x" data-del="${t.id}" title="Убрать цель" aria-label="Убрать цель ${i + 1}">✕</button></div>`;
  }).join('') : '<div class="tempty">Клик по карте — цель</div>';
  const ta = st ? altOf(st, st.alt) : null, th = $('tAlt');
  $('tSelRow').hidden = !st;
  if (st) {
    if (document.activeElement !== th) th.value = st.alt || '';
    th.placeholder = ta.auto == null ? 'h' : String(Math.round(ta.auto));
    $('tMeta').innerHTML = `<span>Цель <b>${si + 1}</b>${inMap(st) ? '' : ' <span class="w">вне карты</span>'}</span><span>h <b>${Math.round(ta.v)}</b> м${ta.src === 'вручную' ? ' · вручную' : ''}${ta.src === 'нет' ? ' <span class="w">введи</span>' : ''}</span>`;
  }
  // map: the other targets (history) — red dashed lines from the gun; corrections — red dashed from the first point
  sideLines.clearLayers(); ringLayer.clearLayers(); map.removeLayer(dispCircle);
  if (S.m) S.targets.forEach(t => { if (t !== st) L.polyline([LL(S.m.x, S.m.y), LL(t.x, t.y)], { color: '#ef5b4c', weight: 2, opacity: .85, dashArray: '8 6', interactive: false }).addTo(sideLines); });
  S.targets.forEach(t => {
    if (Math.abs(t.x - t.x0) < .5 && Math.abs(t.y - t.y0) < .5) return;
    L.polyline([LL(t.x0, t.y0), LL(t.x, t.y)], { color: '#ef5b4c', weight: 2, opacity: t === st ? .95 : .6, dashArray: '3 5', interactive: false }).addTo(sideLines);
    L.circleMarker(LL(t.x0, t.y0), { radius: 3.5, color: '#ef5b4c', weight: 1.5, fillColor: '#0e110f', fillOpacity: 1, opacity: t === st ? .95 : .6, interactive: false }).addTo(sideLines);
  });
  line.setLatLngs(S.m && st ? [LL(S.m.x, S.m.y), LL(st.x, st.y)] : []);
  if (cur && cur.best) {
    if (Number.isFinite(cur.best.disp)) dispCircle.setLatLng(LL(st.x, st.y)).setRadius(cur.best.disp).addTo(map);
    // firing data next to the selected target, like a callout
    L.tooltip({ permanent: true, direction: 'bottom', offset: [0, 14], className: 'tl', interactive: false }).setLatLng(LL(st.x, st.y))
      .setContent(`${fmtAz(cur.az)} · <b>${fmtEl(cur.best)}</b>${W().charges ? ' · ' + cur.best.ring + ' кол' : ''} · ${cur.best.tof.toFixed(1)} с`).addTo(sideLines);
  }
  drawRings(cur);
  render(cur, si);
  fireLine(cur, st);
  fillCheck();
  if (persist) commit();
}
// ---------- Д-30 flat trajectory: does the shell clear the hills, houses and trees; can the gunner see the target ----------
const HIT_TXT = { ground: 'склон', house: 'здание', trees: 'кроны' };
function fireLine(s, st) {
  const box = $('oFire'), cv = $('prof');
  const on = isLo() && s && st && s.lo && !s.lo.err;
  box.hidden = cv.hidden = !on;
  if (!on) return;
  if (terrainState !== 'ready' || !HM) {
    cv.hidden = true;
    box.textContent = terrainState === 'error' ? 'Нет данных о препятствиях' : 'Загрузка рельефа и зданий…';
    return;
  }
  const gp = Object.assign({ h: altOf(S.m, S.mAlt).v }, S.m), tp = { x: st.x, y: st.y, h: altOf(st, st.alt).v };
  const X = window.D30X, P = X.profile(gp, tp, heightAt), shell = X.shellLine(P, s.lo.th), sight = X.sightLine(P);
  const hit = X.firstHit(P, shell), see = X.firstHit(P, sight);
  const at = h => { const f = h.d / P.R; return LL(gp.x + (tp.x - gp.x) * f, gp.y + (tp.y - gp.y) * f); };
  const parts = [];
  if (!hit) parts.push('<span class="ok">✓ трасса чистая</span>');
  else {
    parts.push(`<span class="${hit.kind === 'trees' ? 'w' : 'bad'}">✕ ${HIT_TXT[hit.kind]} на <b>${Math.round(hit.d)}</b> м</span>`);
    L.circleMarker(at(hit), { radius: 6, color: hit.kind === 'trees' ? '#e6a54d' : '#ef5b4c', weight: 2, fill: false, interactive: false }).addTo(sideLines);
  }
  parts.push(see ? `<span class="w">цель не видна</span>` : '<span class="ok">✓ цель видна</span>');
  box.innerHTML = parts.join('');
  drawProfile(cv, P, shell, sight, hit);
}
function drawProfile(cv, P, shell, sight, hit) {
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth || 330, h = cv.clientHeight || 92;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i <= P.n; i++) { lo = Math.min(lo, P.gr[i]); hi = Math.max(hi, P.gr[i] + Math.max(P.bl[i], P.tr[i]), shell[i] === shell[i] ? shell[i] : -Infinity); }
  lo -= 2; hi += 3;
  const pad = 4, X = d => pad + d / P.R * (w - 2 * pad), Y = z => h - 14 - (z - lo) / (hi - lo) * (h - 22);
  const col = (z, get, style) => { c.fillStyle = style; for (let i = 0; i < P.n; i++) { const v = get(i); if (v <= 0.3) continue; const x0 = X(P.d[i]), x1 = X(P.d[i + 1]); c.fillRect(x0, Y(P.gr[i] + v), Math.max(1, x1 - x0 + .5), Y(P.gr[i]) - Y(P.gr[i] + v)); } };
  col(0, i => P.tr[i], 'rgba(90,150,80,.55)');
  col(0, i => P.bl[i], 'rgba(170,170,165,.75)');
  c.beginPath(); c.moveTo(X(0), h); for (let i = 0; i <= P.n; i++) c.lineTo(X(P.d[i]), Y(P.gr[i])); c.lineTo(X(P.R), h); c.closePath();
  c.fillStyle = '#4a4f3f'; c.fill(); c.strokeStyle = '#8b968f'; c.lineWidth = 1; c.stroke();
  c.setLineDash([3, 4]); c.strokeStyle = 'rgba(255,255,255,.45)'; c.beginPath(); c.moveTo(X(0), Y(sight[0])); c.lineTo(X(P.R), Y(sight[P.n])); c.stroke(); c.setLineDash([]);
  c.strokeStyle = '#d8d64a'; c.lineWidth = 2; c.beginPath();
  let pen = false; for (let i = 0; i <= P.n; i++) { const z = shell[i]; if (!(z === z)) break; if (pen) c.lineTo(X(P.d[i]), Y(z)); else { c.moveTo(X(P.d[i]), Y(z)); pen = true; } } c.stroke();
  if (hit) { const x = X(hit.d), y = Y(shell[hit.i] === shell[hit.i] ? shell[hit.i] : P.gr[hit.i]); c.strokeStyle = hit.kind === 'trees' ? '#e6a54d' : '#ef5b4c'; c.lineWidth = 2; c.beginPath(); c.moveTo(x - 4, y - 4); c.lineTo(x + 4, y + 4); c.moveTo(x + 4, y - 4); c.lineTo(x - 4, y + 4); c.stroke(); }
  c.font = '500 10px "IBM Plex Mono",monospace'; c.fillStyle = '#8b968f'; c.textBaseline = 'bottom';
  c.textAlign = 'left'; c.fillText('Д-30', pad, h - 1); c.textAlign = 'right'; c.fillText(Math.round(P.R) + ' м · высоты ×' + Math.max(1, Math.round((P.R / (w - 2 * pad)) / ((hi - lo) / (h - 22)))), w - pad, h - 1);
}
// how hidden the gun's spot is (tools/build_d30.py): share of watch points (bases, roads, hilltops) that see it, cover around, slope
function posMeta() {
  const q = terrainState === 'ready' && S.m ? window.D30X.posAt(S.m.x, S.m.y) : null;
  if (!q) return '';
  const D = window.D30POS, eq = D.expq || [0.01, 0.03];
  const rate = q.exp <= eq[0] ? '<span class="ok">скрытая</span>' : q.exp <= eq[1] ? 'средняя' : '<span class="w">на виду</span>';
  const e = 4, h0 = heightAt(S.m), hx = heightAt({ x: S.m.x + e, y: S.m.y }), hy = heightAt({ x: S.m.x, y: S.m.y + e });
  const sl = h0 == null || hx == null || hy == null ? null : Math.atan(Math.hypot(hx - h0, hy - h0) / e) * 180 / Math.PI;
  return `<span title="Скрытность места, лес и дома в 8–28 м, уклон">${rate} · укрытие <b>${Math.round(q.cover * 100)}</b>%${sl == null ? '' : ` · уклон <b>${Math.round(sl)}</b>°`}</span>`;
}
function drawRings(s) {
  if (!S.rings || !S.m) return;
  const tb = shellTable(); if (!tb) return;
  for (const k of Object.keys(tb.r)) {
    const rows = tb.r[k], max = rows[rows.length - 1][0], min = rows[0][0], best = s && s.best && s.best.ring === +k;
    L.circle(LL(S.m.x, S.m.y), best
      ? { radius: max, color: '#d8d64a', weight: 2, opacity: .95, fill: false, interactive: false }
      : { radius: max, color: '#ffffff', weight: 1, opacity: .35, dashArray: '4 6', fill: false, interactive: false }).addTo(ringLayer);
    if (best) {
      L.circle(LL(S.m.x, S.m.y), { radius: min, color: '#d8d64a', weight: 1, opacity: .7, dashArray: '2 5', fill: false, interactive: false }).addTo(ringLayer);
      L.tooltip({ permanent: true, direction: 'center', className: 'rl', interactive: false }).setLatLng(LL(S.m.x, S.m.y + max)).setContent(W().charges ? `${k} кол · ${max} м` : W().tableOnly ? `лист до ${max} м` : `макс ≈${max} м`).addTo(ringLayer);
      if (S.weapon === 'D30' && (window.D30_SHEET_MAX || 2700) < max) { const sm = window.D30_SHEET_MAX || 2700; L.circle(LL(S.m.x, S.m.y), { radius: sm, color: '#d8d64a', weight: 1.5, opacity: .8, fill: false, interactive: false }).addTo(ringLayer); L.tooltip({ permanent: true, direction: 'center', className: 'rl', interactive: false }).setLatLng(LL(S.m.x, S.m.y + sm)).setContent(`лист ${sm} м`).addTo(ringLayer); }
    }
  }
}
function render(s, si) {
  tofShow(s && s.best ? s.best.tof : null);
  // server rule (WIU_Core): no damage from a gun within 400 m of a main's safe zone, nor inside a safe zone
  const zd = S.m ? zoneDist(S.m) : Infinity, st0 = S.targets[si];
  const zmsg = [zd <= STANDOFF ? (zd < 1 ? 'Орудие в сейфзоне — урона не будет.' : `Орудие в ${Math.round(zd)} м от сейфзоны, нужно дальше 400 м — иначе урона не будет.`) : '',
    st0 && zoneDist(st0) < 1 ? 'Цель в сейфзоне — урона не будет.' : ''].filter(Boolean).join(' ');
  if (!s) {
    for (const id of ['oAz', 'oEl', 'oRing']) $(id).textContent = '—';
    $('oAzDeg').textContent = W().tableOnly ? 'градусы' : 'тыс.'; $('hdrSol').textContent = ''; $('rings').innerHTML = ''; $('msg').textContent = zmsg;
    $('oLine').innerHTML = `<span>${!S.m ? (touch ? 'Долгое нажатие — ' : 'ПКМ — ') + W().kind.toLowerCase() : (touch ? 'Касание карты — цель' : 'Клик по карте — цель')}</span>`;
    return;
  }
  const b = s.best, st = S.targets[si];
  $('oAz').textContent = W().tableOnly ? azDegrees(s.az) : Math.round(s.az);
  $('oAzDeg').textContent = W().tableOnly ? 'градусы' : `тыс · ${Math.round(s.az / 6400 * 360) % 360}°`;
  $('oEl').textContent = b ? fmtEl(b) : '—';
  $('oRing').textContent = b && W().charges ? b.ring : '—';
  $('hdrSol').innerHTML = `Ц${si + 1}` + (b ? ` · <b>${fmtAz(s.az)}</b> · <b>${fmtEl(b)}</b>` + (W().charges ? ` · ${b.ring} кол` : '') + ` · ${b.tof.toFixed(1)} с` : '');
  const lo = isLo() && s.lo && !s.lo.err ? s.lo : null;
  const moved = st ? Math.hypot(st.x - st.x0, st.y - st.y0) : 0;
  $('oLine').innerHTML = `<span>Ц <b>${si + 1}</b>/${S.targets.length}</span><span><b>${Math.round(s.R)}</b> м</span><span>Δh <b>${s.heightKnown === false ? '—' : sgn(s.dh)}</b></span>` +
    (b && b.heightApprox ? `<span title="Приближённая поправка к углу из таблицы для равных высот">высота ≈<b>${sgn(b.heightCorrection)}</b> тыс.</span>` : '') +
    (b && Number.isFinite(b.disp) ? `<span>±<b>${b.disp}</b> м</span>` : '') +
    (lo ? `<span title="Наведи перекрестие на цель и подними ствол на столько тысячных">над целью <b>${lo.over >= 0 ? '+' : '−'}${Math.abs(lo.over)}</b></span>` : '') +
    (moved > .5 ? `<span title="Цель сдвинута поправкой (красный пунктир на карте)">поправка <b>${Math.round(moved)}</b> м</span>` : '');
  $('msg').textContent = [zmsg, s.msg].filter(Boolean).join(' ');
  if (LOW()) { $('rings').innerHTML = d30Rows(s); return; }
  $('rings').innerHTML = s.out.map(o => {
    const best = b && b.ring === o.ring;
    const unv = S.weapon === 'M252' && !verified(o.ring);
    const lab = (W().charges ? o.ring : W().shells[0][1]) + (unv ? '≈' : ''), top = o.max;
    if (!o.ok) return `<div class="ring na"><span class="n">${lab}</span><span>${o.min}–${top} м</span><span class="el">—</span><span></span><span></span></div>`;
    const warn = !W().tableOnly && (o.el < 800 || o.el > 1540) ? ' !' : '';
    return `<div class="ring${best ? ' best' : ''}" data-ring="${o.ring}" title="${o.min}–${o.max} м${warn ? ' · вне шкалы' : ''}"><span class="n">${best ? '★' : ''}${lab}</span><span>${o.min}–${top}${warn}</span><span class="el">${fmtEl(o)}</span><span>${o.tof.toFixed(1)}с</span><span>${Number.isFinite(o.disp) ? '±' + o.disp : '—'}</span></div>`;
  }).join('');
}
// ---------- time of flight: a big number; tap it (or F) when the gun fires — counts down to the impact ----------
let tofRun = null;
function tofShow(tof) {
  if (tofRun) return; // the countdown owns the number
  $('oTof').textContent = tof == null ? '—' : tof.toFixed(1);
  $('oTofU').textContent = 'сек';
}
function fire() {
  const box = $('oTofBox');
  if (tofRun) { cancelAnimationFrame(tofRun.raf); clearTimeout(tofRun.t); tofRun = null; box.classList.remove('run', 'boom'); tofShow(cur && cur.best ? cur.best.tof : null); return; }
  if (!cur || !cur.best) return;
  tofRun = { end: performance.now() + cur.best.tof * 1000 };
  box.classList.add('run'); $('oTofU').textContent = 'до разрыва';
  const tick = () => {
    if (!tofRun) return;
    const left = (tofRun.end - performance.now()) / 1000;
    if (left > 0) { $('oTof').textContent = left.toFixed(1); tofRun.raf = requestAnimationFrame(tick); return; }
    $('oTof').textContent = '0.0'; $('oTofU').textContent = 'разрыв'; box.classList.remove('run'); box.classList.add('boom');
    try { if (navigator.vibrate) navigator.vibrate(200); } catch (e) {}
    tofRun.t = setTimeout(() => { tofRun = null; box.classList.remove('boom'); tofShow(cur && cur.best ? cur.best.tof : null); }, 2500);
  };
  tick();
}
// Д-30: both trajectories side by side; tap a row to switch
function d30Rows(s) {
  const hi = s.hi !== undefined ? s.hi : s.best, o = s.out[0], lo = s.lo, top = o ? o.max : (window.D30_SHEET_MAX || 4748);
  const row = (k, name, range, b, title) => b
    ? `<div class="ring${S.traj === k ? ' best' : ''}" data-traj="${k}" title="${title}"><span class="n">${S.traj === k ? '★' : ''}${name}</span><span>${range}</span><span class="el">${b.el}</span><span>${b.tof.toFixed(1)}с</span><span>±${b.disp}</span></div>`
    : `<div class="ring na" data-traj="${k}" title="${title}"><span class="n">${name}</span><span>${range}</span><span class="el">—</span><span></span><span></span></div>`;
  return row('hi', 'Навес', `${o ? o.min : 900}–${top}`, hi, 'Навесная: угол больше 45°, по листу стрельбы') +
    row('lo', 'Настил', '0–4750', lo && !lo.err ? { el: lo.el, tof: lo.tof, disp: Math.max(1, Math.round(lo.dR || 0)) } : null, 'Настильная: угол ниже 45°, расчёт по снаряду');
}
function setTraj(v) { S.traj = v === 'lo' ? 'lo' : 'hi'; setSeg('trajSeg', S.traj); renderTable(); update(); }
$('tableDetails').addEventListener('toggle', renderTable);
function renderTable() {
  if (!$('tableDetails').open) return;
  const tb = shellTable();
  $('tblNote').textContent = TBL_NOTE[W().tableOnly ? 'dozhdik' : S.weapon === 'D30' ? (isLo() ? 'd30lo' : 'd30') : 'wiu'];
  if (!tb) { $('tbl').innerHTML = '<p class="hint">Для этого снаряда на сервере WIU таблицы нет.</p>'; return; }
  if (W().tableOnly) {
    $('tbl').innerHTML = '<table><tr><th>Дальн., м</th><th>Угол, тыс.</th><th>Полёт, с</th><th>θc, °</th></tr>' +
      tb.r[0].map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2].toFixed(1)}</td><td>${r[3].toFixed(1)}</td></tr>`).join('') + '</table>';
    return;
  }
  let html = Object.keys(tb.r).map(k => `<p class="cap" style="margin:10px 0 4px">${W().charges ? k + ' колец · ' : W().shells[0][1] + (LOW() ? ' навесная' : '') + ' · '}разброс ±${tb.disp[k]} м${tb.r[k].some(r => r[4]) ? ' · ≈ — расчёт вне листа' : ''}</p><table><tr><th>Дальн.</th><th>Угол</th><th>Полёт</th><th>dElev/100м</th></tr>` +
    tb.r[k].map(r => `<tr><td>${r[4] ? '≈' : ''}${r[0]}</td><td>${r[1]}</td><td>${r[2].toFixed(1)}</td><td>${r[3]}</td></tr>`).join('') + '</table>').join('');
  if (LOW()) {
    lowRows = lowRows || window.D30X.table();
    html += `<p class="cap" style="margin:12px 0 4px">ОФ настильная · расчёт по снаряду · ровная местность</p><table><tr><th>Дальн.</th><th>Угол</th><th>Полёт</th><th>±м</th><th>±м выс.</th></tr>` +
      lowRows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2].toFixed(1)}</td><td>${r[3]}</td><td>${r[4]}</td></tr>`).join('') + '</table>';
  }
  $('tbl').innerHTML = html;
}
let lowRows = null;
// sight check: range our table predicts for a given charge + elevation (flat ground); compare with the in-game sight helper
let chkTouched = false;
function rangeForEl(rows, el) {
  for (let i = 0; i < rows.length - 1; i++) {
    const a = rows[i], b = rows[i + 1];
    if (el >= Math.min(a[1], b[1]) && el <= Math.max(a[1], b[1])) { const t = (el - a[1]) / (b[1] - a[1] || 1); return a[0] + t * (b[0] - a[0]); }
  }
  return null;
}
function fillCheck() {
  const tb = shellTable(), sel = $('chkRing'), keys = tb ? Object.keys(tb.r) : [];
  const want = W().charges ? keys.map(k => k + ' кол.') : [W().shells[0][1]];
  if (sel.dataset.sig !== S.weapon + S.shell + S.tbl + keys.join()) {
    const prev = sel.value;
    sel.innerHTML = keys.map((k, i) => `<option value="${k}">${want[i] || k}</option>`).join('');
    if (keys.includes(prev)) sel.value = prev;
    sel.dataset.sig = S.weapon + S.shell + S.tbl + keys.join();
  }
  if (!chkTouched && cur && cur.best && cur.best.ring !== 'lo') { sel.value = String(cur.best.ring); $('chkEl').value = cur.best.baseEl == null ? cur.best.el : cur.best.baseEl; }
  updateCheck();
}
function updateCheck() {
  const tb = shellTable(), out = $('chkOut');
  if (!tb) { out.textContent = 'нет таблицы'; return; }
  const rows = tb.r[$('chkRing').value], el = +$('chkEl').value;
  if (!rows || !el) { out.textContent = '—'; return; }
  const R = rangeForEl(rows, el);
  out.textContent = R == null ? `угол ${Math.min(rows[0][1], rows[rows.length - 1][1])}–${Math.max(rows[0][1], rows[rows.length - 1][1])}` : `≈ ${Math.round(R)} м`;
}
function setSeg(id, v) { document.querySelectorAll('#' + id + ' button').forEach(b => b.classList.toggle('on', b.dataset.v === v)); }

// ---------- corrections (same sign convention as m252-krynki.html: +dr = add range, +dl = move target right) ----------
const CORR_KW = '(перелет|недолет|дальше|ближе|вправо|справа|правее|влево|слева|левее|over|short|add|drop|right|left)';
function corrSign(kw) {
  if (/перелет|over/.test(kw)) return ['r', -1];        // разрыв за целью → цель ближе
  if (/недолет|short/.test(kw)) return ['r', 1];        // разрыв перед целью → дальше
  if (/дальше|add/.test(kw)) return ['r', 1];           // команда
  if (/ближе|drop/.test(kw)) return ['r', -1];          // команда
  if (/вправо|справа|right/.test(kw)) return ['l', -1]; // разрыв правее цели → цель левее
  if (/влево|слева|left/.test(kw)) return ['l', 1];     // разрыв левее цели → цель правее
  if (/правее/.test(kw)) return ['l', 1];               // команда
  return ['l', -1];                                     // левее — команда
}
function parseCorr(s) {
  s = (s || '').toLowerCase().replace(/ё/g, 'е');
  let dr = 0, dl = 0, n = 0, m;
  const num = '(\\d+(?:[.,]\\d+)?)';
  let re = new RegExp(CORR_KW + '\\s*(?:на)?\\s*[:=]?\\s*' + num, 'g'), found = false;
  while ((m = re.exec(s))) { found = true; const [ax, sg] = corrSign(m[1]), v = parseFloat(m[2].replace(',', '.')); if (ax === 'r') dr += sg * v; else dl += sg * v; n++; }
  if (!found) { re = new RegExp(num + '\\s*(?:м)?\\s*' + CORR_KW, 'g'); while ((m = re.exec(s))) { const [ax, sg] = corrSign(m[2]), v = parseFloat(m[1].replace(',', '.')); if (ax === 'r') dr += sg * v; else dl += sg * v; n++; } }
  return { dr, dl, n };
}
function corrTotal() { const p = parseCorr($('cText').value); return { dr: p.dr + (+$('cRange').value || 0), dl: p.dl + (+$('cLat').value || 0) }; }
function corrWords(c) {
  const parts = [];
  if (c.dr) parts.push((c.dr > 0 ? 'дальше ' : 'ближе ') + Math.abs(c.dr) + ' м');
  if (c.dl) parts.push((c.dl > 0 ? 'правее ' : 'левее ') + Math.abs(c.dl) + ' м');
  return parts.join(', ');
}
function corrPreview() {
  const w = corrWords(corrTotal());
  $('cSum').textContent = w ? '→ цель ' + w : ($('cText').value.trim() ? 'Не понял. Пример: перелёт 50, вправо 20' : '');
}
function applyCorr() {
  const st = selT();
  if (!cur || !st) { note('Сначала нужны миномёт и цель.'); return; }
  const c = corrTotal(); if (!c.dr && !c.dl) { corrPreview(); return; }
  const v = corrVector(cur.az, c.dr, c.dl);
  st.x += v.dx; st.y += v.dy;
  $('cText').value = ''; $('cRange').value = ''; $('cLat').value = '';
  $('cSum').textContent = `Применено к цели ${S.targets.indexOf(st) + 1}: ` + corrWords(c);
  update();
}
function resetCorr() { const st = selT(); if (st) { st.x = st.x0; st.y = st.y0; update(); $('cSum').textContent = 'Цель возвращена в исходную точку.'; } }

// ---------- places ----------
// base = permanent map locations (Церковь, Аэропорт…); others come from the mod layers and show only with "Все ориентиры"
const KIND = { base: NOVY ? 'зона' : 'точка карты', relay: 'ретранслятор', depot: 'склад снабжения', village: 'застройка', poi: 'ориентир', bridge: 'мост', cross: 'перекрёсток', user: 'своя точка' };
const pid = p => p.kind + ':' + p.x + ':' + p.y;
function allPlaces() {
  return (window.PLACES || []).concat(S.user.map(u => Object.assign({ kind: 'user' }, u)))
    .map(p => Object.assign({}, p, { label: S.ren[pid(p)] || p.name, id: pid(p) }));
}
const placeLayer = L.layerGroup().addTo(map);
// main tents of the capture points (build_roofs.py hq_tents): Conflict puts the HQ tent at the base's centre, the capture
// trigger is 50 m around it
const HQ = window.MAP_HQ || window.ROOFS?.hq || [];
const TRIGGER = 50;
const hqAt = p => HQ.find(h => Math.hypot(h[0] - p.x, h[1] - p.y) < 3);
function drawPlaces() {
  placeLayer.clearLayers();
  if (S.places) for (const h of HQ) L.circle(LL(h[0], h[1]), { radius: TRIGGER, color: '#ffd24a', weight: 1.5, opacity: .85, dashArray: '5 5', fillColor: '#ffd24a', fillOpacity: .06, interactive: false }).addTo(placeLayer);
  for (const p of allPlaces()) {
    const main = ['base', 'user', 'relay', 'depot'].includes(p.kind) || !!p.named, hq = p.kind === 'base' && hqAt(p);
    if (main ? !S.places : !S.all) continue;
    // zoomed out: the mains and the key zones keep a short name, the other zones shrink to a dot
    const short = NOVY && p.kind === 'base' ? (!p.zone ? (p.y > SIZE / 2 ? 'СЗ' : 'ЮВ') : p.key ? p.label : '') : '';
    const html = main ? `<span${short ? ` data-short="${esc(short)}"` : ''} class="lbl ${p.zone ? 'zone' : p.named ? 'poi named' : p.kind}${p.key ? ' key' : ''}${hq ? ' hq' : ''}">${esc(p.label)}</span>` : `<span class="dotl">${p.kind === 'cross' ? '' : esc(p.label)}</span>`;
    const m = L.marker(LL(p.x, p.y), { icon: L.divIcon({ className: 'pinwrap', html, iconSize: [0, 0] }), keyboard: false, zIndexOffset: main ? 0 : -200 });
    m.bindPopup(() => `<b>${esc(p.label)}</b><div class="g">${g4(p)} · h ${fmtH(heightAt(p))} м · ${KIND[p.kind] || ''}</div>` +
      (hq ? `<div class="pr">▲ Главная палатка (штаб) — ставится при захвате ровно здесь, в центре триггера ${TRIGGER} м</div>` : '') +
      `<button class="primary" data-act="t" data-x="${p.x}" data-y="${p.y}">+ Цель сюда</button><button data-act="m" data-x="${p.x}" data-y="${p.y}"${S.mLock ? ' disabled title="Миномёт закреплён"' : ''}>Миномёт сюда</button>`);
    m.addTo(placeLayer);
  }
}
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('.leaflet-popup button[data-act]'); if (!b || b.disabled) return;
  const p = { x: +b.dataset.x, y: +b.dataset.y };
  if (b.dataset.act === 'm') setMortar(p);
  else if (b.dataset.act === 'd') { if (S.weapon !== 'D30') setWeapon('D30'); setMortar(p); }
  else addTarget(p);
  map.closePopup();
});

// ---------- Д-30 positions (tools/build_d30.py): best spots for each side + heat of the good ones ----------
const posLayer = L.layerGroup();
const SIDE = { sw: 'ЮЗ', ne: 'СВ', nw: 'СЗ', se: 'ЮВ' };
// on Novoivanivka the positions are numbered Д1…Д14, NW half first
const posName = p => NOVY ? 'Д' + (p.n + (p.side === 'se' ? D30POS.pos.filter(q => q.side === 'nw').length : 0)) : SIDE[p.side] + p.n;
const SIDE_TXT = { sw: 'южный берег, база ЮЗ', ne: 'северный берег, база СВ', nw: 'половина карты у базы СЗ', se: 'половина карты у базы ЮВ' };
map.createPane('heat').style.zIndex = 350; // under the lines and circles (overlayPane 400)
let heatUrl = null;
function drawPos() {
  posLayer.clearLayers();
  const D = window.D30POS;
  if (!S.pos || !D || terrainState !== 'ready') { map.removeLayer(posLayer); return; }
  if (!heatUrl && window.D30X) heatUrl = window.D30X.heat();
  if (heatUrl) L.imageOverlay(heatUrl, BOUNDS, { interactive: false, className: 'heat', pane: 'heat' }).addTo(posLayer);
  for (const p of D.pos) {
    const m = L.marker(LL(p.x, p.y), { icon: L.divIcon({ className: 'pinwrap', html: `<span class="pin pos ${p.side}">${posName(p)}</span>`, iconSize: [0, 0] }), keyboard: false, zIndexOffset: 500 });
    m.bindPopup(() => posPopup(p), { maxWidth: 300, autoPanPaddingTopLeft: [20, 80], autoPanPaddingBottomRight: [window.innerWidth > 760 ? 390 : 20, 20] });
    m.addTo(posLayer);
  }
  posLayer.addTo(map);
}
function posPopup(p) {
  const D = window.D30POS, caps = (window.PLACES || []).filter(q => q.kind === 'base' && !/^Оперативная/.test(q.name));
  const dist = q => Math.hypot(q.x - p.x, q.y - p.y), nm = q => esc(S.ren[pid(q)] || q.name);
  const ok = caps.filter(q => dist(q) >= 900 && dist(q) <= 4700), near = caps.filter(q => dist(q) < 900), far = caps.filter(q => dist(q) > 4700);
  const seen = Math.round(p.exp * D.obs);
  return `<b>Позиция Д-30 · ${NOVY ? posName(p) : SIDE[p.side] + '-' + p.n}</b><div class="g">${g4(p)} · h ${fmtH(p.h)} м · ${SIDE_TXT[p.side]}</div>` +
    `<div class="pr">Видно ${seen ? `примерно с <b>${seen}</b> из ${D.obs}` : '<b>ни с одной</b>'} точки обзора (${NOVY ? 'зоны' : 'базы'}, дороги, высоты)<br>` +
    `Лес и дома в 8–28 м: <b>${Math.round(p.cover * 100)}%</b> · уклон <b>${p.slope}°</b><br>` +
    `Подъезд от дороги: <b>${p.road} м</b><br>` +
    `Навесом достаёт <b>${ok.length}</b> из ${caps.length} точек` +
    (near.length ? `<br>Ближе 900 м, только настильной: ${near.map(nm).join(', ')}` : '') + (far.length ? `<br>Дальше 4700 м: ${far.map(nm).join(', ')}` : '') + '<br>' +
    `До ближайшей точки (${esc(p.near)}): ${(p.dnear / 1000).toFixed(1)} км</div>` +
    `<button class="primary" data-act="d" data-x="${p.x}" data-y="${p.y}"${S.mLock ? ' disabled title="Орудие закреплено"' : ''}>Д-30 сюда</button>`;
}
let editId = null;
function openHere() { $('pSearch').value = ''; editId = null; listPlaces(); $('dHere').showModal(); }
function listPlaces() {
  const c = XY(map.getCenter()), q = $('pSearch').value.trim().toLowerCase(), qd = q.replace(/\s+/g, '');
  let arr = allPlaces().map(p => Object.assign(p, { d: Math.hypot(p.x - c.x, p.y - c.y) }));
  if (q) arr = arr.filter(p => p.label.toLowerCase().includes(q) || (KIND[p.kind] || '').includes(q) || (qd && g4(p).replace(' ', '').includes(qd)));
  arr.sort((a, b) => a.d - b.d);
  $('plist').innerHTML = arr.slice(0, 60).map(p => `<div class="pi"><div><div class="nm">${p.id === editId ? `<input id="pEdit" value="${esc(p.label)}" data-id="${esc(p.id)}" aria-label="Название">` : esc(p.label)}</div><div class="gr">${g4(p)} · ${p.d < 1000 ? Math.round(p.d) + ' м' : (p.d / 1000).toFixed(1) + ' км'} · ${KIND[p.kind] || ''}</div></div>` +
    `<div class="bt"><button data-pm="${esc(p.id)}" class="primary" title="${S.mLock ? 'Миномёт закреплён' : 'Миномёт здесь'}"${S.mLock ? ' disabled' : ''}>M</button><button data-pt="${esc(p.id)}" title="Добавить цель здесь">+T</button><button data-pe="${esc(p.id)}" title="Переименовать">✎</button>${p.kind === 'user' ? `<button data-pd="${esc(p.id)}" title="Удалить">✕</button>` : ''}</div></div>`).join('')
    || '<div class="hint" style="padding:12px">Ничего не найдено.</div>';
  const ed = $('pEdit'); if (ed) { ed.focus(); ed.select(); }
}
function commitEdit() {
  const ed = $('pEdit'); if (!ed) return;
  const id = ed.dataset.id, nm = ed.value.trim(), p = allPlaces().find(x => x.id === id);
  if (p) {
    if (p.kind === 'user') { const u = S.user.find(u => pid(Object.assign({ kind: 'user' }, u)) === id); if (u && nm) u.name = nm; }
    else if (nm && nm !== p.name) S.ren[id] = nm; else delete S.ren[id];
  }
  editId = null; commit(); drawPlaces(); listPlaces();
}
$('plist').addEventListener('keydown', e => { if (e.target.id === 'pEdit') { if (e.key === 'Enter') { e.preventDefault(); commitEdit(); } else if (e.key === 'Escape') { e.preventDefault(); editId = null; listPlaces(); } } });
$('plist').addEventListener('focusout', e => { if (e.target.id === 'pEdit') setTimeout(() => { if (editId && $('pEdit')) commitEdit(); }, 0); });
$('plist').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || b.disabled) return;
  const id = b.dataset.pm || b.dataset.pt || b.dataset.pe || b.dataset.pd, p = allPlaces().find(x => x.id === id); if (!p) return;
  if (b.dataset.pm) { setMortar(p, true); $('dHere').close(); }
  else if (b.dataset.pt) { addTarget(p, true); $('dHere').close(); }
  else if (b.dataset.pe) { editId = id; listPlaces(); }
  else if (b.dataset.pd) { S.user = S.user.filter(u => pid(Object.assign({ kind: 'user' }, u)) !== id); commit(); drawPlaces(); listPlaces(); }
});
function addUser(p) {
  if (!p) { $('pSearch').placeholder = 'Сначала поставь миномёт'; return; }
  const u = { name: 'Точка ' + g4(p), x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 };
  S.user.push(u); S.places = true; $('showPlaces').checked = true; commit(); drawPlaces();
  $('pSearch').value = ''; editId = pid(Object.assign({ kind: 'user' }, u)); listPlaces();
}

// ---------- sync with the claude.ai account (artifact db); browser storage alone elsewhere ----------
let syncRef = null, syncBusy = false, syncAgain = false, syncTimer = null;
function syncState(kind, text) { const el = $('sync'); el.className = kind; el.textContent = text; }
function scheduleSync() { if (!syncRef) return; clearTimeout(syncTimer); syncTimer = setTimeout(pushSync, 700); }
async function pushSync(retried) {
  if (!syncRef) return;
  if (syncBusy) { syncAgain = true; return; }
  syncBusy = true;
  try { await syncRef.set(Object.assign({ v: 1, updated: S.updated }, JSON.parse(JSON.stringify(pickSync())))); syncState('ok', 'сохранено в аккаунте'); }
  catch (e) {
    if (e && e.code === 'unavailable' && !retried) { syncBusy = false; setTimeout(() => pushSync(true), 1200 + Math.random() * 1500); return; }
    syncState('warn', e && e.code === 'quota_exceeded' ? 'аккаунт переполнен — сохранено в браузере' : 'сохранено только в браузере');
    if (e && (e.code === 'invalid_argument' || e.code === 'revoked' || e.code === 'not_granted')) syncRef = null;
  }
  syncBusy = false;
  if (syncAgain) { syncAgain = false; pushSync(); }
}
function applyRemote(d) {
  for (const k of SYNC_KEYS) if (k in d && d[k] !== null) S[k] = JSON.parse(JSON.stringify(d[k]));
  if (!Array.isArray(S.targets)) S.targets = [];
  if (!S.targets.some(t => t.id === S.sel)) S.sel = S.targets.length ? S.targets[S.targets.length - 1].id : null;
  S.updated = d.updated || 0; lastJ = JSON.stringify(pickSync()); save();
  if (!WEAPONS[S.weapon]) S.weapon = 'M252';
  if (!W().shells.some(x => x[0] === S.shell)) S.shell = W().shells[0][0];
  mKey = ''; buildWeaponUI(); renderTable(); drawPlaces(); update(false);
}
(async () => {
  syncState('', 'сохранено в браузере');
  if (!window.claude || typeof window.claude.use !== 'function') return;
  const [db, user] = await Promise.all([window.claude.use('db'), window.claude.use('user')]);
  const uid = user ? await user.id() : null;
  if (!db || !uid) return;
  let ref; try { ref = db.doc('data/users/' + uid + '/' + MC.doc); } catch (e) { return; }
  syncState('', 'подключаю аккаунт…');
  const slow = setTimeout(() => syncState('warn', 'аккаунт не отвечает — сохранено в браузере'), 10000);
  let first = true;
  ref.onSnapshot(snap => {
    if (!snap.metadata.fromCache) clearTimeout(slow);
    if (snap.metadata.hasPendingWrites) return;
    const d = snap.exists ? snap.data() : null;
    if (first && snap.metadata.fromCache && !d) return; // wait for the store's answer before deciding who is newer
    if (first) { first = false; syncRef = ref; }
    if (d && (d.updated || 0) > (S.updated || 0)) applyRemote(d);
    else if (!d ? (S.m || S.targets.length) : (d.updated || 0) < (S.updated || 0)) pushSync();
    syncState('ok', 'сохранено в аккаунте');
  }, () => { clearTimeout(slow); syncRef = null; syncState('warn', 'сохранено только в браузере'); });
})();

// ---------- UI wiring ----------
let mouse = null, popupClosedAt = 0;
map.on('popupclose', () => { popupClosedAt = Date.now(); });
map.on('click', e => {
  if (Date.now() - popupClosedAt < 250) return; // a click that only closed a place popup
  const p = XY(e.latlng); if (arm === 'm') { setMortar(p); setArm(null); } else addTarget(p);
});
map.on('contextmenu', e => { setMortar(XY(e.latlng)); setArm(null); });
map.on('mousemove', e => { mouse = XY(e.latlng); const h = heightAt(mouse); $('cursor').textContent = `${g4(mouse)} · h ${h == null ? '—' : fmtH(h)} м`; });
map.on('mouseout', () => { mouse = null; });
map.on('moveend', () => { if (fitted) save(); });

document.querySelectorAll('[data-toggle]').forEach(h => h.addEventListener('click', e => {
  if (e.target.closest('button')) return;
  const el = $(h.dataset.toggle); el.classList.toggle('closed');
  S[h.dataset.toggle === 'pan' ? 'panClosed' : 'layClosed'] = el.classList.contains('closed'); save();
}));
$('pan').classList.toggle('closed', !!S.panClosed); $('lay').classList.toggle('closed', !!S.layClosed);
document.querySelectorAll('#layers button').forEach(b => b.onclick = () => setLayer(b.dataset.l));
$('shellSeg').addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (!b) return; S.shell = b.dataset.v; setSeg('shellSeg', S.shell); renderTable(); update(); });
$('chkRing').addEventListener('change', () => { chkTouched = true; updateCheck(); });
$('chkEl').addEventListener('input', () => { chkTouched = !!$('chkEl').value; updateCheck(); });
$('weaponSeg').addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (b) setWeapon(b.dataset.v); });
document.querySelectorAll('#ringSeg button').forEach(b => b.onclick = () => { S.ring = b.dataset.v; setSeg('ringSeg', S.ring); update(); });
$('oTofBox').onclick = fire;
$('oTofBox').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fire(); } });
$('trajSeg').addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (b) setTraj(b.dataset.v); });
$('rings').addEventListener('click', e => { const tr = e.target.closest('.ring[data-traj]'); if (tr) { setTraj(tr.dataset.traj); return; } const r = e.target.closest('.ring[data-ring]'); if (!r) return; S.ring = S.ring === r.dataset.ring ? 'auto' : r.dataset.ring; setSeg('ringSeg', S.ring); update(); });
$('tlist').addEventListener('click', e => {
  const del = e.target.closest('[data-del]'); if (del) { removeTarget(del.dataset.del); return; }
  const row = e.target.closest('.trow'); if (!row) return;
  const t = S.targets.find(x => x.id === row.dataset.id); if (!t) return;
  S.sel = t.id; update(); panTo(t);
});
let clearArmed = null;
$('tClear').onclick = () => {
  if (!S.targets.length) return;
  const b = $('tClear');
  if (!clearArmed) { b.textContent = 'Удалить все?'; b.classList.add('danger'); clearArmed = setTimeout(() => { clearArmed = null; b.textContent = 'Очистить'; b.classList.remove('danger'); }, 3000); return; }
  clearTimeout(clearArmed); clearArmed = null; b.textContent = 'Очистить'; b.classList.remove('danger');
  S.targets = []; S.sel = null; update();
};
$('mLock').onclick = () => setLock(!S.mLock);
$('bHere').onclick = openHere; $('bHere2').onclick = openHere;
$('bPlaceM').onclick = () => setArm(arm === 'm' ? null : 'm');
$('zIn').onclick = () => map.zoomIn(); $('zOut').onclick = () => map.zoomOut();
$('bFit').onclick = () => { const pts = [S.m].concat(S.targets).filter(Boolean); if (pts.length >= 2) map.fitBounds(L.latLngBounds(pts.map(p => LL(p.x, p.y))).pad(0.35)); else if (pts.length) map.setView(LL(pts[0].x, pts[0].y), 3); else map.fitBounds(BOUNDS); };
$('dClose').onclick = () => $('dHere').close();
$('pSearch').oninput = () => { editId = null; listPlaces(); };
$('pAddCenter').onclick = () => addUser(XY(map.getCenter()));
$('pAddMortar').onclick = () => addUser(S.m);
for (const w of ['m', 't']) {
  const inp = $(w + 'Grid');
  const commitGrid = () => {
    if (!inp.value.trim() || (w === 'm' && S.mLock)) return;
    const p = parseGrid(inp.value);
    if (!p) { inp.classList.add('bad'); note('Не разобрал координаты. Формат: 045 123 · 0451 1234 · X4510 Y12340'); return; }
    inp.classList.remove('bad');
    if (w === 'm') { setMortar(p, true); inp.blur(); } else { addTarget(p, true); inp.value = ''; }
  };
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); commitGrid(); } });
  if (w === 'm') inp.addEventListener('change', commitGrid);
  inp.addEventListener('input', () => inp.classList.remove('bad'));
  document.querySelector(`[data-commit="${w}"]`).onclick = commitGrid;
}
$('mAlt').addEventListener('input', e => { S.mAlt = e.target.value; update(); });
$('tAlt').addEventListener('input', e => { const st = selT(); if (st) { st.alt = e.target.value; update(); } });
$('cText').addEventListener('input', corrPreview); $('cRange').addEventListener('input', corrPreview); $('cLat').addEventListener('input', corrPreview);
$('cText').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); applyCorr(); } });
$('cGo').onclick = applyCorr; $('cApply').onclick = applyCorr; $('cReset').onclick = resetCorr;
for (const [id, key] of [['showRings', 'rings'], ['showHex', 'hex'], ['showPlaces', 'places'], ['showAll', 'all'], ['showGrid', 'grid'], ['showRoads', 'roads'], ['showPos', 'pos']]) {
  $(id).checked = !!S[key];
  $(id).onchange = e => {
    S[key] = e.target.checked;
    if (key === 'rings') { ringLayer.clearLayers(); drawRings(cur); }
    else if (key === 'hex') drawHex();
    else if (key === 'places' || key === 'all') drawPlaces();
    else if (key === 'roads') drawRoads();
    else if (key === 'grid') drawGrid();
    else if (key === 'pos') { ensureTerrain(); drawPos(); }
    save();
  };
}
if (window.HEX) $('hexLab').hidden = false;
setSeg('mapSeg', MC.id);
$('mapSeg').addEventListener('click', e => { const b = e.target.closest('button[data-v]'); if (b) { save(); window.switchMap(b.dataset.v); } });
document.title = 'M252 · ' + MC.name; $('brandMap').textContent = ' · ' + MC.title; $('bigTitle').textContent = NOVY ? MC.name : 'Krynki';
document.addEventListener('keydown', e => {
  if ((e.target.closest && e.target.closest('input,select,textarea')) || e.ctrlKey || e.metaKey || e.altKey) { if (e.key === 'Escape' && e.target.blur) e.target.blur(); return; }
  if ($('dHere').open) return;
  if (e.code === 'KeyT') { if (mouse) addTarget(mouse); e.preventDefault(); }
  else if (e.code === 'KeyM') { if (mouse) setMortar(mouse); else if (!S.mLock) setArm('m'); e.preventDefault(); }
  else if (e.code === 'KeyL') { setLock(!S.mLock); e.preventDefault(); }
  else if (e.code === 'KeyF') { fire(); e.preventDefault(); }
  else if (e.key === 'Delete' || e.key === 'Backspace') { if (S.sel) removeTarget(S.sel); e.preventDefault(); }
  else if (e.code === 'BracketLeft') { selectStep(-1); e.preventDefault(); }
  else if (e.code === 'BracketRight') { selectStep(1); e.preventDefault(); }
  else if (e.code === 'KeyC') { $('pan').classList.remove('closed'); $('cText').focus(); e.preventDefault(); }
  else if (e.code === 'KeyH') { openHere(); e.preventDefault(); }
  else if (e.key === 'Escape') setArm(null);
});
// keep the phone screen on while the calculator is open (ignored where not allowed)
let wake = null;
const wakeUp = () => { if (!wake && navigator.wakeLock && document.visibilityState === 'visible') navigator.wakeLock.request('screen').then(l => { wake = l; l.addEventListener('release', () => { wake = null; }); }).catch(() => {}); };
document.addEventListener('pointerdown', wakeUp, { once: true });
document.addEventListener('visibilitychange', wakeUp);

// ---------- start ----------
const M = window.HM_META;
$('about').innerHTML = `Мир ${M.size}×${M.size} м, (0,0) — юго-западный угол, X → восток, Y → север; сетка игры = метры.<br>
Heightmap ${M.w}×${M.h} точек, шаг ${M.cell} м, высоты ${M.min.toFixed(1)}…${M.max.toFixed(1)} м.<br>
Д-30: лист стрельбы ОФ из игры один в один, обе страницы (900–2700 и 2800–4700 м); сервер строит его скриптом WIU_D30Ballistics по замеру полёта. ${NOVY ? '' : 'Ветер на снаряды не действует (WIU_Weapon).'}
Настильная траектория (ниже 45°) — расчёт по снаряду из мода (240 м/с, сопротивление 0,0008, 15 кг); проверка трассы — по рельефу, домам и кронам (клетка 4 м, ≈).
` + (NOVY ? `«Позиции Д-30» — места, которые меньше всего видно с зон, дорог и высот, ровные, рядом с лесом или домами и с подъездом от дороги, не ближе 500 м к своей базе и 100 м к складу (ближе лагерь не ставится); СЗ и ЮВ — половины карты у баз.<br>
«Игровая» — карта из мода, «Объём» — вид сверху: текстура земли, крыши, постройки и деревья по 3D-моделям игры, с тенями.<br>
«Соты» — 36 зон режима, жёлтые — ключевые (×3 очка); пунктирный круг 100 м — точка захвата; красным залиты зоны главных баз. Кто чем владеет, решается в каждом матче, поэтому не показано. Позывные зон («K-27») у каждой стороны свои и новые в каждом матче, поэтому обычные зоны подписаны квадратом сетки их точки захвата, как на карте в игре.<br>
Правила 400 м, как на Крынках, здесь нет. На этом сервере ветер сносит мины, таблица миномёта его не учитывает: первый выстрел пристрелочный, дальше «Поправка по разрыву». Снаряд Д-30 ветер не сносит.<br>
Зоны, базы, ретрансляторы и склады — точные координаты из сценария WIU_Hardcore_Novoivanivka 0.0.10; названия — с карты мода.<br>
` : `«Позиции Д-30» — места, которые меньше всего видно с баз, дорог и высот, ровные, рядом с лесом или домами и с подъездом от дороги, дальше 400 м от сейфзон; ЮЗ — южный берег, СВ — северный.<br>
«Игровая» — карта из мода, «Объём» — вид сверху: текстура земли, крыши, постройки и деревья по 3D-моделям игры, с тенями.<br>
Красные зоны (правила WIU_Core): сплошная рамка — сейфзона главной базы; штриховка 200 м — подступы (противник не спавнится и не строит, через 30 с виден на карте); пунктир 400 м — орудие, миномёт или дрон ближе этой линии к любой зоне урона не наносят.<br>
Точки карты (базы, оперативные базы, ретрансляторы) — точные координаты из сценария WIU_Krynki_Conflict; остальные ориентиры — из объектов мода карты. Позывные баз меняются каждую игру, их здесь нет; ✎ в «Я здесь» — своё название.<br>
`) + `Миномёт, замок и цели сохраняются: в аккаунте claude.ai (видно с телефона и ПК) или, если аккаунт недоступен, в этом браузере.`;
buildWeaponUI();
renderTable(); drawHex(); drawRoads(); drawPlaces(); drawGrid(); update(false);
loadHM().then(() => update(false)).catch(err => { note('Высоты не загрузились (' + err.message + ') — вводи h вручную.'); });
