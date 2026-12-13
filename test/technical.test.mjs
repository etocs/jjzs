import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTechnical,stockRow } from '../worker/technical.mjs';

const at = i => new Date(Date.UTC(2026,0,1+i)).toISOString().slice(0,10);
function bars(n,fn=i=>100+i) {
  return Array.from({length:n},(_,i)=>{
    const close = fn(i);
    return {date:at(i),o:close,h:close+1,l:close-1,close,volume:100};
  });
}
const inspect = (ps,opts={})=>analyzeTechnical(ps,{kind:'stock',now:ps.at(-1)?.date,...opts});

test('Tencent and Eastmoney ordered daily fields: validate without filling blanks',()=>{
  const fields = ['2026-05-11','11.2','12.5','13','10','20000.50'];
  const expected = [fields[0],'12.5',false,{o:11.2,h:13,l:10,volume:20000.5}];
  assert.deepEqual(stockRow(fields),expected);
  assert.deepEqual(stockRow(fields.join(',').split(',')),expected);
  assert.deepEqual(stockRow(fields.slice(0,3))[3],{});
  assert.deepEqual(stockRow([...fields.slice(0,3),'12','10','0'])[3],{volume:0});
  assert.deepEqual(stockRow([...fields.slice(0,5),''])[3],{o:11.2,h:13,l:10});
  for (const invalid of ['-',null,'0xA',false,1e50,-1,'NaN'])
    assert.deepEqual(stockRow([fields[0],null,'12.5',13,10,invalid])[3],{});
});

test('12,26,9 SMA seed and doubled histogram; no signal on an incomplete EMA',()=>{
  const line = bars(34);
  assert.equal(inspect(line.slice(0,-1)).metrics.macd,null);
  assert.deepEqual(inspect(line).metrics.macd,{dif:7,dea:7,histogram:0});
  line.at(-1).close++;
  const {dif,dea,histogram} = inspect(line).metrics.macd;
  const shock = 2/13 - 2/27;
  assert.ok(Math.abs(dif-(7+shock))<1e-8);
  assert.ok(Math.abs(dea-(7+shock/9))<1e-8);
  assert.ok(Math.abs(histogram-2*shock*8/9)<1e-8);
});

test('ATR captures overnight gap and differs from a plain rolling mean',()=>{
  const ps = bars(22,i=>i===21?124:100+i);
  ps[1].h=103; ps[1].l=99;
  const {tr,atr20,n20} = inspect(ps).metrics;
  assert.equal(tr,5);
  assert.equal(atr20,2.245);
  assert.equal(n20,2.15);
  delete ps.at(-5).o;
  assert.equal(inspect(ps).metrics.atr20,undefined);
  assert.equal(inspect(ps).metrics.donchian20,null);
});

test('channels use ONLY the prior highs and lows; boundary ties remain inside',()=>{
  const ps = bars(56);
  ps.at(-1).h = 190;
  ps.at(-1).l = 80;
  const dc = inspect(ps).metrics;
  assert.deepEqual(dc.donchian55,{upper:155,lower:99,from:at(0),through:at(54),position:'inside'});
  assert.deepEqual(dc.donchian20,{upper:155,lower:134,from:at(35),through:at(54),position:'inside'});
  assert.equal(inspect(ps.slice(1)).metrics.donchian55,null);
  ps.at(-1).close=156;
  assert.equal(inspect(ps).metrics.donchian20.position,'above');
  ps.at(-1).close=133;
  assert.equal(inspect(ps).metrics.donchian20.position,'below');
  ps[12].l=-3;
  assert.equal(inspect(ps).metrics.donchian55,null);
  assert.equal(inspect(ps).metrics.donchian20.upper,155);
});

test('daily volume ratio excludes latest volume, OBV ignores unchanged closes',()=>{
  const ps = bars(21,i=>i<16?100+i:[116,116,115,116,117][i-16]);
  ps.at(-1).volume=200;
  const {volumeRatio5,obv,obvDelta5} = inspect(ps).metrics;
  assert.equal(volumeRatio5,2);
  assert.equal(obvDelta5,300);
  assert.equal(obv,1800);
  ps[7].volume=null;
  assert.equal(inspect(ps).metrics.obvFrom,at(8));
  for (const p of ps.slice(-6,-1)) p.volume=0;
  assert.equal(inspect(ps).metrics.volumeRatio5,null);
  ps.at(-1).volume=NaN;
  assert.equal(inspect(ps).metrics.obv,undefined);
});

test('two right neighbors are required, no outside-bar ordering or equal-extrema guess',()=>{
  const ps = bars(28,i=>i<24?100+i:[130,125,123,121][i-24]);
  assert.equal(inspect(ps.slice(0,26)).pivots.length,0);
  assert.deepEqual(inspect(ps.slice(0,27)).pivots,[{date:at(24),confirmedAt:at(26),type:'peak',price:131}]);
  ps[24].l=105;
  assert.equal(inspect(ps).pivots.length,0);
  ps[24].l=129; ps[25].h=ps[24].h;
  assert.equal(inspect(ps).pivots.length,0);
});

test('last three alternating legs give a true intersection; MACD areas are nonnegative',()=>{
  const seq = [100,103,107,110,106,103,100,104,106,108,104,103,102,103,104];
  const r = inspect(bars(60,i=>i<45?99+i/100:seq[i-45]));
  assert.equal(r.pivots.length,4);
  assert.equal(r.metrics.shape,'峰降谷升，区间收敛');
  assert.deepEqual(r.metrics.overlap,{lower:101,upper:109,position:'inside'});
  assert.equal(r.metrics.areas.direction,'down');
  assert.ok(r.metrics.areas.previous>=0 && r.metrics.areas.latest>=0);
  assert.ok(r.entries.every(e=>[e.title,e.value,e.detail].every(v=>typeof v==='string' && v.length>0)));
});

test('NAV and legacy close-only snapshots never become synthetic bars or intraday signals',()=>{
  const ps = bars(60);
  for (const r of [inspect(ps,{kind:'fund'}),inspect(ps.map(({date,close})=>({date,close})))]) {
    assert.equal(r.status,'ok');
    assert.equal(r.metrics.pivotBasis,'close');
    assert.ok(r.metrics.macd);
    assert.equal(r.metrics.atr20,undefined);
    assert.equal(r.metrics.obv,undefined);
    assert.ok(!r.metrics.donchian20);
    assert.match(r.warnings.join(' '),/分钟/);
  }
});

test('Shanghai close cutoff, stale, date conflicts, mixed order, action and jump handling',()=>{
  const ps = bars(61);
  const before = at(59)+'T15:04:59+08:00', after = at(59)+'T15:05:00+08:00';
  const reference = inspect(ps.slice(0,59));
  assert.deepEqual(inspect(ps,{now:before}),reference);
  assert.equal(inspect(ps,{now:after}).asOf,at(59));
  assert.deepEqual(inspect(ps.toReversed(),{now:at(60)}),inspect(ps));
  assert.equal(inspect(ps,{now:at(68)}).status,'stale');
  assert.equal(inspect([...ps,{...ps.at(-1),volume:1}]).status,'invalid');
  assert.equal(inspect([...ps,{...ps.at(-1),close:1}]).status,'invalid');
  ps[30].corporateAction=true;
  assert.equal(inspect(ps).metrics.macd,null);
  ps.at(-1).close=999;
  assert.equal(inspect(ps).status,'anomaly');
  assert.deepEqual(inspect(ps).entries,[]);
  assert.equal(inspect([]).status,'insufficient');
});

test('stock adapter preserves OHLCV from each provider and drops the still-open bar',async()=>{
  const {loadMarket} = await import('../worker/market.mjs');
  const input = [['2026-06-05','11.2','12.5','13','10','350.3'],['2026-06-08','12','12.1','13','11','200']];
  const now = Date.parse('2026-06-08T14:15:00+08:00');
  for (const fallback of [false,true]) {
    const fetch = async url => {
      if (url.includes('gtimg.cn') && fallback) return new Response(null,{status:503});
      const data = fallback ? {code:'000001',market:0,name:'示例',klines:input.map(x=>x.join(','))} :
        {sz000001:{qt:{sz000001:['51','示例','000001']},qfqday:input}};
      return new Response(JSON.stringify({data}));
    };
    const m = await loadMarket('stock','000001',{now,fetch});
    assert.deepEqual(m.points,[{date:'2026-06-05',o:11.2,h:13,l:10,close:12.5,volume:350.3}]);
  }
});
