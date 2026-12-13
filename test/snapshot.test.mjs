import assert from 'node:assert/strict';
import {test} from 'node:test';
import {validateSnapshot,getSnapshot} from '../worker/snapshot.mjs';
import {createWorker} from '../worker/index.mjs';
const market={name:'示例结算记录',asOf:'2026-12-11',source:'天天基金',sourceUrl:'https://fund.eastmoney.com/110022.html',
  priceKind:'单位净值',points:[{date:'2026-12-11',close:1.25}]};
const sample={collectedAt:'2026-12-13T05:00:00Z',market,evidence:{items:[],links:[],warnings:[]}};
test('snapshot only accepts watchlist records, chronological data and eligible hosts',()=>{
  assert.equal(validateSnapshot({'fund:110022':sample},'fund:110022',Date.parse('2026-12-13T06:00:00Z')),sample);
  assert.equal(validateSnapshot({'fund:666666':sample},'fund:666666'),null);
  assert.equal(validateSnapshot({'fund:110022':{...sample,market:{...market,sourceUrl:'https://fund.eastmoney.com.bad/a'}}},'fund:110022'),null);
  assert.equal(validateSnapshot({'fund:110022':sample},'fund:110022',0),null);
});
test('fallback is labeled and unsupported codes do not fetch the snapshot service',async()=>{
  assert.equal(await getSnapshot('fund:999999',{fetcher:()=>assert.fail('unrestricted fetch')}),null);
  const app=createWorker(async()=>{throw Error('site unavailable');},()=>assert.fail('snapshot evidence'),undefined,async()=>sample);
  const res=await app.fetch(new Request('https://fund.test/api/review?kind=fund&code=110022'),{});
  const j=await res.json();
  assert.equal(res.status,200);
  assert.equal(j.market.via,'snapshot');
  assert.equal(j.market.asOf,market.asOf);
  assert.match(j.evidence.warnings[0],/备用快照/);
});

test('fallback and live evidence share the fund identity check, without changing stock:000001',async()=>{
  const wrong={kind:'news',title:'华夏成长发现混合A基金重仓该股',date:'2026-12-11'};
  const current={kind:'news',title:'华夏成长混合净值更新',date:'2026-12-11'};
  const comment={kind:'comment',title:'基金吧评论',url:'https://guba.eastmoney.com/news,of000001,1800000012.html'};
  const evidence={items:[wrong,current,comment],links:[],warnings:[]};
  const fm={...market,name:'华夏成长混合'};
  for(const live of [true,false]){
    const app=createWorker(async()=>live?fm:null,async()=>evidence,undefined,async()=>({...sample,market:fm,evidence}));
    const run=async kind=>(await app.fetch(new Request('https://fund.test/api/review?kind='+kind+'&code=000001'),{})).json();
    assert.deepEqual((await run('fund')).evidence.items,[current,comment]);
    assert.equal((await run('stock')).evidence.items.length,3);
  }
});
