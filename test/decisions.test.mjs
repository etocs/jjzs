import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateConditions} from '../worker/decisions.mjs';
const a={status:'ok',asOf:'2026-12-11',levels:{buy:{low:90,high:95},exit:{low:105,high:110}}};
const m=(before,x)=>({asOf:a.asOf,priceKind:'前复权收盘价',points:[{date:'2026-12-10',close:before},{date:a.asOf,close:x}]});
test('signals require confirmed zone transitions; breakout differs from reversal',()=>{
  assert.equal(evaluateConditions(m(93,99),a).buy.state,'初步企稳条件满足');
  assert.equal(evaluateConditions(m(95,89),a).buy.state,'下沿失守');
  assert.equal(evaluateConditions(m(108,103),a).sell.state,'转弱观察条件满足');
  assert.equal(evaluateConditions(m(109,111),a).sell.state,'突破上沿');
});
test('stale data gates both signals and snapshot provenance survives',()=>{
  assert.equal(evaluateConditions(m(93,99),{...a,status:'stale'}).buy.state,'无法判断');
  assert.equal(evaluateConditions(m(93,99),{...a,status:'stale'}).sell.state,'无法判断');
  assert.match(evaluateConditions({...m(93,99),via:'snapshot'},a).scope,/备用快照/);
});
