'use strict';
/* Maps of the calculator. The choice comes from the address (?map=novy) or, without it, from the last visit.
   Each map has its own folder (base), its own saved state (key) and its own rules; the ballistic tables are shared. */
window.MAPS = {
  krynki: { name: 'Крынки', title: 'KRYNKI', server: 'WIU #1 · Conflict', size: 4352, base: '', key: 'm252k-map', doc: 'state', ground: true },
  novy: { name: 'Новоивановка', title: 'НОВОИВАНОВКА', server: 'WIU #2 · Hardcore «Соты»', size: 4096, base: 'novy/', key: 'm252k-map-novy', doc: 'state-novy', ground: false },
};
(function () {
  const KEY = 'm252k-which';
  let id = null;
  try { id = new URLSearchParams(location.search).get('map'); } catch (e) {}
  if (!window.MAPS[id]) try { id = localStorage.getItem(KEY); } catch (e) {}
  if (!window.MAPS[id]) id = 'krynki';
  try { localStorage.setItem(KEY, id); } catch (e) {}
  window.MAPCFG = Object.assign({ id }, window.MAPS[id]);
  window.switchMap = to => {
    if (!window.MAPS[to] || to === id) return;
    try { localStorage.setItem(KEY, to); } catch (e) {}
    location.href = location.pathname + '?map=' + to;
  };
  // Script tags also work when index.html is opened directly from disk.
  window.loadMapData = name => new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = window.MAPCFG.base + 'data/' + name + '.js';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(script.src));
    document.head.append(script);
  });
  window.decodeBytes = text => {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text);
    const raw = atob(text), bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  };
  window.ROOFS_BASE = window.ROOFS_BASE || window.MAPCFG.base + 'data/';
})();
