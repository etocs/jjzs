import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadMarket, loadEvidence } from '../worker/market.mjs'

const now = Date.parse('2026-06-08T14:00:00+08:00')
const fixture = body => async (_url, init) => {
  assert.equal(init.redirect, 'error')
  assert.equal(init.credentials, 'omit')
  assert.ok(init.signal)
  return new Response(typeof body === 'string' ? body : JSON.stringify(body))
}
const fund = 'var fS_name = "示例混合A"; var fS_code = "110022";'
const trend = rows => fund + 'var Data_netWorthTrend = ' + JSON.stringify(rows) + ';'
const stock = { data: { sz000001: {
  qt: { sz000001: ['51', '示例银行', '000001'] },
  qfqday: [['2026-06-05', '12', '13'], ['2026-06-08', '13', '14']]
} } }

test('reject paths, unsupported markets and untyped codes before any network request', async () => {
  let requests = 0
  const options = { fetch() { requests++ } }
  for (const [k, c] of [['fund', '../etc'], ['stock', '800001'], ['fund', 110022], ['evil', '600519']])
    await assert.rejects(loadMarket(k, c, options), TypeError)
  await assert.rejects(loadEvidence('示例', '001234&x=', options), TypeError)
  assert.equal(requests, 0)
})

test('fund data is JSON only; Beijing date, positive finite closes, ascending, duplicate dates deduplicated', async () => {
  const input = trend([
    { x: now + 86400000, y: 80 }, { x: now, y: 1.24 }, { x: now, y: null },
    { x: now - 86400000, y: -1 }, { x: Date.parse('2026-06-04T16:00:00Z'), y: 1.01 },
    { x: now, y: 1.24 }, { y: 9 }
  ]) + 'throw new Error("never run remote script");'
  const result = await loadMarket('fund', '110022', { now, fetch: fixture(input) })
  assert.deepEqual(result.points, [{ date:'2026-06-05', close:1.01 }, { date:'2026-06-08', close:1.24 }])
  assert.equal(result.asOf, '2026-06-08')
  assert.equal(result.priceKind, '单位净值')
  assert.equal(result.name, '示例混合A')
  assert.equal(result.sourceUrl, 'https://fund.eastmoney.com/110022.html')
})

test('reject wrong security, money-market yields, oversized body and empty data', async () => {
  for (const data of [trend([{x: now, y: 2}]).replace('110022', '000001'),
      fund + 'var ishb=true;', trend([{x: now, y: 2}]) + 'x'.repeat(2097152), trend([])])
    await assert.rejects(loadMarket('fund', '110022', { now, fetch: fixture(data) }), /货币基金|历史单位净值/)
})

test('mark NAV distributions or splits, refuse conflicting quotes for a day', async () => {
  const data = trend([{x: now - 86400000, y: 1.05, unitMoney: '0.00'},
    {x: now, y: 1.03, unitMoney: '每份派现金0.02元'}])
  const {points} = await loadMarket('fund', '110022', {now, fetch: fixture(data)})
  assert.equal(points[0].corporateAction, undefined)
  assert.equal(points[1].corporateAction, true)
  const conflicting = trend([{x: now, y: 1.05}, {x: now, y: 1.03}])
  await assert.rejects(loadMarket('fund', '110022', {now, fetch: fixture(conflicting)}))
})

test('series is limited to the latest 160 points', async () => {
  const data = trend(Array.from({ length: 182 }, (_, i) => ({ x: now - 86400000 * i, y: i + 1 })))
  const {points} = await loadMarket('fund', '110022', { now, fetch: fixture(data) })
  assert.equal(points.length, 160)
  assert.equal(points[0].close, 160)
})

test('stock uses adjusted close (not open) and omits the ongoing day before 15:05 China time', async () => {
  const before = await loadMarket('stock', '000001', { now, fetch: fixture(stock) })
  const after = await loadMarket('stock', '000001', { now: now + 65 * 60000, fetch: fixture(stock) })
  assert.deepEqual(before.points, [{ date:'2026-06-05', close:13 }])
  assert.deepEqual(after.points[1], { date:'2026-06-08', close:14 })
  assert.equal(before.priceKind, '前复权收盘价')
})

test('stock fallback keeps adjustment and symbol; no merging, invalid days excluded', async () => {
  const urls = []
  const fetch = async (url, options) => {
    urls.push(url)
    return fixture(urls.length === 1 ? stock : { data: { code:'600519', market:1, name:'示例股票',
      klines:['2026-06-05,12,20','2026-04-31,12,15','2026-05-01,12,1e999','2026-06-04,12,0'] } })(url, options)
  }
  const result = await loadMarket('stock', '600519', { now, fetch })
  assert.match(urls[0], /sh600519,day,,,160,qfq/)
  assert.match(urls[1], /secid=1\.600519.*fqt=1/)
  assert.deepEqual(result.points, [{ date:'2026-06-05', close:20 }])
  assert.equal(result.source, '东方财富')
})

test('timeout aborts the subrequest; no raw errors exposed', async () => {
  const fetch = async (_, {signal}) => new Promise((_, reject) =>
    signal.addEventListener('abort', () => reject(Error('sensitive')), {once:true}))
  await assert.rejects(loadMarket('fund', '110022', { now, fetch, timeoutMs: 8 }), /历史单位净值/)
})

const rss = (title, url = 'https://news.google.com/rss/articles/pubarticle?oc=5', date = 'Fri, 05 Jun 2026 09:00:00 GMT') =>
  '<item><title>' + title + ' - 新闻社</title><source url="https://example.org">新闻社</source>' +
  '<link>' + url + '</link><pubDate>' + date + '</pubDate></item>'
const row = (code, title) => '<tr><td><a href="http://guba.eastmoney.com/news,of' + code +
  ',1800000012.html" title="' + title + '"></a></td><td class="td04">私密昵称</td>' +
  '<td class="td05" width="15%">06-04 18:09</td></tr>'

test('only relevant, recent, uniquely linked titles; comments isolated by fund; no author/body leaks', async () => {
  const feed = rss('示例混合A净值变动') + rss('示例混合A净值变动') + rss('示例混合资产', 'https://evil.com') +
    rss('示例混合净值变化', 'https://news.google.com/rss/articles/otherarticle', 'Wed, 01 Jan 2025 09:00:00 GMT') +
    rss('无关股票', 'https://news.google.com/rss/articles/otherstory')
  const html = row('000001', '其他基金讨论标题') + row('110022', '加群领福利现在报名') +
    row('110022', '&lt;img src=x&gt;近期净值有波动')
  const fetch = async url => new Response(url.includes('news.google.com') ? feed : html)
  const result = await loadEvidence('示例混合A', '110022', { now, kind:'fund', fetch })
  assert.deepEqual(result.items.map(i => [i.title, i.kind]), [
    ['示例混合A净值变动', 'news'], ['近期净值有波动', 'comment']
  ])
  assert.doesNotMatch(JSON.stringify(result), /私密昵称|img src|evil\.com/)
  assert.match(result.warnings.join(' '), /未核实观点/)
  assert.ok(result.links.some(x => x.kind === 'wechat'))
})

test('stock announcement requires exact code, valid id and recent date', async () => {
  const a = {art_code:'AN202606051832628858', title:'示例公司公告', notice_date:'2026-06-05 00:00:00', codes:[{stock_code:'600519'}]}
  const list = [a, {...a, codes:[{stock_code:'600520'}], title:'其他公司公告'}, {...a, art_code:'../../bad', title:'无效链接'}]
  const fetch = async url => url.includes('news.google') ? new Response('', {status:503}) : Response.json({ data:{list} })
  const result = await loadEvidence('示例公司', '600519', { now, kind:'stock', fetch })
  assert.deepEqual(result.items.map(i => i.kind), ['announcement'])
  assert.match(result.items[0].url, /detail\/600519\/AN202606051832628858\.html$/)
  assert.ok(result.links.some(i => i.url.includes('list,600519.html')))
})

test('links and explicit missing coverage survive upstream outages; search input encoded', async () => {
  const result = await loadEvidence('测试&a=1', '110022', { now, fetch: async () => {throw Error('offline')} })
  assert.deepEqual(result.items, [])
  assert.ok(result.warnings.length >= 2)
  assert.ok(result.links.every(link => link.url.startsWith('https://') && !link.url.includes('&a=1')))
})

test('fund RSS requires exact fund name or explicit fund code; overlapping fund names never match', async () => {
  const titles = ['华夏成长发现混合A基金重仓该股', '华夏成长混合净值更新',
    '华夏成长混合A净值更新', '基金代码：000001净值更新', '平安银行000001公告'];
  const fetch = async url => new Response(url.includes('news.google') ?
    titles.map((t,i)=>rss(t,'https://news.google.com/rss/articles/article00'+i)).join('') : '');
  const evidence = (name,code)=>loadEvidence(name,code,{now,kind:'fund',fetch});
  assert.deepEqual((await evidence('华夏成长混合','000001')).items.map(i=>i.title),[titles[1],titles[3]]);
  assert.deepEqual((await evidence('华夏成长发现混合A','027193')).items.map(i=>i.title),[titles[0]]);
});
