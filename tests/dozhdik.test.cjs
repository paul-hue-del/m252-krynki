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
  assert.equal(context.window.DOZHDIK_T.TABLE.r[0].length, 19);
  elevations.forEach((elevation, i) => {
    const result = solve(1600 + 200 * i);
    assert.equal(result.best.el, elevation);
    assert.ok(Math.abs(result.best.tof - times[i]) < 1e-9);
    assert.equal(result.best.disp, 100);
    assert.equal(result.best.de, null);
  });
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
