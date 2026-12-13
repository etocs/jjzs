import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSeries } from '../worker/analysis.mjs';

// Deterministic synthetic weekday fixtures; do not depend on live markets.
const friday = '2026-12-11';
const options = { kind: 'stock', now: friday };
const fundOptions = { ...options, kind: 'fund' };
const day = 86400000;
const shift = (date, delta) => new Date(Date.parse(date) + delta * day).toISOString().slice(0, 10);
function series(n = 21, price = i => 10 + i / 10) {
  const rows = [];
  for (let d = friday; rows.length < n; d = shift(d, -1)) {
    if (![0, 6].includes(new Date(d).getUTCDay())) {
      rows.unshift({ date: d, close: price(n - rows.length - 1) });
    }
  }
  return rows;
}
function blocked(rows, status, opts = options) {
  const result = analyzeSeries(rows, opts);
  assert.equal(result.status, status, result.summary);
  assert.equal(result.metrics, null);
  assert.equal(result.scenario, null);
  assert.equal(result.levels, null);
  assert.equal(result.trend, '暂不判断');
  assert.ok(result.summary);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  return result;
}

test('minimum comparable series: trailing measures and channel exclude current from its own breakout', () => {
  const a = analyzeSeries(series(), options);
  assert.equal(a.status, 'ok');
  assert.equal(a.asOf, friday);
  assert.equal(a.last, 12);
  assert.equal(a.unit, '元/股');
  assert.equal(a.trend, '偏强');
  assert.deepEqual(a.metrics, {
    ma5: 11.8, ma10: 11.55, ma20: 11.05, ma60: null,
    change1Pct: 0.8403, momentum5Pct: 4.3478, momentum20Pct: 20,
    volatility20Pct: 0.0492, drawdown20Pct: 0,
    previousLow20: 10, previousHigh20: 11.9, breakout: 'above',
  });
  assert.equal(a.sampling.used, 21);
  assert.equal(a.sampling.maxGapDays, 3);
  assert.equal(a.sampling.spanDays, 28);
  assert.equal(a.levels.buy.low, 10);
  assert.equal(a.levels.buy.high, 10.48);
  assert.equal(a.levels.buy.high, a.levels.watch.low);
  assert.equal(a.levels.watch.high, a.levels.exit.low);
  assert.equal(a.levels.exit.high, 11.9);
  for (const level of Object.values(a.levels)) {
    assert.ok(level.low < level.high && level.trigger && level.invalidation);
  }
  const changed = series();
  changed.at(-1).close = 11.1;
  const b = analyzeSeries(changed, options);
  assert.equal(b.trend, '震荡');
  assert.equal(b.metrics.breakout, 'inside');
  assert.deepEqual(a.levels, b.levels);
  changed.at(-1).close = 11.9;
  assert.equal(analyzeSeries(changed, options).metrics.breakout, 'inside');
});

test('60 observations, declining series and negative current drawdown', () => {
  const a = analyzeSeries(series(60, i => 20 - i / 10), options);
  assert.equal(a.trend, '偏弱');
  assert.equal(a.metrics.ma60, 17.05);
  assert.equal(a.metrics.ma20, 15.05);
  assert.equal(a.metrics.breakout, 'below');
  assert.equal(a.metrics.drawdown20Pct, Number(((14.1 / 16.1 - 1) * 100).toFixed(4)));
  assert.equal(a.metrics.previousLow20, 14.2);
  assert.equal(a.sampling.count, 60);
  assert.equal(a.sampling.used, 21);
});

test('sample log volatility and neutral five-observation RMS stress have distinct calculations', () => {
  const a = analyzeSeries(series(21, i => i % 2 ? 102 : 100), options);
  const step = Math.log(1.02);
  assert.equal(a.metrics.volatility20Pct, Number((100 * step * Math.sqrt(20 / 19)).toFixed(4)));
  assert.equal(a.scenario.horizon, 5);
  assert.equal(a.scenario.base, 100);
  assert.equal(a.scenario.low, Number((100 * Math.exp(-step * Math.sqrt(5))).toFixed(2)));
  assert.equal(a.scenario.high, Number((100 * Math.exp(step * Math.sqrt(5))).toFixed(2)));
  assert.match(a.scenario.method, /非概率区间/);
  assert.equal(a.metrics.momentum20Pct, 0);
  assert.equal(a.trend, '震荡');
});

test('published fund NAV has suitable precision, no implication of an executable subscription price', () => {
  const a = analyzeSeries(series(21, i => 1 + i / 1000), fundOptions);
  assert.equal(a.status, 'ok');
  assert.equal(a.kind, 'fund');
  assert.match(a.unit, /份/);
  assert.equal(a.metrics.ma20, 1.0105);
  assert.equal(a.metrics.momentum20Pct, 2);
  assert.equal(a.scenario.low, 1.0177);
  assert.match(a.warnings.join(' '), /申赎.*费用/);
  assert.match(a.levels.buy.trigger, /单位净值/);
  assert.doesNotMatch(a.summary, /收盘价/);
});

test('Shanghai snapshot omits intraday bars and future records, even if their values are malformed', () => {
  const rows = series(22);
  rows.push({ date: '2026-12-14', close: NaN });
  const before = analyzeSeries(rows, { ...options, now: '2026-12-11T07:04:59Z' });
  const reference = analyzeSeries(rows.slice(0, -2), options);
  assert.equal(before.sampling.ignoredIncomplete, 1);
  assert.equal(before.sampling.ignoredFuture, 1);
  assert.equal(before.asOf, '2026-12-10');
  for (const key of ['trend', 'summary', 'scenario', 'levels', 'metrics']) {
    assert.deepEqual(before[key], reference[key]);
  }
  const after = analyzeSeries(rows, { ...options, now: new Date('2026-12-11T15:05:00+08:00') });
  assert.equal(after.asOf, friday);
  assert.equal(after.last, 12.1);
  assert.equal(after.sampling.ignoredIncomplete, 0);
  assert.equal(after.sampling.ignoredFuture, 1);
});

test('Friday to Monday stays available; stock and fund cutoffs differ, in Shanghai calendar days', () => {
  const rows = series();
  const at = now => analyzeSeries(rows, { ...options, now });
  assert.equal(at(Date.parse('2026-12-14T15:59:59Z')).sampling.ageDays, 3);
  assert.equal(at('2026-12-14T15:59:59Z').status, 'ok');
  const old = blocked(rows, 'stale', { ...options, now: '2026-12-14T16:00:00Z' });
  assert.equal(old.asOf, friday);
  assert.equal(old.sampling.ageDays, 4);
  assert.equal(analyzeSeries(rows, { ...fundOptions, now: '2026-12-16' }).status, 'ok');
  blocked(rows, 'stale', { ...fundOptions, now: '2026-12-17' });
});

test('input order and exact duplicates do not change signals or mutate the caller', () => {
  const rows = series();
  const input = Object.freeze([rows[4], ...rows.slice().reverse()].map(Object.freeze));
  const a = analyzeSeries(input, options);
  assert.equal(a.sampling.duplicates, 1);
  assert.equal(a.sampling.count, 21);
  assert.deepEqual(a.metrics, analyzeSeries(rows, options).metrics);
  blocked([...rows, { ...rows[4], close: 9 }], 'invalid');
  blocked([...series(20), ...series(20)], 'insufficient');
  blocked([], 'insufficient');
});

test('invalid time, calendar dates, unsupported kind or bad quotations never produce levels', () => {
  for (const now of [null, NaN, '2026-02-30', '2026-02-30T12:00:00Z', '2026-12-11T15:00:00', new Date(NaN)]) {
    blocked(series(), 'invalid', { ...options, now });
  }
  for (const close of [0, -1, NaN, Infinity, Number.MAX_VALUE, null, '11.2', undefined]) {
    blocked([...series(), { date: friday, close }], 'invalid');
  }
  blocked([...series(), { date: '2026-02-30', close: 1 }], 'invalid');
  blocked(null, 'invalid');
  blocked(series(), 'invalid', { ...options, kind: 'unknown' });
});

test('irregular sampling or long suspensions block recent analysis, old gaps suppress only MA60', () => {
  const sparse = series().map((p, i) => ({ ...p, date: shift(friday, (i - 20) * 3) }));
  blocked(sparse, 'irregular');
  const gap = series();
  gap[0].date = shift(gap[0].date, -8);
  blocked(gap, 'irregular');
  const long = series(60);
  long[0].date = shift(long[0].date, -9);
  const a = analyzeSeries(long, options);
  assert.equal(a.status, 'ok');
  assert.equal(a.metrics.ma60, null);
  assert.match(a.warnings.join(' '), /60/);
});

test('obvious discontinuities, distribution/split flags, and near-constant data are gated', () => {
  const split = series();
  split.at(-1).close /= 2;
  blocked(split, 'anomaly');
  const nav = series(21, i => i === 20 ? 0.90 : 1);
  blocked(nav, 'anomaly', fundOptions);
  const flagged = series();
  flagged[8].corporateAction = true;
  blocked(flagged, 'anomaly', fundOptions);
  blocked(series(21, () => 1), 'flat', fundOptions);
  blocked(series(21, i => i > 15 ? 10 : 10 + i / 10), 'flat');
  blocked(series(21, i => 10 + i * 0.0022), 'flat');
  blocked(series(21, i => 100 + (i % 2) / 100), 'flat');
});

test('bounded deterministic series remain serializable, ordered and positive across both instruments', () => {
  for (const opts of [fundOptions, options]) {
    for (let k = 1; k <= 40; k++) {
      const rows = series(21 + k, i => Number((100 + 2 * Math.sin(i * k / 8)).toFixed(2)));
      const a = analyzeSeries(rows, opts);
      assert.equal(a.status, 'ok');
      assert.ok(a.scenario.low > 0 && a.scenario.low < a.last && a.scenario.high > a.last);
      assert.deepEqual(JSON.parse(JSON.stringify(a)), a);
      assert.deepEqual(analyzeSeries(rows, opts), a);
    }
  }
});
