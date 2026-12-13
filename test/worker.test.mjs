import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createWorker, validCode} from '../worker/index.mjs';
import {getAi,parseAi,modelPayload} from '../worker/ai.mjs';
const m={name:'测试标的',asOf:'2026-12-11',priceKind:'单位净值',points:[{date:'2026-12-11',close:1.77}]};
const an={status:'ok',summary:'样本摘要',trend:'震荡'};
const ev={items:[{title:'只供核对的新闻',url:'https://example.org/a',source:'来源'}]};
test('invalid dimensions, nonnumeric ids and cross origin AI fail closed',async()=>{
  const w=createWorker(()=>{throw Error('must not execute');});
  assert.equal(validCode('toString','110022'),false);
  const invalid=await w.fetch(new Request('https://fund.example/api/review?kind=fund&code=ABC'),{});
  assert.equal(invalid.status,400);
  const foreign=await w.fetch(new Request('https://fund.example/api/review?kind=fund&code=110022',{
    method:'POST',headers:{origin:'https://www.example.org'}
  }),{});
  assert.equal(foreign.status,403);
});
test('failure supplies no synthetic fallback; catalog report is labeled',async()=>{
  let w=createWorker(async()=>null,undefined,undefined,async()=>null);
  let q=new Request('https://fund.example/api/review?kind=fund&code=110022');
  assert.equal((await w.fetch(q,{})).status,503);
  w=createWorker(async()=>m,async()=>ev,()=>an);
  const r=await w.fetch(q,{});
  assert.equal(r.status,200);
  assert.equal((await r.json()).ai.mode,'rules');
});
test('AI prompt excludes links, limits evidence, and rejects actionable output or bad schema',()=>{
  assert.equal(modelPayload(m,an,{items:Array(12).fill(ev.items[0])}).messages[1].content.includes('https://'),false);
  assert.equal(parseAi({response:'not JSON'}),null);
  assert.equal(parseAi({response:{summary:'建议买入',evidence:'资讯',risk:'风险'}}),null);
  assert.deepEqual(parseAi({response:{summary:'行情待核对',evidence:'从标题无法确认影响',risk:'行情日期滞后'}}),{
    summary:'行情待核对',evidence:'从标题无法确认影响',risk:'行情日期滞后'
  });
});
const env=(stored=null,changes=1)=>{
  const calls={model:0,batch:0};
  return {calls,AI:{async run(){calls.model++;return {response:{summary:'摘要',evidence:'证据存在限制',risk:'回顾并非预测'}};}},
    REVIEW_DB:{
      prepare(){return {bind(){return {first:async()=>stored,run:async()=>({})};}};},
      async batch(){calls.batch++;return [{},{meta:{changes}},{}];}
    }};
};
test('AI GET only reads cache; explicit generation respects global quota and validation',async()=>{
  let e=env();
  let opt={now:new Date('2026-12-13T00:20:00Z')};
  assert.equal((await getAi(e,'fund:110022',m,an,ev,opt)).mode,'rules');
  assert.equal(e.calls.model,0);
  e=env(null,0);
  assert.equal((await getAi(e,'fund:110022',m,an,ev,{...opt,generate:true})).mode,'rules');
  assert.equal(e.calls.model,0);
  e=env();
  assert.equal((await getAi(e,'fund:110022',m,an,ev,{...opt,generate:true})).mode,'ai');
  assert.equal(e.calls.model,1);
  let f=env({as_of:m.asOf,result:JSON.stringify({summary:'预生成',evidence:'测试证据',risk:'测试风险'})});
  assert.equal((await getAi(f,'fund:110022',m,an,ev,opt)).mode,'rules');
  assert.equal((await getAi(f,'stock:000001',m,an,ev,opt)).cached,true);
  assert.equal(f.calls.model,0);
});

test('D1 SQLite equivalent preserves the 12-per-day cap and prefetch cache',async()=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {readFile}=await import('node:fs/promises');
  const d=new DatabaseSync(':memory:');
  d.exec(await readFile(new URL('../migrations/0001_review.sql',import.meta.url),'utf8'));
  let model=0;
  const adapter={prepare(sql){return {bind(...params){
    return {first:async()=>d.prepare(sql).get(...params),
      run:async()=>({meta:d.prepare(sql).run(...params)}),
      sqlite:()=>({meta:d.prepare(sql).run(...params)})};
  }};},async batch(statements){
    d.exec('BEGIN');
    try{const out=statements.map(q=>q.sqlite());d.exec('COMMIT');return out;}
    catch(e){d.exec('ROLLBACK');throw e;}
  }};
  const bindings={REVIEW_DB:adapter,AI:{async run(){model++;return {response:{summary:'摘要',evidence:'公开标题仅供参考',risk:'行情可能变化'}};}}};
  const opt={now:new Date('2026-12-13T00:20:00Z'),generate:true};
  for(let i=0;i<12;i++)assert.equal((await getAi(bindings,'stock:'+i,m,an,ev,opt)).mode,'ai');
  assert.equal((await getAi(bindings,'stock:13',m,an,ev,opt)).mode,'rules');
  assert.equal((await getAi(bindings,'stock:3',m,an,ev,{...opt,generate:false})).cached,true);
  assert.equal(model,12);
  assert.equal(d.prepare('SELECT used FROM ai_budget').get().used,12);
  const dayTwo={...opt,now:new Date('2026-12-14T00:20:00Z')};
  assert.equal((await getAi(bindings,'fund:000001',m,an,ev,dayTwo)).mode,'ai');
  assert.equal((await getAi(bindings,'fund:000001',m,an,ev,dayTwo)).cached,true);
  assert.equal((await getAi(bindings,'fund:000001',m,an,{items:[]},dayTwo)).mode,'rules');
  assert.equal(d.prepare("SELECT used FROM ai_budget WHERE day='2026-12-14'").get().used,1);
  d.close();
});

test('quote distinguishes reported intraday estimate from published daily NAV',async()=>{
  const url='https://fund.example/api/quote?kind=fund&code=110022';
  let w=createWorker(async()=>m,undefined,undefined,async()=>null,async()=>({kind:'fund',code:'110022',
    price:1.8,priceKind:'盘中估算',observedAt:'2026-12-11T14:00:00+08:00',previousNav:1.77,fresh:true,status:'available'}),async()=>null);
  let j=await (await w.fetch(new Request(url),{})).json();
  assert.equal(j.quote.priceKind,'盘中估算');assert.equal(j.quote.previousNav,1.77);
  w=createWorker(async()=>m,undefined,undefined,async()=>null,async()=>null,async()=>null);
  j=await (await w.fetch(new Request(url),{})).json();
  assert.equal(j.quote.priceKind,'已披露单位净值');assert.equal(j.quote.fresh,false);
  assert.match(j.quote.note,/不可用/);
  assert.equal(j.quote.price,1.77);
  assert.equal((await w.fetch(new Request(url,{method:'POST'}),{})).status,405);
});
test('public alternate NAV can serve fund quote without any intraday estimate',async()=>{
  const r=await createWorker(async()=>{throw Error('history should not run');},undefined,undefined,undefined,
    async()=>null,async()=>({kind:'fund',code:'110022',price:3.1,observedAt:'2026-12-11',
      priceKind:'已披露单位净值',fresh:false,status:'available',source:'公开净值源'}))
    .fetch(new Request('https://fund.example/api/quote?kind=fund&code=110022'),{});
  assert.equal(r.status,200);
  const j=await r.json();assert.equal(j.quote.priceKind,'已披露单位净值');assert.equal(j.quote.fresh,false);
});
