import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadPublishedNav, loadGuguQuote } from '../worker/nav-sources.mjs'

const now = Date.parse('2026-12-13T12:00:00+08:00')
const intraday = Date.parse('2026-12-11T14:03:00+08:00')
const sina = (code = '110022', value = '2.5600', date = '2026-12-11') =>
  '<h1 class="fund_name">示例基金</h1><span class="fund_code">(' + code + ')</span>' +
  '<div id="fund_info_blk2"><span>单位净值</span><br/><span class="fund_data">' + value + '</span>' +
  '<span>涨跌幅</span><br/><span class="fund_data_green">-1.50%</span>' +
  '<div class="fund_data_date">数据日期：' + date + '</div></div>'
const issuer = '<span class="fundname" data-shortname="示例基金">示例基金</span></div>' +
  '<div class="header-num">110022</div><div>单位净值(元)</div><div id="net-today">2.56</div>' +
  '<div>日涨跌</div><div id="net-scale">-1.50%</div>' +
  '基金净值日期：<span class="nav-update">2026-12-11</span>'
const regular = async (html, options = {}) => loadPublishedNav('110022', {
  now, provider:'sina', fetch:async () => new Response(html), ...options
})

test('Sina: only explicitly dated official unit NAV with matching instrument and day', async () => {
  const q = await regular(sina())
  assert.equal(q.priceKind,'已披露单位净值')
  assert.equal(q.observedAt,'2026-12-11')
  assert.equal(q.price,2.56)
  assert.equal(q.fresh,false)
  assert.equal(q.changePct,-1.5)
  assert.equal(q.source,'新浪财经')
  for (const html of [sina('000001'),sina('110022','0'),sina('110022','2','2026-12-14'),
    sina('110022','2','2026-11-31'),sina('110022','2','2026-11-01'),
    sina().replace('单位净值','累计净值'),sina().replace('示例基金','示例货币A'),sina() + ' '.repeat(524288)])
    assert.equal(await regular(html),null)
})

test('Issuer and distributor: choose newer, prefer issuer on agreement, reject same-day conflicts', async () => {
  const get = body => regular(null,{provider:undefined,fetch:async url =>
    new Response(url.startsWith('https://www.efunds.com.cn/') ? issuer : body)})
  assert.equal((await get(sina())).source,'易方达基金')
  assert.equal((await get(sina('110022','2.55','2026-12-10'))).price,2.56)
  assert.equal((await get('not available')).source,'易方达基金')
  assert.equal(await get(sina('110022','2.66')),null)
  assert.equal(await regular(issuer.replace('110022','000001'),{provider:'issuer'}),null)
})

test('Tencent: dated NAV only, not estimates or cumulative value, with strict code and wrapper', async () => {
  const body = 'v_jj110022="110022~Example~9.99~1.10~~2.5600~9.0000~-1.5000~2026-12-11~";'
  const get = text => regular(text,{provider:'tencent'})
  assert.equal((await get(body)).price,2.56)
  assert.equal((await get(body)).fresh,false)
  for (const bad of [body.replace('jj110022','jj000001'), body.replace('"110022','"000001'),
    body.replace('2.5600','0.00'),body.replace('2026-12-11',''),body + 'run()']) assert.equal(await get(bad),null)
})

test('Reject bad code/provider before network, enforce timeout, no automatic account or demo requests', async () => {
  let calls = 0
  const fetch = () => { calls++ }
  await assert.rejects(loadPublishedNav('../aaa',{fetch}), TypeError)
  assert.equal(await loadPublishedNav('110022',{provider:'https://example.org',fetch}),null)
  assert.equal(await loadGuguQuote('000001',{fetch}),null)
  assert.equal(calls,0)
  assert.equal(await regular(null,{timeoutMs:4,fetch:async (_, {signal}) => new Promise((_,reject) =>
    signal.addEventListener('abort',() => reject(Error()),{once:true}))}),null)
})

const record = {FundCode:'000001', FundName:'示例混合', FundType:'混合型', IsEstimated:true,
  EstimateStatus:'AVAILABLE', EstimateMethod:'UPSTREAM_REALTIME', SnapshotTime:'2026-12-11 14:01',
  EstimatedValue:1.02, EstimatedGrowthRate:2, NetAssetValueYesterday:1,
  EstimatedGrowthReferenceValue:1, ReferenceNAVDate:'2026-12-10'}
const fixture = row => JSON.stringify({DataStatus:{StatusCode:100}, Data:[row]})
const query = (override = {}, time = intraday) => loadGuguQuote('000001',{
  now:time, appKey:'test-secret', fetch:async () => new Response(fixture({...record,...override}))
})

test('Optional quote requires a server key and dated, fresh estimate; never returns credentials', async () => {
  let called
  const quote = await loadGuguQuote('000001',{now:intraday,appKey:'test-secret',fetch:async (url,init) => {
    called = {url:new URL(url),init}
    return new Response(fixture(record))
  }})
  assert.equal(called.url.origin,'https://api.gugudata.com')
  assert.equal(called.url.searchParams.get('symbol'),'000001')
  assert.equal(called.url.searchParams.get('appkey'),'test-secret')
  assert.equal(called.init.redirect,'error')
  assert.equal(called.init.credentials,'omit')
  assert.equal(called.init.cache,'no-store')
  assert.ok(!JSON.stringify(quote).includes('test-secret'))
  assert.equal(quote.priceKind,'盘中估值')
  assert.equal(quote.observedAt,'2026-12-11T14:01:00+08:00')
  assert.equal(quote.price,1.02)
  assert.equal(quote.fresh,true)
  assert.equal(quote.previousNavDate,'2026-12-10')
  const holdings = await query({EstimateMethod:'INTERNAL_HOLDINGS_V1', NetAssetValueYesterday:0})
  assert.match(holdings.note,/持仓权重推算/)
  assert.equal(holdings.previousNav,undefined)
})

test('IsEstimated false uses NetAssetValue, never the compatibility EstimatedValue or API response time', async () => {
  const q = await query({IsEstimated:false, EstimateMethod:'LATEST_OFFICIAL_NAV', EstimateStatus:'UNAVAILABLE',
    ReferenceNAVDate:'2026-12-11', SnapshotTime:'2026-12-11 00:00', NetAssetValue:1.01, DailyGrowthRate:1}, now)
  assert.equal(q.priceKind,'已披露单位净值')
  assert.equal(q.price,1.01)
  assert.equal(q.changePct,1)
  assert.equal(q.fresh,false)
  assert.equal(q.observedAt,'2026-12-11')
})

test('No stale, ambiguous, mismatched, zero, money-fund, future or weekend estimates', async () => {
  for (const bad of [{FundCode:'110022'}, {EstimateStatus:'UNAVAILABLE'}, {IsEstimated:'true'},
    {EstimateMethod:'NO_CURRENT_DATA'}, {EstimatedValue:0}, {FundType:'货币型'},
    {SnapshotTime:'2026-12-11'}, {SnapshotTime:'2026-12-11 13:57'}, {SnapshotTime:'2026-12-11 14:04'},
    {ReferenceNAVDate:'2026-12-11'}, {ReferenceNAVDate:'2026-02-30'}]) assert.equal(await query(bad),null)
  assert.equal(await query({SnapshotTime:'2026-12-13 11:59'},now),null)
  assert.equal(await loadGuguQuote('000001',{appKey:'test-secret',fetch:async url => {throw Error(url)}}),null)
})
