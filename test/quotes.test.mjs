import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadQuote, loadBrowserStockQuote } from '../worker/quotes.mjs'

const now = Date.parse('2026-12-11T10:03:00+08:00')
const fund = {fundcode:'110022', name:'示例股票基金', jzrq:'2026-12-10', dwjz:'2.0000',
  gsz:'2.0400', gszzl:'2.00', gztime:'2026-12-11 10:00'}
const jsonp = (override = {}) => 'jsonpgz(' + JSON.stringify({...fund, ...override}) + ');'
const getFund = (text, time = now) => loadQuote('fund','110022',{now:time, fetch:async () => new Response(text)})

function row(fields = {}) {
  return Object.assign(Array(33).fill(''),
    {0:'1', 1:'示例公司', 2:'600519', 3:'19.50', 4:'20.00', 30:'20261211100100', 32:'-2.50'}, fields)
}
function snapshot(fields = {}, symbol = 'sh600519') {
  return JSON.stringify({data:{[symbol]:{qt:{[symbol]:row(fields)}, qfqday:[['2026-12-11','8','9']]}}})
}
const getStock = (fields = {}, time = now) => loadQuote('stock','600519',{
  now:time, fetch:async () => new Response(snapshot(fields))
})

test('quotes validate symbols before any requests', async () => {
  let calls = 0
  for (const [kind,code] of [['stock','../etc'],['bond','000001'],['stock','800001'],['fund',110022]]) {
    await assert.rejects(loadQuote(kind,code,{fetch(){ calls++ }}), TypeError)
  }
  assert.equal(calls,0)
})

test('fund estimate separates previous NAV, uses source time and never calls itself official', async () => {
  const q = await getFund(jsonp())
  assert.equal(q.previousNavDate,'2026-12-10')
  assert.equal(q.previousNav,2)
  assert.equal(q.price,2.04)
  assert.equal(q.changePct,2)
  assert.equal(q.status,'available')
  assert.equal(q.observedAt,'2026-12-11T10:00:00+08:00')
  assert.equal(q.priceKind,'盘中估值')
  assert.equal(q.fresh,true)
  assert.match(q.note,/不是基金公司/)
})

test('fund endpoint fails closed on HTML, arbitrary scripts, mismatched IDs or inconsistent data', async () => {
  for (const body of ['<!DOCTYPE html>页面未找到', 'jsonpgz();', 'other(' + JSON.stringify(fund) + ')',
      jsonp() + 'globalThis.bad=true;', jsonp({fundcode:'000001'}), jsonp({name:'<div>'}),
      jsonp({gsz:'1e999'}), jsonp({gszzl:'--'}), jsonp({gszzl:'-2'}), jsonp({dwjz:0}),
      jsonp({jzrq:'2026-02-30'}), jsonp({jzrq:'2026-12-11'}), jsonp({gztime:'2026-12-11 10:04'}),
      jsonp({gztime:'2026-12-11 09:57'}), jsonp({gztime:'2026-12-10 10:00'})]) {
    assert.equal(await getFund(body),null)
  }
})

test('fund estimates never replace disclosed NAV at lunch, weekend, close, premarket or on stale foreshots', async () => {
  for (const stamp of ['2026-12-11 09:29','2026-12-11 11:30','2026-12-11 15:00','2026-12-13 10:00']) {
    assert.equal(await getFund(jsonp({gztime:stamp}),Date.parse(stamp.replace(' ','T') + ':00+08:00')),null)
  }
  assert.equal(await getFund(jsonp({gztime:'2026-12-11 09:29'}), Date.parse('2026-12-11T09:30:00+08:00')), null)
})

test('ticker uses unadjusted quote not adjusted close, validates SZ exchange and fixed request options', async () => {
  const calls = []
  const q = await loadQuote('stock','000001',{now, fetch:async (url,init) => {
    calls.push([url,init])
    return new Response(snapshot({0:'51',2:'000001'},'sz000001'))
  }})
  assert.equal(calls.length,2)
  assert.equal(calls[0][0],'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sz000001,day,,,5,qfq')
  assert.equal(calls[0][1].redirect,'error')
  assert.equal(calls[0][1].credentials,'omit')
  assert.ok(calls[0][1].signal)
  assert.equal(calls[1][0],'https://qt.gtimg.cn/q=sz000001')
  assert.equal(q.price,19.5)
  assert.equal(q.previousClose,20)
  assert.equal(q.changePct,-2.5)
  assert.equal(q.fresh,true)
  assert.equal(q.observedAt,'2026-12-11T10:01:00+08:00')
  assert.equal(q.priceKind,'股票报价')
})

test('stock keeps latest observation time but marks lunch, delayed and weekend quotes as not fresh', async () => {
  for (const stamp of ['2026-12-11T10:07','2026-12-11T11:45','2026-12-13T10:00']) {
    const quote = await getStock({},Date.parse(stamp + ':00+08:00'))
    assert.equal(quote.fresh,false)
    assert.match(quote.note,/上次行情/)
    assert.equal(quote.observedAt,'2026-12-11T10:01:00+08:00')
  }
  assert.equal((await getStock({30:'20261211092900'},Date.parse('2026-12-11T09:30:00+08:00'))).fresh,false)
})

test('stock rejects crossed markets, wrong security, invalid time, stale, malformed or inconsistent quotes', async () => {
  for (const fields of [{0:'51'},{2:'000001'},{3:'0'},{3:''},{3:'1e6'},{32:'1.5'},{30:'20261211100400'},
      {30:'20261131100100'},{30:'20261210130160'},{30:'20261206100200'},{30:'20261011100100'}]) {
    assert.equal(await getStock(fields),null)
  }
})

test('compact Tencent fallback uses GBK, strict symbol and no JS evaluation', async () => {
  const raw = Buffer.concat([Buffer.from('v_sh600519="1~'),Buffer.from('b9f3d6dd','hex'),
    Buffer.from('~' + row().slice(2).join('~') + '";')])
  for (const [body,expected] of [[raw,'贵州'],[Buffer.concat([raw,Buffer.from('run()')]),null],
      ['v_sz600519="' + row({1:'bad'}).join('~') + '";',null]]) {
    const q = await loadQuote('stock','600519',{now,fetch:async url =>
      url.startsWith('https://qt.gtimg.cn/') ? new Response(body) : new Response(null,{status:502})})
    assert.equal(q?.name ?? null,expected)
  }
})

test('timeout, oversized responses and errors return null, not zero', async () => {
  const fetch = async (_, {signal}) => new Promise((_,reject) =>
    signal.addEventListener('abort', () => reject(Error('timeout')), {once:true}))
  assert.equal(await loadQuote('fund','110022',{fetch,now,timeoutMs:5}),null)
  assert.equal(await getFund(' '.repeat(65537) + jsonp()),null)
  assert.equal(await loadQuote('stock','000001',{now,fetch:async () => {throw Error('test')}}),null)
})

test('both routes check in-flight ticks at receipt, rejecting genuinely future ticks',async()=>{
  const tick=Date.parse('2026-12-11T10:01:00+08:00')
  for(const transport of ['compact','json'])for(const offset of [-1,1000]){
    let time=tick-1000
    const q=await loadQuote('stock','600519',{clock:()=>time,fetch:async url=>{
      const compact=url.startsWith('https://qt.gtimg.cn/')
      if(compact!==(transport==='compact'))return new Response('',{status:502})
      time=tick+offset
      return new Response(compact?'v_sh600519="'+row({1:'Fixture'}).join('~')+'";':snapshot())
    }})
    assert.equal(q?.fresh??false,offset>=0)
  }
})
test('usable compact observation does not wait for the unavailable JSON transport',async()=>{
  const q=await loadQuote('stock','600519',{now,timeoutMs:400,fetch:async (url,init)=>{
    if(url.includes('web.ifzq'))return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(Error()),{once:true}))
    return new Response('v_sh600519="'+row({1:'Fixture'}).join('~')+'";')
  }})
  assert.equal(q.fresh,true)
})
test('browser fallback only requests matching stock in market hours, no credentials or referrer',async()=>{
  let calls=0
  const opts={clock:()=>now,fetch:async (url,init)=>{
    calls++
    assert.equal(url,'https://qt.gtimg.cn/q=sh600519')
    assert.equal(init.credentials,'omit')
    assert.equal(init.referrerPolicy,'no-referrer')
    return new Response('v_sh600519="'+row({1:'Fixture'}).join('~')+'";')
  }}
  assert.equal((await loadBrowserStockQuote('600519',opts)).fresh,true)
  assert.equal(await loadBrowserStockQuote('110022',opts),null)
  assert.equal(await loadBrowserStockQuote('600519',{...opts,clock:()=>now+86400000}),null)
  assert.equal(calls,1)
})
