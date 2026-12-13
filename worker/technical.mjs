// Descriptive, completed daily observations only. No intraday reconstruction,
// unrelated fund portfolio constituents, execution, or reversal predictions.
import { analyzeSeries } from './analysis.mjs';

const mean = xs => xs.reduce((s, x) => s + x, 0) / xs.length;
const fix = (n, digits = 8) => Number(n.toFixed(digits));
const price = n => Number.isFinite(n) && n > 0 && n <= 1e10;
const volume = n => Number.isFinite(n) && n >= 0 && n <= 1e13;
const bar = p => [p.o,p.h,p.l,p.close].every(price) &&
  p.l <= Math.min(p.o,p.close) && Math.max(p.o,p.close) <= p.h;
const numeric = n => typeof n === 'number' ? n :
  typeof n === 'string' && /^\d+(?:\.\d+)?$/.test(n) ? Number(n) : NaN;

// Tencent qfqday and Eastmoney f51..f56: day, open, close, high, low, volume.
// Do not discard a valid close just because one optional field is absent.
export function stockRow(r) {
  if (!Array.isArray(r)) return [];
  const [date,open,close,high,low,v] = r;
  const extras = {o:numeric(open), h:numeric(high), l:numeric(low)};
  const fields = bar({...extras,close:numeric(close)}) ? extras : {};
  if (volume(numeric(v))) fields.volume = numeric(v);
  return [date,close,false,fields];
}

// EMA starts from the first complete SMA, not from a partial period.
function ema(xs, period) {
  const out = Array(xs.length).fill(null);
  if (xs.length >= period) {
    out[period-1] = mean(xs.slice(0,period));
    for (let i=period; i<xs.length; i++)
      out[i] = out[i-1] + 2/(period+1)*(xs[i]-out[i-1]);
  }
  return out;
}

function macdSeries(xs) {
  const fast = ema(xs,12), slow = ema(xs,26);
  const dif = slow.slice(25).map((s,i) => fast[i+25]-s);
  const dea = ema(dif,9);
  return xs.map((_,i) => i<33 ? null : {
    dif:fix(dif[i-25]), dea:fix(dea[i-25]),
    histogram:fix(2*(dif[i-25]-dea[i-25]))
  });
}

function position(last,low,high) {
  return last > high ? 'above' : last < low ? 'below' : 'inside';
}
const labels = {above:'高于上沿', below:'低于下沿', inside:'位于区间内'};

function channel(ps, n) {
  const prev = ps.slice(-n-1,-1);
  if (prev.length < n || !prev.every(bar)) return null;
  const upper = Math.max(...prev.map(p=>p.h)), lower = Math.min(...prev.map(p=>p.l));
  return {upper,lower,from:prev[0].date,through:prev.at(-1).date,
    position:position(ps.at(-1).close,lower,upper)};
}

// Wilder ATR and plain rolling N are distinct after the first 20 true ranges.
function ranges(ps) {
  const tr = [];
  for (let i=ps.length-1; i>0 && bar(ps[i]); i--) {
    const {h,l} = ps[i], previous = ps[i-1].close;
    tr.push(Math.max(h-l,Math.abs(h-previous),Math.abs(l-previous)));
  }
  if (tr.length < 20) return null;
  tr.reverse();
  let atr = mean(tr.slice(0,20));
  for (const x of tr.slice(20)) atr = (19*atr+x)/20;
  return {atr20:fix(atr),n20:fix(mean(tr.slice(-20))),tr:fix(tr.at(-1))};
}

function flow(ps) {
  // A missing volume starts a new segment, never an artificial zero.
  const start = ps.findLastIndex(p=>!volume(p.volume))+1;
  if (ps.length-start<6) return null;
  const avg = mean(ps.slice(-6,-1).map(p=>p.volume));
  let obv = 0, delta5 = 0;
  for (let i=start+1; i<ps.length; i++) {
    const increment = Math.sign(ps[i].close-ps[i-1].close)*ps[i].volume;
    obv += increment;
    if (i>=ps.length-5) delta5 += increment;
  }
  return {volumeRatio5:avg>0 ? fix(ps.at(-1).volume/avg,4) : null,
    obv:fix(obv,3), obvDelta5:fix(delta5,3), obvFrom:ps[start].date};
}

// A strict local extremum needs TWO later observations. No tie-breaking on
// outer bars: the daily series does not reveal which extreme happened first.
function geometry(ps, useBars, macd) {
  const high = p => useBars ? p.h : p.close, low = p => useBars ? p.l : p.close;
  const pivots = [], chain = [];
  for (let i=2; i<ps.length-2; i++) {
    const p = ps[i], others = [ps[i-2],ps[i-1],ps[i+1],ps[i+2]];
    const peak = others.every(q=>high(p)>high(q));
    const trough = others.every(q=>low(p)<low(q));
    if (peak===trough) continue;
    const point = {date:p.date,confirmedAt:ps[i+2].date,type:peak?'peak':'trough',price:peak?high(p):low(p)};
    pivots.push(point);
    const prior = chain.at(-1);
    if (prior?.type===point.type) {
      if (peak ? point.price<=prior.price : point.price>=prior.price) continue;
      chain.pop();
    }
    chain.push({...point,i});
  }
  // Use the last three completed alternating legs. Their intersection is
  // descriptive, not a certified Chan pattern or a price target.
  const structure = {basis:useBars?'ohlc':'close',pivots,overlap:null,shape:null,areas:null};
  if (chain.length<4) return structure;
  const last = chain.slice(-4);
  const [h1,h2] = last.filter(p=>p.type==='peak').map(p=>p.price);
  const [l1,l2] = last.filter(p=>p.type==='trough').map(p=>p.price);
  const upper = Math.min(h1,h2), lower = Math.max(l1,l2);
  if (upper>lower) structure.overlap = {upper,lower,position:position(ps.at(-1).close,lower,upper)};
  structure.shape = h1>h2 && l1<l2 && upper>lower ? '峰降谷升，区间收敛' :
    h1<h2 && l1>l2 ? '峰升谷降，区间扩展' :
    h1<h2 && l1<l2 ? '峰谷同步抬高' : h1>h2 && l1>l2 ? '峰谷同步降低' : '峰谷方向未明';
  const [a,b,c,d] = last;
  const sign = d.type==='peak'?1:-1;
  if (macd[a.i+1] && [b.price-a.price,d.price-c.price].every(x=>x*sign>0)) {
    const area = (u,v) => fix(macd.slice(u.i+1,v.i+1).reduce((s,x)=>s+Math.max(0,sign*x.histogram),0));
    const previous = area(a,b), latest = area(c,d);
    structure.areas = {previous,latest,direction:sign===1?'up':'down',
      weakened:previous>latest && (d.price-b.price)*sign>0};
  }
  return structure;
}

export function analyzeTechnical(points,{kind='fund',now=Date.now()}={}) {
  // Reuse the site's Shanghai close cutoff, date validation, recency,
  // anomalous jumps and corporate-action gates even for standalone calls.
  const base = analyzeSeries(points,{kind,now});
  const out = {status:base.status,asOf:base.asOf,entries:[],warnings:[],metrics:{},pivots:[]};
  const {warnings,metrics} = out;
  const add = (title,value,detail) => out.entries.push({title,value:String(value),detail});
  if (!['ok','flat'].includes(base.status)) {
    warnings.push(base.summary);
    return out;
  }
  if (base.status==='flat') warnings.push(base.summary);
  const stock = kind==='stock';
  const map = new Map();
  for (const p of points) {
    if (p.date>base.asOf) continue;
    const prior = map.get(p.date);
    if (stock && prior && ['o','h','l','volume'].some(k=>prior[k]!==p[k])) {
      warnings.push('同日开高低或成交量不一致，暂停日线指标。');
      return {...out,status:'invalid'};
    }
    map.set(p.date,{...p,corporateAction:!!(p.corporateAction||prior?.corporateAction)});
  }
  const rows = [...map.values()].sort((a,b)=>a.date.localeCompare(b.date)).slice(-160);
  let start = 0, longGap = false;
  for (let i=rows.length-1; i>0; i--) {
    const gap = (Date.parse(rows[i].date)-Date.parse(rows[i-1].date))/86400000;
    if (rows[i].corporateAction || gap>14 ||
      Math.abs(rows[i].close/rows[i-1].close-1)>=(stock?0.205:0.10)-1e-10) {
      start=i;
      warnings.push('较早历史存在长缺口、分红折算或异常跳变，仅从 '+rows[i].date+' 起计算。');
      break;
    }
    if (gap>7) longGap=true;
  }
  if (longGap) warnings.push('存在较长休市或缺测，周期按有效观测计数，不填补缺口。');
  const ps = rows.slice(start), macd = macdSeries(ps.map(p=>p.close));
  metrics.macd = macd.at(-1);
  if (metrics.macd) {
    const {dif,dea,histogram} = metrics.macd;
    const fmt = v=>v.toFixed(stock?4:6);
    add('MACD · 12 / 26 / 9','柱 '+fmt(histogram),'DIF '+fmt(dif)+'，DEA '+fmt(dea)+'。均值初始化，柱为 2 × (DIF − DEA)。');
  } else warnings.push('MACD 需要至少 34 个可比收盘价或已披露净值。');

  if (stock) {
    const tr = ranges(ps);
    if (tr) {
      Object.assign(metrics,tr);
      add('真实波幅 ATR20',tr.atr20.toFixed(3),'Wilder 平滑；近 20 期真实波幅的简单均值 N 为 '+tr.n20.toFixed(3)+'。');
    } else warnings.push('ATR20 需最近 20 根完整日线及首根前收，不用收盘差代替。');
    for (const n of [20,55]) {
      const dc = channel(ps,n);
      metrics['donchian'+n] = dc;
      if (dc) add('唐奇安通道 · '+n+' 日',dc.lower+' – '+dc.upper,'不含最新日，按日内高低价计算。最新收盘价'+labels[dc.position]+'。');
      else warnings.push('缺少最新日之前 '+n+' 根完整日线，未计算该通道。');
    }
    const v = flow(ps);
    if (v) {
      Object.assign(metrics,v);
      if (v.volumeRatio5!=null) add('日成交量比',v.volumeRatio5.toFixed(2)+' 倍','当日成交量 ÷ 此前 5 日均量，不是盘中量比。');
      else warnings.push('此前 5 日均量为零，未计算成交量比。');
      add('OBV · 近 5 日变化',(v.obvDelta5>0?'+':'')+v.obvDelta5,
        '按源成交量单位，涨加跌减，平收不变。自 '+v.obvFrom+' 起以 0 为基准，累计 '+v.obv+'。');
    } else warnings.push('缺少连续 6 日有效成交量，未计算日成交量比和 OBV 变化。');
  } else warnings.push('单位净值没有开高低和成交量，不计算 ATR、唐奇安通道或量价指标。');

  const useBars = stock && ps.every(bar);
  const {basis,pivots,shape,overlap,areas} = geometry(ps,useBars,macd);
  Object.assign(metrics,{pivotBasis:basis,shape,overlap,areas});
  out.pivots = pivots;
  const label = useBars?'日线高低价':stock?'收盘价':'已披露净值';
  const last = pivots.at(-1);
  if (last) {
    add(label+' · 局部峰谷',(last.type==='peak'?'峰 ':'谷 ')+last.price,
      last.date+' 的局部极值于 '+last.confirmedAt+' 确认，左右各比较 2 期。');
  } else warnings.push(label+'序列尚无两侧各 2 期确认的独立峰谷。');
  if (last && !shape) warnings.push('需至少 4 个交替峰谷才能比较三段结构。');
  if (shape) add('三段结构',shape,overlap ?
    '最近三段重叠区间 '+overlap.lower+' – '+overlap.upper+'，最新值'+labels[overlap.position]+'。' :
    '最近三段没有正宽度的共同区间。');
  if (areas) add('同向 MACD 柱面积',fix(areas.previous,6)+' → '+fix(areas.latest,6),
    '最近两段'+(areas.direction==='up'?'上行正柱':'下行负柱')+'绝对值之和。'+
    (areas.weakened?'价格创新极值而柱面积减小。':'未观察到创新极值同时面积缩小。')+'段长不同会影响比较。');
  warnings.push('峰谷与重叠区只描述已确认的日线结构，不预测反转，也不推算分钟信号。');
  return out;
}
