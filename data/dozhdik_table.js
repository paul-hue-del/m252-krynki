'use strict';
// User-provided in-game sheet, named «Дождик» by the user.
// Columns: distance (m), elevation (sheet mils), time (s), descent angle theta-c (degrees).
// Corrected photo supplied by the user. Mean dispersion: 100 m.
// Height uses a first-order tangent estimate at the target; see docs/dozhdik-height.md.
window.DOZHDIK_T = { TABLE: { disp: { 0: 100 }, r: { 0: [
  [1600,148,7.2,8.3], [1800,167,8.1,10.6], [2000,186,9.0,9.7], [2200,205,9.9,11.9],
  [2400,225,10.9,13.1], [2600,245,11.8,15.3], [2800,266,12.8,15.6], [3000,287,13.8,17.9],
  [3200,309,14.8,18.2], [3400,332,15.9,19.7], [3600,356,17.0,21.2], [3800,381,18.1,21.7],
  [4000,407,19.3,24.3], [4200,435,20.6,26.1], [4400,466,21.9,28.0], [4600,500,23.4,30.1],
  [4800,539,25.0,32.5], [5000,586,26.9,35.4], [5200,653,29.6,39.6]
] } } };
window.solveDozhdik = function (range, dh = 0) {
  const rows = window.DOZHDIK_T.TABLE.r[0], min = rows[0][0], max = rows[rows.length - 1][0];
  const row = { ring: 0, ok: false, el: null, tof: null, de: null, disp: window.DOZHDIK_T.TABLE.disp[0], min, max };
  if (!Number.isFinite(range) || range < min || range > max) {
    return { out: [row], best: null, msg: `Нет данных: на фото есть только ${min}–${max} м.` };
  }
  if (!Number.isFinite(dh)) return { out: [row], best: null, msg: 'Для поправки нужны высоты орудия и цели: дождись карты высот или введи их вручную.' };
  const sample = distance => {
    const i = rows.findIndex((r, i) => i < rows.length - 1 && distance >= r[0] && distance <= rows[i + 1][0]);
    const a = rows[i], b = rows[i + 1], t = (distance - a[0]) / (b[0] - a[0]);
    return { el: a[1] + (b[1] - a[1]) * t, tof: a[2] + (b[2] - a[2]) * t, fall: a[3] + (b[3] - a[3]) * t };
  };
  const base = sample(range);
  // Higher target: aim along a trajectory with a longer level-ground range.
  // This is a local tangent approximation, not a simulation of the mod's rocket.
  const equivalentRange = range + dh / Math.tan(base.fall * Math.PI / 180);
  if (equivalentRange < min || equivalentRange > max) {
    return { out: [row], best: null, msg: `С учётом высоты расчёт выходит за таблицу ${min}–${max} м. Нужны дополнительные данные.` };
  }
  const corrected = sample(equivalentRange), el = Math.round(corrected.el);
  Object.assign(row, { ok: true, el, tof: base.tof, baseEl: Math.round(base.el), heightCorrection: el - Math.round(base.el), heightApprox: dh !== 0, equivalentRange });
  // Do not present the time to the equivalent level-ground range as time to the elevated target.
  return { out: [row], best: row, msg: dh !== 0 ? 'Высота ≈ по углу падения · полёт для равных высот · ветер не учтён.' : 'По фото · ветер не учтён. Азимут — в градусах.' };
};
