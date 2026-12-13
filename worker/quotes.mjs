// Intraday observations only. The daily series, disclosed NAV and the time of
// the HTTP request must never stand in for a missing observation or timestamp.
const MINUTE = 60000
const DAY = 1440 * MINUTE
const CN = 480 * MINUTE
const LIMIT = 64 * 1024

async function read(url, options, encoding = 'utf-8') {
  const timerController = new AbortController()
  const timeout = Math.min(4000, Math.max(1, Number(options.timeoutMs) || 1800))
  const timer = setTimeout(() => timerController.abort(), timeout)
  try {
    const decoder = new TextDecoder(encoding, {fatal:true})
    const res = await (options.fetch ?? options.fetchImpl ?? fetch)(url, {
      redirect:'error', credentials:'omit', signal:timerController.signal
    })
    if (!res.ok || !res.body || Number(res.headers.get('content-length')) > LIMIT)
      throw Error('行情不可用')
    const reader = res.body.getReader()
    let text = '', bytes = 0
    for (;;) {
      const {done, value} = await reader.read()
      if (done) return text + decoder.decode()
      if ((bytes += value.byteLength) > LIMIT) throw Error('行情响应过大')
      text += decoder.decode(value, {stream:true})
    }
  } catch (err) {
    timerController.abort()
    throw err
  } finally {
    clearTimeout(timer)
  }
}

// Conservative mainland session windows, not a holiday calendar. Require a
// recent, in-session provider timestamp as well; never promise real-time data.
function inSession(ms) {
  const local = new Date(ms + CN)
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes()
  return local.getUTCDay() % 6 !== 0 &&
    ((minute >= 570 && minute < 690) || (minute >= 780 && minute < 900))
}

function validDay(day) {
  return typeof day === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day
}

function timing(observedAt, now) {
  if (!validDay(observedAt.slice(0, 10)) ||
      !/T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\+08:00$/.test(observedAt)) throw Error()
  const ms = Date.parse(observedAt)
  if (!(ms <= now && now - ms < 14 * DAY) || new Date(ms + CN).getUTCDay() % 6 === 0) throw Error()
  const active = inSession(now)
  const fresh = active && inSession(ms) && now - ms <= 5 * MINUTE
  const note = fresh ? '行情可能延迟，请核对报价时间。' :
    active ? '报价已延迟或休市，仅展示上次行情。' : '非正常交易时段，仅展示上次行情。'
  return {observedAt, fresh, note}
}

function label(v) {
  if (typeof v !== 'string' || !v.trim() || v.length > 96 ||
      /[<>\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufffd]/.test(v)) throw Error()
  return v.trim()
}

function decimal(v) {
  if (typeof v !== 'number' && !(typeof v === 'string' && /^[+-]?\d{1,10}(?:\.\d{1,10})?$/.test(v))) throw Error()
  if (!Number.isFinite(Number(v))) throw Error()
  return Number(v)
}

function price(v) {
  const p = decimal(v)
  if (!(p > 0 && p < 1e10)) throw Error()
  return p
}

function parseFund(text, code, now) {
  // Only a single literal jsonpgz(...) call containing strict JSON is allowed.
  const wrapped = /^jsonpgz\(\s*(\{[\s\S]*\})\s*\);?$/.exec(text.trim())
  if (!wrapped) return null
  const item = JSON.parse(wrapped[1])
  if (item.fundcode !== code || typeof item.gztime !== 'string' ||
      !/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(item.gztime) ||
      !validDay(item.jzrq) || item.jzrq >= item.gztime.slice(0, 10)) return null
  const time = timing(item.gztime.replace(' ', 'T') + ':00+08:00', now)
  // Stale estimates must not displace a later official NAV.
  if (!time.fresh) return null
  const previousNav = price(item.dwjz), estimate = price(item.gsz)
  const changePct = decimal(item.gszzl)
  if (Math.abs((estimate / previousNav - 1) * 100 - changePct) > 0.02 + 0.005 / previousNav) return null
  return {kind:'fund', code, name:label(item.name), status:'available', price:estimate,
    previousNav, previousNavDate:item.jzrq, changePct, priceKind:'盘中估值',
    source:'天天基金', sourceUrl:'https://fund.eastmoney.com/' + code + '.html',
    ...time, note:'盘中估值可能延迟，不是基金公司披露的单位净值。'}
}

function parseStock(row, symbol, now) {
  const code = symbol.slice(2)
  if (!Array.isArray(row) || row[2] !== code || row[0] !== (symbol.startsWith('sh') ? '1' : '51') ||
      typeof row[30] !== 'string' || !/^\d{14}$/.test(row[30])) throw Error()
  const stamp = row[30].replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3T$4:$5:$6+08:00')
  const time = timing(stamp, now)
  const last = price(row[3]), previousClose = price(row[4]), changePct = decimal(row[32])
  if (Math.abs((last / previousClose - 1) * 100 - changePct) > 0.02) throw Error()
  return {kind:'stock', code, name:label(row[1]), status:'available', price:last, previousClose,
    changePct, priceKind:'股票报价', source:'腾讯自选股', sourceUrl:'https://gu.qq.com/' + symbol + '/gp', ...time}
}

export async function loadQuote(kind, code, options = {}) {
  if (!['stock','fund'].includes(kind) || typeof code !== 'string' || !/^\d{6}$/.test(code) ||
      (kind === 'stock' && !/^(?:60[0135]|68[89]|00[0-3]|30[0-2])\d{3}$/.test(code)))
    throw TypeError('请使用六位基金或沪深 A 股代码')
  const now = Number(options.now ?? Date.now())
  if (!Number.isFinite(now)) return null
  if (kind === 'fund') {
    if (!inSession(now)) return null
    try {
      const text = await read('https://fundgz.1234567.com.cn/js/' + code + '.js', options)
      return parseFund(text, code, now)
    } catch { return null }
  }
  const symbol = (code.startsWith('6') ? 'sh' : 'sz') + code
  let quote = null
  try {
    const text = await read('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + symbol + ',day,,,5,qfq', options)
    // qt is the unadjusted ticker, not the adjusted qfqday series.
    quote = parseStock(JSON.parse(text).data[symbol].qt[symbol], symbol, now)
    if (quote.fresh || !inSession(now)) return quote
  } catch { /* Try Tencent's compact feed, with the same validation. */ }
  try {
    const text = await read('https://qt.gtimg.cn/q=' + symbol, options, 'gbk')
    const item = /^v_((?:sh|sz)\d{6})="([^"\r\n]+)";?$/.exec(text.trim())
    if (item?.[1] !== symbol) return quote
    const other = parseStock(item[2].split('~'), symbol, now)
    if (!quote || other.observedAt > quote.observedAt) return other
  } catch { /* Unavailable is different from a zero price or unchanged market. */ }
  return quote
}
