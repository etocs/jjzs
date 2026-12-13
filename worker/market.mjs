// Public daily series and source metadata. Never evaluate provider scripts or
// follow links from the returned data. Extracted text remains untrusted.
import {matchesFundTitle} from './evidence-identity.mjs';
import {stockRow} from './technical.mjs';
const hosts = new Set([
  'fund.eastmoney.com', 'web.ifzq.gtimg.cn', 'push2his.eastmoney.com',
  'news.google.com', 'np-anotice-stock.eastmoney.com'
])
const DAY = 86400000
const todayCN = ms => new Date(ms + DAY / 3).toISOString().slice(0, 10)
const validDay = d => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d

function checkCode(kind, code) {
  if (!['stock','fund'].includes(kind) || typeof code !== 'string' || !/^\d{6}$/.test(code))
    throw new TypeError('请使用六位数字基金或股票代码')
  if (kind === 'stock' && !/^(?:60[0135]|68[89]|00[0-3]|30[0-2])\d{3}$/.test(code))
    throw new TypeError('目前仅支持沪深 A 股代码')
}

async function read(url, options, limit = 512 * 1024) {
  const u = new URL(url)
  if (u.protocol !== 'https:' || !hosts.has(u.host) || u.username || u.password)
    throw Error('数据源不受支持')
  const controller = new AbortController()
  const timeout = Math.min(10000, Math.max(1, Number(options.timeoutMs) || 4800))
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const response = await (options.fetch || options.fetchImpl || fetch)(u.href, {
      signal: controller.signal, redirect: 'error', credentials: 'omit'
    })
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit)
      throw Error('数据源不可用')
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let size = 0, result = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return result + decoder.decode()
      if ((size += value.byteLength) > limit) {
        controller.abort()
        throw Error('响应过大')
      }
      result += decoder.decode(value, { stream: true })
    }
  } finally {
    clearTimeout(timer)
  }
}

function clean(value, n = 96) {
  if (typeof value !== 'string') return ''
  return value.slice(0, 480).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(?:amp|lt|gt|quot|apos|#39|nbsp);/gi, x => ({
      '&amp;':'&', '&lt;':'<', '&gt;':'>', '&quot;':'"', '&apos;':"'", '&#39;':"'", '&nbsp;':' '
    })[x.toLowerCase()]).replace(/<[^>]*>/g, ' ')
    .replace(/[<>\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, n)
}

function series(name, rows, source, sourceUrl, priceKind, lastAllowed) {
  const values = new Map()
  for (const [date, raw, corporateAction, extras] of rows) {
    const close = typeof raw === 'number' ? raw :
      typeof raw === 'string' && /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : NaN
    if (validDay(date) && date <= lastAllowed && date >= '1990-01-01' &&
        Number.isFinite(close) && close > 0) {
      const prior = values.get(date)
      if (prior && prior.close !== close) throw Error('同一交易日有冲突报价')
      const point = {date, close, ...(extras??{})}
      if (corporateAction || prior?.corporateAction) point.corporateAction = true
      values.set(date, point)
    }
  }
  const points = Array.from(values.keys()).sort().slice(-160).map(date => values.get(date))
  name = clean(name, 64)
  if (!name || !points.length) throw Error('暂无行情')
  return { name, points, source, sourceUrl, asOf: points.at(-1).date, priceKind }
}

export async function loadMarket(kind, code, options = {}) {
  checkCode(kind, code)
  const now = Number(options.now ?? Date.now())
  const day = todayCN(now)
  if (kind === 'fund') {
    let script = ''
    try {
      script = await read('https://fund.eastmoney.com/pingzhongdata/' + code + '.js', options, 2 * 1024 * 1024)
      if (script.match(/\bvar\s+fS_code\s*=\s*"(\d{6})"/)?.[1] !== code) throw Error()
      const name = script.match(/\bvar\s+fS_name\s*=\s*"([^"]{1,90})"/)?.[1]
      const data = JSON.parse(script.match(/\bvar\s+Data_netWorthTrend\s*=\s*(\[[^;]*\])\s*;/)?.[1] || '[]')
      // Eastmoney's trend runs oldest to newest. Mark reported dividends or
      // share conversions so a raw NAV drop need not trigger a trading signal.
      const recent = data[0]?.x > data.at(-1)?.x ? data.slice(0, 240) : data.slice(-240)
      const rows = recent.flatMap(p => {
        if (!Number.isSafeInteger(p?.x) || p.x <= 0 || p.x > now) return []
        const event = String(p.unitMoney ?? '').trim()
        return [[todayCN(p.x), p.y, !!event && event !== '--' && Number(event) !== 0]]
      })
      return series(name, rows, '天天基金', 'https://fund.eastmoney.com/' + code + '.html', '单位净值', day)
    } catch {
      if (/\bvar\s+ishb\s*=\s*true\b/.test(script)) throw Error('货币基金收益口径不同，不适用单位净值分析')
      throw Error('未取到基金历史单位净值，请核对代码或稍后再试')
    }
  }

  const sh = code.startsWith('6'), symbol = (sh ? 'sh' : 'sz') + code
  // A daily bar can already be present while trading. Leave a publication buffer.
  const through = now < Date.parse(day + 'T15:05:00+08:00') ? todayCN(now - DAY) : day
  try {
    const url = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + symbol + ',day,,,160,qfq'
    const item = JSON.parse(await read(url, options)).data[symbol]
    const quote = item.qt[symbol]
    if (quote[2] !== code) throw Error()
    const rows = item.qfqday.map(stockRow)
    return series(quote[1], rows, '腾讯自选股', 'https://gu.qq.com/' + symbol + '/gp', '前复权收盘价', through)
  } catch {
    // Never splice providers or substitute unadjusted rows for adjusted prices.
    try {
      const url = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=' + (sh ? '1.' : '0.') + code +
        '&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56&klt=101&fqt=1&end=20500101&lmt=160'
      const item = JSON.parse(await read(url, options)).data
      if (item.code !== code || Number(item.market) !== (sh ? 1 : 0)) throw Error()
      const rows = item.klines.map(line => stockRow(line.split(',')))
      return series(item.name, rows, '东方财富', 'https://quote.eastmoney.com/' + symbol + '.html', '前复权收盘价', through)
    } catch {
      throw Error('未取到沪深 A 股前复权日线，请核对代码或稍后再试')
    }
  }
}

// RSS headline and canonical Google article link only, never descriptions or HTML.
async function news(name, code, kind, options, now) {
  const query = encodeURIComponent(name)
  const xml = await read('https://news.google.com/rss/search?q=' + query + '&hl=zh-CN&gl=CN&ceid=CN:zh-Hans', options)
  const items = []
  const base = name.replace(/[A-Z]$/i, '')
  const term = base.replace(/(?:混合|股票|债券|指数)$/, '')
  for (const chunk of xml.split('<item>', 81).slice(1)) {
    const item = chunk.split('</item>', 1)[0]
    const url = item.match(/<link>(https:\/\/news\.google\.com\/rss\/articles\/[\w-]{8,1500}(?:\?oc=\d+)?)<\/link>/)?.[1]
    const time = Date.parse(item.match(/<pubDate>([^<]{1,64})<\/pubDate>/)?.[1])
    const source = clean(item.match(/<source\b[^>]*>([^<]{1,100})<\/source>/)?.[1], 32) || 'Google 新闻'
    const headline = clean(item.match(/<title>([\s\S]{1,450}?)<\/title>/)?.[1])
    const title = headline.endsWith(' - ' + source) ? headline.slice(0, -source.length - 3) : headline
    if (!url || !(time <= now && time >= now - 30 * DAY)) continue
    if (kind === 'fund' ? !matchesFundTitle(title, name, code) :
        !title.includes(name) && !(base.length >= 4 && title.includes(base)) &&
        !(term.length >= 4 && title.includes(term))) continue
    const wechat = /<source url="https:\/\/mp\.weixin\.qq\.com\/?">/.test(item)
    items.push({ title, url, date: todayCN(time), source, kind: wechat ? 'wechat' : 'news' })
  }
  return items.sort(newest).slice(0, 6)
}

async function announcements(code, options) {
  const url = 'https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=10&page_index=1&ann_type=A&stock_list=' + code
  const data = JSON.parse(await read(url, options)).data
  return data.list.filter(a => /^AN\d{12,24}$/.test(a.art_code) &&
    a.codes?.some(x => x.stock_code === code)).slice(0, 4).map(a => ({
      title: clean(a.title_ch || a.title), date: a.notice_date.slice(0, 10),
      url: 'https://data.eastmoney.com/notices/detail/' + code + '/' + a.art_code + '.html',
      source: '东方财富 · 公司公告', kind: 'announcement'
    }))
}

// Only titles shown on the public fund overview. No account metadata, post
// bodies, forum crawls or access challenges. The displayed time is last activity.
async function comments(code, options, now) {
  const html = await read('https://fund.eastmoney.com/' + code + '.html', options)
  const items = []
  for (const row of html.split('</tr>')) {
    const post = row.match(/href="https?:\/\/guba\.eastmoney\.com\/news,of(\d{6}),(\d{5,16})\.html"\s+title="([^"]{1,300})"/)
    const stamp = row.match(/class="td05"[^>]*>\s*(\d\d-\d\d)\s+\d\d:\d\d/)
    if (!post || post[1] !== code || !stamp) continue
    const title = clean(post[3])
    if (title.length < 6 || /(?:微信|加群|扫码|私信|https?:|\d{10,})/i.test(title)) continue
    const day = todayCN(now)
    const year = Number(day.slice(0, 4)) - (stamp[1] > day.slice(5) ? 1 : 0)
    const notice = row.includes('class="gonggao"')
    items.push({ title, date: year + '-' + stamp[1],
      url: 'https://guba.eastmoney.com/news,of' + code + ',' + post[2] + '.html',
      source: notice ? '天天基金 · 公告动态' : '天天基金 · 基金吧动态',
      kind: notice ? 'announcement' : 'comment' })
  }
  return items.sort(newest).slice(0, 4)
}

const newest = (a, b) => b.date.localeCompare(a.date)

export async function loadEvidence(name, code, options = {}) {
  const kind = options.kind ?? 'fund'
  checkCode(kind, code)
  name = clean(name, 64)
  if (!name) throw new TypeError('缺少标的名称')
  const now = Number(options.now ?? Date.now()), day = todayCN(now)
  const query = encodeURIComponent(name)
  const links = [
    { title: '搜狗微信 · 检索公众号文章', url: 'https://weixin.sogou.com/weixin?type=2&query=' + query,
      kind: 'wechat', source: '搜狗微信' },
    { title: kind === 'fund' ? '查看基金吧讨论' : '查看股吧讨论',
      url: 'https://guba.eastmoney.com/list,' + (kind === 'fund' ? 'of' : '') + code + '.html',
      kind: 'comment', source: '东方财富' },
    { title: '东方财富 · 检索新闻', url: 'https://so.eastmoney.com/news/s?keyword=' + query,
      kind: 'news', source: '东方财富' }
  ]
  const results = await Promise.allSettled([
    news(name, code, kind, options, now),
    kind === 'fund' ? comments(code, options, now) : announcements(code, options)
  ])
  const seen = new Set(), warnings = []
  const cutoff = todayCN(now - 30 * DAY)
  const items = results.flatMap(r => r.status === 'fulfilled' ? r.value : [])
    .filter(i => i.title && validDay(i.date) && i.date >= cutoff && i.date <= day)
    .sort(newest).filter(i => {
      if (seen.has(i.title) || seen.has(i.url)) return false
      seen.add(i.title); seen.add(i.url)
      return true
    })
  if (!items.some(i => i.kind === 'news')) warnings.push('未获取到近 30 天相关公开新闻标题')
  if (!items.some(i => i.kind === 'wechat')) warnings.push('公众号仅提供检索入口，未纳入本次复盘')
  if (kind === 'fund') warnings.push(items.some(i => i.kind === 'comment')
    ? '基金吧为未核实观点，日期按列表动态时间，不作交易依据'
    : '未取到近期基金吧评论标题，仅提供讨论入口')
  else if (!items.some(i => i.kind === 'announcement')) warnings.push('未获取到近 30 天公司公告')
  return { items, links, warnings }
}
