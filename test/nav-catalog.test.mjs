import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {gzipSync,gunzipSync} from 'node:zlib';
import {catalogQuote} from '../worker/nav-catalog.mjs';
import {createWorker} from '../worker/index.mjs';
import {valuation} from '../web/holdings.js';
import {parseNavPage,packPages} from '../scripts/refresh-nav-catalog.mjs';
const now=Date.parse('2026-12-13T23:24:49+08:00');
const row=(code,name,val,cum,old,change='0.01')=>[code,name,'NAME',val,cum,old,old,'',change];
const fixture=(rows)=>'var db={chars:["a"],datas:'+JSON.stringify(rows)+
  ',count:["5"],record:"'+rows.length+'",pages:"1",curpage:"1",indexsy:[-0.7,],showday:["2026-12-11","2026-12-10"]}';
const assetsFor=shards=>({fetch:async req=>{
  const i=Number(new URL(req.url).pathname.match(/\/_nav\/(\d)\.txt$/)?.[1]);
  return new Response(gzipSync(JSON.stringify(shards[i])).toString('base64'));
}});
const valid=fixture([
  row('019700','南方稳福120天持有债券A','1.0761','2.9999','1.0760'),
  row('019701','南方稳福120天持有债券C','','7.5','1.0703'),
  row('022589','南方稳福120天持有债券E','1.0726','1.0726','1.0725'),
  row('123456','某货币基金','9.1','9.1','9.1'),
  row('333333','无净值基金','','123',''),
]);
test('validated public table uses unit NAV and the correct heading date; rejects invalid records',async()=>{
  const p=parseNavPage(valid),shards=packPages([p],now);
  const assets=assetsFor(shards);
  const a=await catalogQuote('019700',assets,now), c=await catalogQuote('019701',assets,now);
  assert.deepEqual([a.price,a.observedAt,a.fresh,a.priceKind],[1.0761,'2026-12-11',false,'已披露单位净值']);
  assert.deepEqual([c.price,c.observedAt,c.changePct],[1.0703,'2026-12-10',null]);
  for(const code of ['../xxx','123456','000000','333333'])assert.equal(await catalogQuote(code,assets,now),null);
  assert.equal(await catalogQuote('019700',assets,now+20*86400000),null);
  assert.equal(await catalogQuote('019700',assets,now-4*86400000),null);
  assert.equal(await catalogQuote('019700',{fetch:async()=>new Response('not a shard')},now),null);
});
test('unexpected format, duplicate disagreement and inconsistent pages fail closed',async()=>{
  assert.throws(()=>parseNavPage(valid.replace('var db=','let db=')));
  assert.throws(()=>parseNavPage(valid.replace('record:"5"','record:"6"')));
  assert.throws(()=>packPages([parseNavPage(valid.replace('2026-12-11','2026-12-14'))],now));
  const same=row('019700','南方稳福120天持有债券A','2.0000','2.9999','1.0760');
  const packed=packPages([parseNavPage(fixture([...parseNavPage(valid).rows,same]))],now);
  assert.equal(packed[0].rows['019700'],undefined);
});
test('real bundled assets serve non-default codes through Worker and value existing holdings',async()=>{
  const assets={fetch(req){
    const p=new URL(req.url).pathname;
    assert.match(p,/^\/_nav\/\d\.txt$/);
    return readFile(new URL('../data/nav-catalog/'+p.split('/').at(-1),import.meta.url)).then(b=>new Response(b));
  }};
  // Use the snapshot date to make fixture tests independent of when CI runs.
  const packed0=JSON.parse(gunzipSync(Buffer.from(await readFile(new URL('../data/nav-catalog/0.txt',import.meta.url),'utf8'),'base64')));
  const bundledNow=Date.parse(packed0.days[0]+'T23:00:00+08:00');
  const stock=async()=>null;
  const market=async()=>null;
  const make=(quote=async()=>null)=>createWorker(market,undefined,undefined,async()=>null,quote,async()=>null,async()=>null,
    async(code,bind)=>catalogQuote(code,bind,bundledNow));
  for(const code of ['019700','019701','022589','027193']){
    const response=await make().fetch(new Request('https://example.test/api/quote?kind=fund&code='+code),{ASSETS:assets});
    assert.equal(response.status,200);
    const {quote}=await response.json();
    assert.equal(quote.code,code);
    const v=valuation({code,cost:1,shares:100,currency:'CNY'},quote,bundledNow);
    assert.equal(v.published.value,quote.price);
    assert.equal(v.value,quote.price*100);
    assert.equal(v.estimate,null);
  }
  const unsupported=await make(stock).fetch(new Request('https://example.test/api/quote?kind=fund&code=999999'),{ASSETS:assets});
  assert.equal(unsupported.status,503);
  const hidden=await make().fetch(new Request('https://example.test/_nav/0.txt'),{ASSETS:assets});
  assert.equal(hidden.status,404);
});

test('quotes read a newer remote catalog without redeployment and never downgrade on lag or failure',async()=>{
  const bundled=assetsFor(packPages([parseNavPage(valid)],now));
  const newer=valid.replace('2026-12-11','2026-12-12').replace('1.0761','1.0762');
  const remote=assetsFor(packPages([parseNavPage(newer)],now));
  const code='019700';
  const quote=await catalogQuote(code,bundled,now,{fetcher:(url,init)=>{
    assert.equal(url,'https://raw.githubusercontent.com/etocs/jjzs/main/data/nav-catalog/0.txt');
    assert.equal(init.credentials,'omit');
    assert.equal(init.redirect,'error');
    return remote.fetch(new Request('https://example.test/_nav/0.txt'));
  }});
  assert.deepEqual([quote?.observedAt,quote?.price,quote?.fresh],['2026-12-12',1.0762,false]);
  for(const fetcher of [
    ()=>bundled.fetch(new Request('https://example.test/_nav/0.txt')),
    ()=>new Response('not gzip'),
    ()=>new Response('x',{headers:{'content-length':'200000'}}),
    ()=>new Response('missing',{status:404}),
    ()=>{throw Error('offline');},
  ]){
    const q=await catalogQuote(code,remote,now,{fetcher});
    assert.deepEqual([q?.observedAt,q?.price,q?.source],['2026-12-12',1.0762,'天天基金 · 净值表备用']);
  }
});
