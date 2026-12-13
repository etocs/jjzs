import test from 'node:test'
import assert from 'node:assert/strict'
import {loadStockExtras,searchStocks,loadStockEarnings} from '../worker/stock-extras.mjs'

const now = Date.parse('2026-12-13T13:35:00+08:00') // Sunday
const rows = ['0930 10 1 1000','0931 11 2 2100','1459 11 3 3200','1500 10 4 4200','1506 10 5 5200']
const daily = [['2026-12-09','99','98'],['2026-12-10','99','100'],['2026-12-11','102','103']]
function minute(id='sh600519',data=rows,date='20261211',qtCode=id.slice(2)) {
  return {code:0,data:{[id]:{qt:{[id]:['1','股票',qtCode]},data:{data,date}}}}
}
function index(id='sh000001',day=daily) {
  return {code:0,data:{[id]:{day}}}
}
function mock(m=minute(),b=index(),time=now) {
  return {now:time,fetch:async (url,options) => {
    assert.equal(options.redirect,'error')
    assert.equal(options.credentials,'omit')
    assert.equal(new URL(url).origin,'https://web.ifzq.gtimg.cn')
    const data = url.includes('/minute/query') ? m : b
    return Response.json(data)
  }}
}
const hint = text => ({fetch:async (url,opts) => {
  assert.equal(new URL(url).hostname,'smartbox.gtimg.cn')
  assert.equal(opts.redirect,'error')
  return new Response(text)
}})

test('weekend uses explicit regular-session minute stamp, not retrieval time or post-close',async () => {
  const {minute:m,benchmark:b,warnings} = await loadStockExtras('600519',mock())
  assert.equal(m.status,'ok')
  assert.equal(m.asOf,'2026-12-11 15:00')
  assert.equal(m.period,'1m')
  assert.deepEqual(m.points.at(-1),{time:'15:00',price:10,volume:4,avg:10.5})
  assert.match(m.note,/历史分时/)
  assert.match(m.note,/缺报/)
  assert.equal(b.code,'sh000001')
  assert.equal(b.asOf,'2026-12-11')
  assert.equal(b.last,103)
  assert.equal(b.changePct,3)
  assert.deepEqual(warnings,[])
})

test('same turnover in shares vs lots is normalized before deriving average',async () => {
  const m = minute('sh688981',['0930 10 100 1000','0931 11 220 2320'])
  const {minute:{points}} = await loadStockExtras('688981',mock(m))
  assert.deepEqual(points.at(-1),{time:'09:31',price:11,volume:2.2,avg:10.5455})
})

test('bad counters or ambiguous units withhold all quantities but preserve price',async () => {
  for (const bad of ['0931 11 0 0','0931 11 3 300','0931 11','0931 11 1000 NaN']) {
    const m = minute('sh600519',[rows[0],bad])
    const {minute:x} = await loadStockExtras('600519',mock(m))
    assert.equal(x.status,'ok')
    assert.ok(x.points.every(p=>p.avg===null && p.volume===null))
    assert.match(x.note,/未核实/)
  }
})

test('Shenzhen stock 000001 cannot resolve to Shanghai 000001, excludes unfinished daily close',async () => {
  const time = Date.parse('2026-12-11T10:00:00+08:00')
  const m = minute('sz000001',rows.slice(0,2))
  const {minute:x,benchmark:b,warnings} = await loadStockExtras('000001',mock(m,index('sz399001'),time))
  assert.ok(x.sourceUrl.endsWith('code=sz000001'))
  assert.equal(x.asOf,'2026-12-11 09:31')
  assert.equal(b.code,'sz399001')
  assert.equal(b.asOf,'2026-12-10')
  assert.equal(b.changePct,2.04)
  assert.match(warnings[0],/日期不同/)
})

test('wrong instrument, invalid date, stale/weekend/future, unordered and coarser cadence fail closed',async () => {
  for (const m of [
    minute('sz000001'),minute('sh600519',rows,'20261211','600520'),
    ...['20261214','20261213','20260231','20261111',''].map(d=>minute('sh600519',rows,d)),
    ...[['0930 10','0935 12'],['0931 11','0930 12'],['0930 10','0931 11','0931 13'],
       ['0960 10'],['0930 -10'],['1131 11','1259 11'],[]].map(r=>minute('sh600519',r))
  ]) {
    const {minute:x,benchmark:b,warnings} = await loadStockExtras('600519',mock(m))
    assert.equal(x.status,'unavailable')
    assert.equal(x.asOf,null)
    assert.deepEqual(x.points,[])
    assert.equal(b.status,'ok')
    assert.equal(warnings.length,1)
  }
  const time = Date.parse('2026-12-11T10:00:00+08:00')
  assert.equal((await loadStockExtras('600519',mock(minute(),index(),time))).minute.status,'unavailable')
})

test('index separately guards invalid close, order, symbol and date',async () => {
  for (const b of [index('sz399001'),index('sh000001',daily.slice(0,1)), index('sh000001',daily.toReversed()),
    index('sh000001',[...daily,['2026-12-14',1,20]]),index('sh000001',[daily[0],['2026-12-10',100,0]])]) {
    const {minute:x,benchmark:y} = await loadStockExtras('600519',mock(minute(),b))
    assert.equal(x.status,'ok')
    assert.equal(y.status,'unavailable')
    assert.equal(y.changePct,null)
  }
})

test('literal smartbox parser handles escaped Chinese, A shares only, no code collision or duplicates',async () => {
  const result = await searchStocks('000001',hint(String.raw`v_hint="sh~000001~上证指数~szzs~ZS^sz~000001~\u5e73\u5b89\u94f6\u884c~payh~GP-A^sz~000001~重复~payh~GP-A^jj~000001~华夏成长~hxcz~KJ^sh~600519~贵州茅台~gzmt~GP-A"`))
  assert.deepEqual(result,{items:[{kind:'stock',code:'000001',exchange:'sz',name:'平安银行'}],warnings:[]})
  for (const q of ['茅台','gzmt','maotai']) {
    const res = await searchStocks(q,hint('v_hint="sh~600519~贵州茅台~gzmt~GP-A";'))
    assert.equal(res.items[0].code,'600519')
  }
})

test('reject unsupported input before fetch; avoid provider scripts, unsafe content and oversized payloads',async () => {
  let calls=0
  const opts = {fetch:()=>{ calls++;throw Error() }}
  await assert.rejects(searchStocks('a&x=1',opts),TypeError)
  await assert.rejects(loadStockExtras('../000001',opts),TypeError)
  assert.equal(calls,0)
  for (const s of ['v_hint="sh~600519~名称~gzmt~GP-A";alert(1)','v_hint="sh~600519~<img>~gzmt~GP-A"','x'.repeat(131073)]) {
    const res = await searchStocks('茅台',hint(s))
    assert.deepEqual(res.items,[])
    assert.equal(res.warnings.length,1)
  }
})

test('hung providers abort without exposing internal errors or fabricating prices',async () => {
  const fetch = (_,opts)=>new Promise((_,reject)=>opts.signal.addEventListener('abort',()=>reject(Error('private'))))
  const res = await loadStockExtras('600519',{fetch,now,timeoutMs:5})
  assert.equal(res.warnings.length,2)
  assert.ok(!JSON.stringify(res).includes('private'))
  assert.equal(res.benchmark.last,null)
  assert.deepEqual(res.minute.points,[])
})

function report(REPORT_DATE,EPSJB,ORG_CODE='1') {
  return {REPORT_DATE,EPSJB,ORG_CODE,SECURITY_CODE:'600519',SECUCODE:'600519.SH'}
}
const eps = (...data)=>loadStockEarnings('600519',{now,fetch:async url=>{
  assert.equal(url,'https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/ZYZBAjaxNew?code=SH600519&type=2')
  return Response.json({data})
}})
test('EPS matches same quarter one year earlier and not the adjacent record',async () => {
  const e = await eps(report('2026-06-30',8),report('2025-09-30',10),report('2026-09-30 00:00:00',12))
  assert.equal(e.status,'ok')
  assert.equal(e.period,'2026Q3')
  assert.equal(e.asOf,'2026-09-30')
  assert.equal(e.previousEps,10)
  assert.equal(e.epsYoYPct,20)
  assert.equal((await eps(report('2026-09-30',0),report('2025-09-30',10))).epsYoYPct,-100)
})
test('no EPS growth for absent, negative, zero or uncomparable prior; reject stale or wrong data',async () => {
  for (const prior of [report('2025-06-30',8),report('2025-09-30',-1),report('2025-09-30',0),report('2025-09-30',10,'2')]) {
    const e = await eps(report('2026-09-30',12),prior)
    assert.equal(e.status,'ok')
    assert.equal(e.epsYoYPct,null)
  }
  for (const row of [report('2025-09-30',13),report('2026-09-30',null),report('2026-12-31',13),
    {...report('2026-09-30',13),SECUCODE:'600519.SZ'}]) {
    assert.equal((await eps(row)).status,'unavailable')
  }
})
