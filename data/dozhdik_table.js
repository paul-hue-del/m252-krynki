'use strict';
// User-provided in-game sheet, named «Дождик» by the user.
// Only fully readable distance/elevation/time rows are included: metres, sheet mils, seconds.
// Corrected photo supplied by the user. Mean dispersion: 100 m.
// Height correction conventions and the mil circle remain unconfirmed; no such corrections are applied.
window.DOZHDIK_T = { TABLE: { disp: { 0: 100 }, r: { 0: [
  [1600,148,7.2], [1800,167,8.1], [2000,186,9.0], [2200,205,9.9],
  [2400,225,10.9], [2600,245,11.8], [2800,266,12.8], [3000,287,13.8],
  [3200,309,14.8], [3400,332,15.9], [3600,356,17.0], [3800,381,18.1],
  [4000,407,19.3], [4200,435,20.6], [4400,466,21.9], [4600,500,23.4],
  [4800,539,25.0], [5000,586,26.9], [5200,653,29.6]
] } } };
window.solveDozhdik = function (range) {
  const rows = window.DOZHDIK_T.TABLE.r[0], min = rows[0][0], max = rows[rows.length - 1][0];
  const row = { ring: 0, ok: false, el: null, tof: null, de: null, disp: window.DOZHDIK_T.TABLE.disp[0], min, max };
  if (!Number.isFinite(range) || range < min || range > max) {
    return { out: [row], best: null, msg: `Нет данных: на фото есть только ${min}–${max} м.` };
  }
  const i = rows.findIndex((r, i) => i < rows.length - 1 && range >= r[0] && range <= rows[i + 1][0]);
  const a = rows[i], b = rows[i + 1], t = (range - a[0]) / (b[0] - a[0]);
  Object.assign(row, { ok: true, el: Math.round(a[1] + (b[1] - a[1]) * t), tof: a[2] + (b[2] - a[2]) * t });
  return { out: [row], best: row, msg: 'По фото · высота и ветер не учтены. Азимут — в градусах.' };
};
