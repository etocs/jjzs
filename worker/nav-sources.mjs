// Additional sources for open-end funds. All URLs are fixed here. Never use
// provider HTML/scripts as executable code or pass credentials to the browser.
const DAY = 86400000
const CN = 8 * 3600000
const guguDocs = 'https://www.gugudata.com/api/details/fundvalueestimation'
const issuer = {
  '110022': ['易方达基金', 'https://www.efunds.com.cn/Mobile/fund/110022.shtml', 'utf-8'],
  '000001': ['华夏基金', 'https://www.chinaamc.com/fund/000001/index.shtml', 'gbk']
}

function check(code) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw TypeError('请使用六位基金代码')
}

async function get(url, options, encoding = 'utf-8', limit = 512 * 1024) {
  const decoder = new TextDecoder(encoding, {fatal:true})
  const controller = new AbortController()
  const timeout = Math.min(6000, Math.max(1, Number(options.timeoutMs) || 4000))
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const response = await (options.fetch ?? options.fetchImpl ?? fetch)(url, {
      redirect:'error', credentials:'omit', signal:controller.signal, cache:'no-store'
    })
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit)
      throw Error()
    const reader = response.body.getReader()
    let bytes = 0, text = ''
    for (;;) {
      const {done, value} = await reader.read()
      if (done) return text + decoder.decode()
      if ((bytes += value.byteLength) > limit) throw Error()
      text += decoder.decode(value, {stream:true})
    }
  } catch {
    controller.abort()
    // Fetch errors can contain a URL, which can contain an API credential.
    throw Error('数据源暂不可用')
  } finally { clearTimeout(timer) }
}

function dayOK(date, now) {
  if (typeof date !== 'string' || !/^20\d{2}-\d\d-\d\d$/.test(date)) return false
  const day = Date.parse(date)
  return Number.isFinite(day) && new Date(day).toISOString().slice(0,10) === date &&
    day <= now + CN && day > now + CN - 14 * DAY
}

function number(value) {
  if (typeof value === 'string' && /^[+-]?\d{1,8}(?:\.\d{1,12})?$/.test(value)) return Number(value)
  if (Number.isFinite(value)) return value
  throw Error()
}

function positive(value) {
  const n = number(value)
  if (!(n > 0 && n < 1e8)) throw Error()
  return n
}

function nameOf(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 96 ||
      /[<>\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufffd]|货币市场|货币(?:型|[A-Z]|$)/.test(raw)) throw Error()
  return raw.trim()
}

function daily(code, rawName, value, pct, date, source, sourceUrl, now) {
  if (!dayOK(date, now)) return null
  return {kind:'fund', code, name:nameOf(rawName), price:positive(value), observedAt:date,
    changePct:number(pct), priceKind:'已披露单位净值', status:'available', fresh:false,
    source, sourceUrl, note:'按净值日展示已披露单位净值，非盘中估算，不触发盘中提醒。'}
}

async function fromSina(code, options, now) {
  const url = 'https://finance.sina.com.cn/fund/quotes/' + code + '/bc.shtml'
  const text = await get(url, options)
  const id = text.match(/<h1 class="fund_name">([^<]{1,96})<\/h1>\s*<span class="fund_code">\((\d{6})\)<\/span>/)
  const block = text.split('id="fund_info_blk2">',2)[1]?.slice(0,4096)
  if (id?.[2] !== code || !block) return null
  const date = block.match(/<div class="fund_data_date">数据日期：(\d{4}-\d\d-\d\d)<\/div>/)?.[1]
  const price = block.match(/>单位净值<\/span>\s*<br\/>\s*<span class="fund_data">([\d.]+)<\/span>/)?.[1]
  const change = block.match(/>涨跌幅<\/span>\s*<br\/>\s*<span class="fund_data(?:_green|_red)?">([+\d.-]+)%<\/span>/)?.[1]
  return daily(code,id[1],price,change,date,'新浪财经',url,now)
}

async function fromTencent(code, options, now) {
  const url = 'https://qt.gtimg.cn/q=jj' + code
  const body = await get(url, options, 'gbk', 8192)
  const match = /^v_jj(\d{6})="([^"\r\n]+)";?$/.exec(body.trim())
  if (match?.[1] !== code) return null
  const fields = match[2].split('~')
  // Only the dated, disclosed fields. [2:5] can be null/zero placeholders;
  // [6] is the cumulative NAV, not the price of a unit.
  if (fields[0] !== code || fields.length !== 10 || fields[9] !== '') return null
  return daily(code,fields[1],fields[5],fields[7],fields[8],'腾讯自选股',url,now)
}

async function fromIssuer(code, options, now) {
  if (!Object.hasOwn(issuer,code)) return null
  const [source,url,encoding] = issuer[code]
  const text = await get(url, options, encoding)
  if (code === '110022') {
    const id = text.match(/<span class="fundname" data-shortname="([^"]{1,96})">[^<]{1,160}<\/span>\s*<\/div>\s*<div class="header-num">\s*(\d{6})\s*<\/div>/)
    if (id?.[2] !== code) return null
    const price = text.match(/>单位净值\(元\)<\/div>\s*<div id="net-today"[^>]*>([\d.]+)<\/div>/)?.[1]
    const change = text.match(/>日涨跌<\/div>\s*<div id="net-scale"[^>]*>([+\d.-]+)%<\/div>/)?.[1]
    const date = text.match(/基金净值日期：<span class="nav-update">(\d{4}-\d\d-\d\d)<\/span>/)?.[1]
    return daily(code,id[1],price,change,date,source,url,now)
  }
  const id = text.match(/<div id="nametext"[^>]*><a title="([^"]{1,96})" id="text">[^<]{1,160}<\/a><\/div>\s*<div id="codetext"[^>]*>（基金代码：(\d{6})）<\/div>/)
  if (id?.[2] !== code) return null
  const nav = text.match(/<div class="t1">\s*([\d.]+)\s*<\/div>\s*<div class="t2">\s*净值\s*（(\d{4}-\d\d-\d\d)）<\/div>/)
  const change = text.match(/<span style="[^"]*">\s*([+\d.-]+)%<\/span>\s*<\/div>\s*<div class="t2">\s*日涨跌幅\s*<\/div>/)?.[1]
  return daily(code,id[1],nav?.[1],change,nav?.[2],source,url,now)
}

export async function loadPublishedNav(code, options = {}) {
  check(code)
  const now = Number(options.now ?? Date.now())
  const loaders = {sina:fromSina, tencent:fromTencent, issuer:fromIssuer}
  if (options.provider !== undefined && !Object.hasOwn(loaders,options.provider)) return null
  const list = options.provider ? [loaders[options.provider]] :
    [Object.hasOwn(issuer,code) ? fromIssuer : fromTencent, fromSina]
  const quotes = (await Promise.all(list.map(load => load(code,options,now).catch(() => null))))
    .filter(Boolean).sort((a,b) => b.observedAt.localeCompare(a.observedAt))
  // Do not average providers, guess a winner on a disagreement or splice NAVs.
  if (quotes.length > 1 && quotes[0].observedAt === quotes[1].observedAt &&
      quotes[0].price !== quotes[1].price) return null
  return quotes[0] ?? null
}

function inSession(ms) {
  const local = new Date(ms + CN)
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes()
  return local.getUTCDay() % 6 !== 0 &&
    ((minute >= 570 && minute < 690) || (minute >= 780 && minute < 900))
}

// Opt-in server-only provider. No key = no request. Never use demo data.
// Wire format: https://www.gugudata.com/api/details/fundvalueestimation
export async function loadGuguQuote(code, options = {}) {
  check(code)
  const {appKey} = options
  const now = Number(options.now ?? Date.now())
  if (typeof appKey !== 'string' || !appKey.trim() || appKey.length > 256) return null
  try {
    const url = new URL('https://api.gugudata.com/fund/fund-value-estimation')
    url.searchParams.set('symbol',code)
    url.searchParams.set('appkey',appKey)
    const data = JSON.parse(await get(url.href,options,'utf-8',32768))
    if (data.DataStatus?.StatusCode !== 100 || !Array.isArray(data.Data) || data.Data.length !== 1) return null
    const q = data.Data[0]
    if (q.FundCode !== code || /货币|理财/.test(q.FundType) || !dayOK(q.ReferenceNAVDate,now)) return null
    const stamp = typeof q.SnapshotTime === 'string' &&
      /^(\d{4}-\d\d-\d\d)(?: ([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?)?$/.exec(q.SnapshotTime)
    if (!stamp || !dayOK(stamp[1],now)) return null
    if (q.IsEstimated === false && q.EstimateStatus === 'UNAVAILABLE' &&
        q.EstimateMethod === 'LATEST_OFFICIAL_NAV' && stamp[1] === q.ReferenceNAVDate) {
      return daily(code,q.FundName,q.NetAssetValue,q.DailyGrowthRate,stamp[1],'咕咕数据',guguDocs,now)
    }
    const holdings = q.EstimateMethod === 'INTERNAL_HOLDINGS_V1'
    if (q.IsEstimated !== true || q.EstimateStatus !== 'AVAILABLE' ||
        (!holdings && q.EstimateMethod !== 'UPSTREAM_REALTIME') ||
        !stamp[2] || q.ReferenceNAVDate >= stamp[1]) return null
    const observedAt = stamp[1] + 'T' + stamp[2] + ':' + stamp[3] + ':' + (stamp[4] || '00') + '+08:00'
    const at = Date.parse(observedAt)
    if (!inSession(now) || !inSession(at) || at > now || now - at > 300000) return null
    const quote = {kind:'fund', code, name:nameOf(q.FundName), status:'available',
      price:positive(q.EstimatedValue), changePct:number(q.EstimatedGrowthRate), observedAt,
      priceKind:'盘中估值', estimateMethod:q.EstimateMethod, fresh:true, source:'咕咕数据', sourceUrl:guguDocs,
      note:(holdings ? '由数据商按持仓权重推算' : '由数据商提供的盘中估值') + '，可能延迟，不是基金公司披露的单位净值。'}
    // EstimatedGrowthReferenceValue is an inferred base, NOT an official NAV.
    if (Number.isFinite(q.NetAssetValueYesterday) && q.NetAssetValueYesterday > 0) {
      quote.previousNav = positive(q.NetAssetValueYesterday)
      quote.previousNavDate = q.ReferenceNAVDate
    }
    return quote
  } catch { return null }
}
