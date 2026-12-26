const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const context = vm.createContext({ window: {} });
vm.runInContext(fs.readFileSync(path.join(__dirname, '../data/dozhdik_table.js'), 'utf8'), context);
const solve = context.window.solveDozhdik;

test('all 19 readable rows of the corrected game sheet', () => {
  const elevations = [148,167,186,205,225,245,266,287,309,332,356,381,407,435,466,500,539,586,653];
  const times = [7.2,8.1,9,9.9,10.9,11.8,12.8,13.8,14.8,15.9,17,18.1,19.3,20.6,21.9,23.4,25,26.9,29.6];
  const descent = [8.3,10.6,9.7,11.9,13.1,15.3,15.6,17.9,18.2,19.7,21.2,21.7,24.3,26.1,28,30.1,32.5,35.4,39.6];
  assert.equal(context.window.DOZHDIK_T.TABLE.r[0].length, 19);
  elevations.forEach((elevation, i) => {
    const result = solve(1600 + 200 * i);
    assert.equal(result.best.el, elevation);
    assert.ok(Math.abs(result.best.tof - times[i]) < 1e-9);
    assert.equal(result.best.disp, 100);
    assert.equal(result.best.de, null);
    assert.equal(context.window.DOZHDIK_T.TABLE.r[0][i][3], descent[i]);
    assert.equal(result.best.heightApprox, false);
    assert.equal(result.best.heightCorrection, 0);
  });
});

test('higher and lower targets change the angle in opposite directions', () => {
  const up = solve(3000, 50), down = solve(3000, -50);
  assert.equal(up.best.el, 304);
  assert.equal(up.best.baseEl, 287);
  assert.equal(up.best.heightCorrection, 17);
  assert.equal(down.best.el, 271);
  assert.equal(down.best.heightCorrection, -16);
  for (const result of [up, down]) {
    assert.equal(result.best.heightApprox, true);
    assert.equal(result.best.tof, 13.8); // The elevated-target flight time is not known.
    assert.match(result.msg, /полёт для равных высот/);
  }
});

test('sign convention throughout the interior of the sheet', () => {
  for (let range = 1800; range <= 5000; range += 200) {
    const level = solve(range, 0).best;
    assert.ok(solve(range, 10).best.el > level.el);
    assert.ok(solve(range, -10).best.el < level.el);
  }
});

test('height correction cannot extrapolate or use unknown heights', () => {
  for (const [range, dh] of [[1600,-1], [5200,1], [3000,10000], [3000,-10000]]) {
    const result = solve(range, dh);
    assert.equal(result.best, null);
    assert.match(result.msg, /С учётом высоты/);
  }
  for (const dh of [NaN, Infinity, -Infinity, null, '50']) {
    const result = solve(3000, dh);
    assert.equal(result.best, null);
    assert.match(result.msg, /нужны высоты/);
  }
  assert.ok(solve(1600, 0).best);
  assert.ok(solve(5200, 0).best);
});

test('linear interpolation between photographed distances', () => {
  const result = solve(1700);
  assert.equal(result.best.el, 158);
  assert.ok(Math.abs(result.best.tof - 7.65) < 1e-9);
  const lastInterval = solve(5100);
  assert.equal(lastInterval.best.el, 620);
  assert.ok(Math.abs(lastInterval.best.tof - 28.25) < 1e-9);
});

test('no extrapolation and no data from the rejected photo', () => {
  for (const range of [-1, 0, 1599.99, 5200.01, 9800, NaN, Infinity]) {
    const result = solve(range);
    assert.equal(result.best, null);
    assert.equal(result.out[0].ok, false);
    assert.match(result.msg, /1600–5200/);
  }
  assert.equal(solve(4600).best.el, 500);
  assert.equal(solve(4600).best.tof, 23.4);
});
