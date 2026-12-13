// Daily mainland stocks (comparable, forward-adjusted closes) or published
// open-end fund unit NAVs. No intraday estimates, fills, order or I/O paths.
const DAY = 86_400_000;
const CN_OFFSET = 8 * 3_600_000;
const CLOSE = (15 * 60 + 5) * 60_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const WINDOW = 20;
const HORIZON = 5;

function epochDay(iso) {
  if (typeof iso !== 'string' || !DATE.test(iso)) return NaN;
  const ms = Date.parse(iso + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === iso ? ms / DAY : NaN;
}

// Date-only means end of that Shanghai calendar day. For intraday use pass
// epoch milliseconds, Date or an ISO instant with an explicit time zone.
function clock(now) {
  if (typeof now === 'string' && DATE.test(now)) return epochDay(now) * DAY + DAY - 1;
  let ms;
  if (now instanceof Date) ms = now.getTime();
  else if (typeof now === 'number') ms = now;
  else if (typeof now === 'string' && Number.isFinite(epochDay(now.slice(0, 10))) && /T.+(?:Z|[+-]\d\d:\d\d)$/.test(now)) ms = Date.parse(now);
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? ms + CN_OFFSET : NaN;
}

const mean = xs => xs.reduce((sum, x) => sum + x, 0) / xs.length;
const square = x => x * x;
const round = (x, digits) => {
  const scale = 10 ** digits;
  const magnitude = Math.abs(x);
  return Math.sign(x) * Math.round((magnitude + Number.EPSILON * magnitude) * scale) / scale || 0;
};
const pct = x => round(x * 100, 4);

// Recent gaps are not backfilled. These are conservative quality screens, not
// an exchange calendar or a detector of every ex-dividend / split event.
function quality(rows, fund) {
  let maxGapDays = 0;
  let biggestMove = 0;
  for (let i = 1; i < rows.length; i++) {
    maxGapDays = Math.max(maxGapDays, rows[i].day - rows[i - 1].day);
    biggestMove = Math.max(biggestMove, Math.abs(rows[i].close / rows[i - 1].close - 1));
  }
  const spanDays = rows.length ? rows.at(-1).day - rows[0].day : 0;
  const irregular = maxGapDays > 7 || spanDays > (rows.length - 1) * 1.9;
  const anomaly = rows.some(r => r.corporateAction) || biggestMove >= (fund ? 0.10 : 0.205) - 1e-10;
  return { maxGapDays, spanDays, irregular, anomaly };
}

/**
 * All percentages are percentage points, not fractions. No point-in-time
 * backtest: upstream adjusted series may be restated after a corporate action.
 */
export function analyzeSeries(points, { kind = 'fund', now = Date.now() } = {}) {
  const fund = kind === 'fund';
  const digits = fund ? 4 : 2;
  const price = x => round(x, digits);
  const field = fund ? '单位净值' : '收盘价';
  const time = clock(now);
  const today = Math.floor(time / DAY);
  const sampling = {
    count: 0, from: null, windowFrom: null, ageDays: null, maxGapDays: null, spanDays: null,
    required: WINDOW + 1, used: 0, ignoredFuture: 0, ignoredIncomplete: 0, duplicates: 0,
  };
  const warnings = [fund
    ? '单位净值变动不含分红再投。场外申赎按适用开放日的净值和费用确认，观察区不是可锁定的成交价。'
    : '请核对复权口径与除权除息公告。前复权历史价格可能重算，观察区不是实时成交价。'];
  const result = {
    status: 'ok', kind: fund ? 'fund' : 'stock', asOf: null, last: null,
    unit: fund ? '净值/份（原币）' : '元/股', trend: '暂不判断', trendMethod: null, summary: '',
    sampling, metrics: null, scenario: null, levels: null, levelMethod: null, warnings,
  };
  const stop = (status, summary) => ({ ...result, status, summary });

  if (!fund && kind !== 'stock') {
    return { ...stop('invalid', '不支持的标的类别。'), kind: null, unit: null, warnings: [] };
  }
  if (!Array.isArray(points) || !Number.isFinite(time)) {
    return stop('invalid', '无法确认数据或截止时间。');
  }

  const map = new Map();
  for (const row of points) {
    const day = epochDay(row?.date);
    if (!Number.isFinite(day)) return stop('invalid', '存在无效日期，请核对数据源。');
    if (day > today) { sampling.ignoredFuture++; continue; }
    if (day === today && time - today * DAY < CLOSE) { sampling.ignoredIncomplete++; continue; }
    const value = row.close;
    if (!Number.isFinite(value) || value < 10 ** -digits || value > 1e10) {
      return stop('invalid', '存在缺失或异常的' + field + '，请核对数据源。');
    }
    const prev = map.get(day);
    if (prev) {
      if (prev.close !== value) return stop('invalid', '同一日期的' + field + '存在冲突。');
      sampling.duplicates++;
    }
    map.set(day, { day, date: row.date, close: value, corporateAction: !!(row.corporateAction || prev?.corporateAction) });
  }

  const sorted = [...map.values()].sort((a, b) => a.day - b.day);
  const recent = sorted.slice(-sampling.required);
  const latest = recent.at(-1);
  const check = quality(recent, fund);
  result.asOf = latest?.date ?? null;
  result.last = latest?.close ?? null;
  Object.assign(sampling, {
    count: sorted.length, from: sorted[0]?.date ?? null, used: recent.length,
    windowFrom: recent[0]?.date ?? null, ageDays: latest ? today - latest.day : null,
    maxGapDays: check.maxGapDays, spanDays: check.spanDays,
  });
  if (sampling.ignoredIncomplete) warnings.push('未计入北京时间 15:05 前的当日观测。');
  if (sampling.ignoredFuture) warnings.push('已排除截止日之后的记录。');
  if (recent.length < sampling.required) {
    return stop('insufficient', '需要至少 21 个不同日期的有效观测，目前有 ' + recent.length + ' 个。');
  }
  if (sampling.ageDays > (fund ? 5 : 3)) {
    return stop('stale', '最新' + field + '距今已有 ' + sampling.ageDays + ' 个自然日，暂停趋势和区间分析。');
  }
  if (check.irregular) return stop('irregular', '近期观测间隔过长或过于稀疏，未插值或外推。');
  if (check.anomaly) {
    return stop('anomaly', fund
      ? '近期有异常跳变或分红折算标记，请核对净值与基金公告。'
      : '近期有异常跳变或公司行动标记，请先核对复权与停复牌信息。');
  }
  if (check.maxGapDays > 4) warnings.push('近期有较长休市或缺测，按相邻观测计算，不按自然日推算。');

  const xs = recent.map(r => r.close);
  const last = latest.close;
  const prior = xs.slice(0, -1); // exclude the current close from its own breakout test
  const low = Math.min(...prior);
  const high = Math.max(...prior);
  const span = high - low;
  if (span < 4 * 10 ** -digits - 1e-10) {
    return stop('flat', '前 20 次观测的变动过小，无法可靠区分上下沿。');
  }

  const r = prior.map((p, i) => Math.log(xs[i + 1] / p));
  // Neutral, symmetric log shocks. RMS includes drift, unlike the sample SD
  // reported below. sqrt(horizon) is a scaling assumption, not a coverage claim.
  const shock = Math.sqrt(HORIZON * mean(r.map(square)));
  const downside = price(last * Math.exp(-shock));
  const upside = price(last * Math.exp(shock));
  if (xs.slice(-5).every(value => value === last) || downside >= price(last) || upside <= price(last)) {
    return stop('flat', '最近连续观测相同或波幅不足，暂停情景和区间分析。');
  }
  const average = mean(r);
  const sigma = Math.sqrt(r.reduce((sum, x) => sum + square(x - average), 0) / (r.length - 1));
  const change = n => last / xs.at(-1 - n) - 1;
  const ma = n => mean(xs.slice(-n));
  const ma5 = ma(5), ma20 = ma(20);
  let ma60 = null;
  if (sorted.length >= 60) {
    const longer = sorted.slice(-60);
    const history = quality(longer, fund);
    if (!history.irregular && !history.anomaly) ma60 = mean(longer.map(p => p.close));
  }
  if (ma60 === null) warnings.push('缺少连续、可比的 60 次观测，仅用短期均线和动量判断。');

  const breakout = last > high ? 'above' : last < low ? 'below' : 'inside';
  const direction = [last - ma20, ma5 - ma20, change(5), change(20)];
  if (ma60 !== null) direction.push(ma20 - ma60);
  result.trend = direction.every(x => x > 0) ? '偏强' : direction.every(x => x < 0) ? '偏弱' : '震荡';
  result.trendMethod = '最新值和 5 期均线高于 20 期均线、5 和 20 期变动均为正' +
    (ma60 === null ? '' : '、20 期均线高于 60 期均线') + '时为偏强；各项均反向为偏弱，其余为震荡。';
  result.metrics = {
    ma5: round(ma5, digits + 2), ma10: round(ma(10), digits + 2), ma20: round(ma20, digits + 2),
    ma60: ma60 === null ? null : round(ma60, digits + 2),
    change1Pct: pct(change(1)), momentum5Pct: pct(change(5)), momentum20Pct: pct(change(20)),
    volatility20Pct: pct(sigma), drawdown20Pct: pct(last / Math.max(high, last) - 1),
    previousLow20: low, previousHigh20: high, breakout,
  };
  const position = { above: '高于前 20 次观测的上沿', below: '低于前 20 次观测的下沿', inside: '仍在前 20 次观测范围内' };
  result.summary = field + position[breakout] + '。近 5 / 20 期分别变动 ' +
    pct(change(5)) + '% / ' + pct(change(20)) + '%，历史走势' + result.trend + '。';

  result.scenario = {
    horizon: HORIZON, low: downside, base: last, high: upside,
    method: '未来 5 次观测的压力情景：最新值 × exp(±√(5 × 近 20 期对数变动平方均值))，中性情景保持不变。非概率区间，未经预测验证。',
  };
  const lower = price(low + span / 4);
  const upper = price(high - span / 4);
  result.levels = {
    buy: {
      low, high: lower,
      trigger: field + '回落至下沿区，下一期升回中段，再观察是否企稳。',
      invalidation: field + '跌破前低，企稳条件失效。',
    },
    watch: {
      low: lower, high: upper,
      trigger: field + '在中段波动，等待方向明确，留意与 20 期均线的相对位置。',
      invalidation: '连续两期处于中段之外，重新评估区间。',
    },
    exit: {
      low: upper, high,
      trigger: field + '进入上沿区后，下一期回落到该区下方，留意转弱风险。',
      invalidation: field + '突破前高，上沿回落条件失效。',
    },
  };
  result.levelMethod = '不含最新值的前 20 次观测，按高低差划分下 25%、中 50%、上 25%。仅供观察，不是最优买卖价。';
  warnings.push('均线和动量只描述过去；单期波动未年化，未来可能超出情景范围。');
  return result;
}
