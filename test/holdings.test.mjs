import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {normalizePosition,valuation,totalsByCurrency} from '../web/holdings.js';
const p={code:'110022',cost:1.15,shares:800,currency:'CNY'};
const q={kind:'fund',code:p.code,status:'available',price:1.4,priceKind:'盘中估值',
  observedAt:'2026-12-14T10:01:00+08:00',previousNav:1.25,previousNavDate:'2026-12-11',fresh:true};
const now=Date.parse('2026-12-14T10:02:00+08:00');
test('validates input and retains leading zero, refuses empty cost or invalid quantity',()=>{
  const r=normalizePosition({code:'000001',shares:'42.4',cost:'0',currency:'USD'});
  assert.equal(r.code,'000001');assert.equal(r.shares,42.4);assert.equal(normalizePosition({...p,cost:960,costMode:'total'}).cost,1.2);
  for(const v of [{cost:''},{shares:-1},{shares:'abcdef'},{code:110022},{currency:'JPY'},{shares:null}])assert.equal(normalizePosition({...p,...v}),null);
});
test('keeps estimate and official NAV separate and computes value and day P/L',()=>{
  const r=valuation(p,q,now);
  assert.equal(r.estimate.value,1.4);assert.equal(r.published.value,1.25);
  assert.equal(r.value,1120);assert.equal(r.pnl.toFixed(2),'200.00');assert.equal(r.dayPnl.toFixed(2),'120.00');
});
test('closed/stale quotes do not fabricate estimates, day profit or reference value',()=>{
  const r=valuation(p,{...q,fresh:false},now);
  assert.equal(r.estimate,null);assert.equal(r.value,1000);assert.equal(r.dayPnl,null);
  assert.equal(valuation(p,q,now+360000).estimate,null);
  assert.equal(valuation(p,{...q,priceKind:'已披露单位净值',price:1.25,observedAt:'2026-12-11'},now).estimate,null);
  assert.equal(valuation(p,{...q,kind:'stock'},now),null);
  assert.equal(valuation(p,{...q,code:'000001'},now),null);
});
test('do not mix currencies or silently count unavailable positions',()=>{
  const v=valuation(p,q,now);
  const t=totalsByCurrency([{position:p,val:v},{position:{...p,currency:'USD'},val:v},{position:{...p,currency:'OTHER'},val:v},{position:p,val:null}]);
  assert.equal(t.groups.CNY.value,1120);assert.equal(t.groups.USD.value,1120);assert.equal(t.groups.OTHER,undefined);
  assert.equal(t.missing,1);
});
test('home first screen injects no remote scripts or holdings payload on wire',async()=>{
  const js=await fs.readFile(new URL('../web/holdings.js',import.meta.url),'utf8');
  const html=await fs.readFile(new URL('../web/index.html',import.meta.url),'utf8');
  for(const key of ['holding-code','holding-cost','holding-shares','holding-totals'])assert.match(html,new RegExp('id="'+key+'"'));
  assert.ok(html.indexOf('id="holdings"')<html.indexOf('class="hero"'));
  assert.doesNotMatch(js,/innerHTML|\.sendBeacon/);
  assert.match(js,/fetch\('\/api\/quote\?kind=fund&code='\+encodeURIComponent\(code\)/);
});
