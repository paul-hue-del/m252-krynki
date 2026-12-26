'use strict';
/* Maps of the calculator. The choice comes from the address (?map=novy) or, without it, from the last visit.
   Each map has its own folder (base), its own saved state (key) and its own rules; the ballistic tables are shared. */
window.MAPS = {
  krynki: { name: 'Крынки', title: 'KRYNKI', server: 'WIU #1 · Conflict', size: 4352, base: '', key: 'm252k-map', doc: 'state', ground: true },
  novy: { name: 'Новоиновка', title: 'НОВОИНОВКА', server: 'WIU #2 · Hardcore «Соты»', size: 4096, base: 'novy/', key: 'm252k-map-novy', doc: 'state-novy', ground: false },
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
  window.ROOFS_BASE = window.ROOFS_BASE || window.MAPCFG.base + 'data/';
})();
