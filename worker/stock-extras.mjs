// Optional, independent of daily stock analysis. Consume data, never provider code.
// Only Shanghai and Shenzhen A shares. 000001 is Ping An Bank, not the SSE index.
const A_SHARE = /^(?:60[0135]|68[89]|00[0-3]|30[0-2])\d{3}$/
const exchange = code => code.startsWith('6') ? 'sh' : 'sz'
const DAY = 86400000
const origin = 'https://web.ifzq.gtimg.cn/appstock/app/'
const localTime = now => new Date(now + DAY / 3).toISOString().slice(0, 16).replace('T', ' ')
const validDate = d => typeof d === 'string' && /^20\d\d-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10) === d &&
  new Date(d).getUTCDay() % 6 !== 0
const decimal = s => (typeof s === 'number' || typeof s === 'string' && /^\d{1,16}(?:\.\d{1,10})?$/.test(s)) &&
  Number.isFinite(+s) && +s >= 0 ? +s : null

// Fixed destinations, no caller-supplied headers/credentials, redirects or eval.
async function read(url, opts) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(1, Math.min(5000, Number(opts.timeoutMs) || 2600)))
  const limit = 128 * 1024
  try {
    const response = await (opts.fetch || opts.fetchImpl || fetch)(url, {
      credentials:'omit', redirect:'error', signal:controller.signal
    })
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit)
      throw Error('行情不可用')
    const decoder = new TextDecoder('utf-8',{fatal:true})
    const reader = response.body.getReader()
    let text = '', bytes = 0
    for (;;) {
      const {value,done} = await reader.read()
      if (done) return text + decoder.decode()
      if ((bytes += value.byteLength) > limit) throw Error('响应过大')
      text += decoder.decode(value,{stream:true})
    }
  } catch (err) {
    controller.abort()
    throw err
  } finally {
    clearTimeout(timer)
  }
}

async function getInstrument(url, id, opts) {
  const reply = JSON.parse(await read(url,opts))
  const block = reply?.data?.[id]
  if (reply?.code !== 0 || !block || (block.qt && block.qt[id]?.[2] !== id.slice(2)))
    throw Error('代码不匹配')
  return block
}

// The same provider can send cumulative shares (e.g. STAR) or lots.
// Infer only when cumulative turnover / quantity verifies one scale against
// observed prices. Hide both derived fields on ambiguous units or counter resets.
function addVolumes(points, counters) {
  let factor = 0, lastVolume = 0, lastAmount = 0
  let low = Infinity, high = 0
  const series = []
  for (const [i,{price}] of points.entries()) {
    const [qty,amount] = counters[i]
    if (qty == null || amount == null || qty < lastVolume || amount < lastAmount ||
        (qty === 0) !== (amount === 0)) return false
    lastVolume = qty
    lastAmount = amount
    high = Math.max(high, price)
    low = Math.min(low, price)
    if (qty === 0) { series.push({volume:0,avg:null}); continue }
    const scales = [1,100].filter(scale => {
      const avg = amount / qty / scale
      return avg >= low * .95 && avg <= high * 1.05
    })
    if (scales.length !== 1 || factor && factor !== scales[0]) return false
    factor = scales[0]
    series.push({volume:qty * factor / 100,avg:Number((amount / qty / factor).toFixed(4))})
  }
  if (!factor) return false
  points.forEach((p,i) => Object.assign(p,series[i]))
  return true
}

async function minuteSeries(id, now, opts) {
  const sourceUrl = origin + 'minute/query?code=' + id
  const base = {status:'unavailable',date:null,asOf:null,period:'1m',points:[],source:'腾讯证券分时',sourceUrl}
  try {
    const {data} = await getInstrument(sourceUrl,id,opts)
    if (!data || typeof data.date !== 'string' || !/^\d{8}$/.test(data.date) ||
        !Array.isArray(data.data) || data.data.length > 512) throw Error()
    const date = data.date.replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3')
    const current = localTime(now)
    if (!validDate(date) || date > current.slice(0,10) || date < localTime(now - 14*DAY).slice(0,10))
      throw Error()
    const points = [], counters = []
    let prior = -1, consecutive = false, gap = false
    for (const row of data.data) {
      if (typeof row !== 'string') throw Error()
      const [hhmm,raw,qty,amount] = row.trim().split(/\s+/)
      if (!/^(?:[01]\d|2[0-3])[0-5]\d$/.test(hhmm)) throw Error()
      const minute = Number(hhmm.slice(0,2))*60 + Number(hhmm.slice(2))
      // Do not join post-close fixed-price prints into the regular-session chart.
      if (minute < 570 || minute > 900 || minute > 690 && minute < 780) continue
      const time = hhmm.slice(0,2) + ':' + hhmm.slice(2)
      const price = decimal(raw)
      if (!price || minute <= prior || date + ' ' + time > current) throw Error()
      if (minute === prior + 1) consecutive = true
      else if (prior >= 0 && !(prior === 690 && (minute === 780 || minute === 781))) gap = true
      prior = minute
      points.push({time,price,avg:null,volume:null})
      counters.push([decimal(qty),decimal(amount)])
    }
    if (!points.length || points.length > 1 && !consecutive) throw Error()
    const validVolume = addVolumes(points,counters)
    const asOf = date + ' ' + points.at(-1).time
    const age = now - Date.parse(asOf.replace(' ','T') + ':00+08:00')
    const note = [
      date !== current.slice(0,10) ? '历史分时，非今日行情。' :
        age > 300000 ? '仅展示上次行情，注意报价时间。' : '分时可能延迟。',
      '北京时间，仅含常规时段，不含盘后交易。',
      points.length === 1 ? '仅有一个观测点。' : gap ? '部分分钟缺报，未补值。' : '',
      validVolume ? '成交量为累计手，均价按累计成交额和成交量推算。' : '成交量或单位未核实，不显示均价和成交量。'
    ].join('')
    return {...base,status:'ok',date,asOf,points,note}
  } catch {
    return {...base,note:'分时暂不可用或数据未通过校验，不以日线替代。'}
  }
}

async function benchmark(id, now, opts) {
  const code = id.startsWith('sh') ? 'sh000001' : 'sz399001'
  const sourceUrl = origin + 'fqkline/get?param=' + code + ',day,,,65,qfq'
  const base = {status:'unavailable',name:code === 'sh000001' ? '上证指数' : '深证成指',code,
    asOf:null,last:null,changePct:null,source:'腾讯证券指数日线',sourceUrl}
  try {
    const {day} = await getInstrument(sourceUrl,code,opts)
    if (!Array.isArray(day) || day.length > 100) throw Error()
    const current = localTime(now)
    const dates = []
    for (const row of day) {
      if (!Array.isArray(row) || !validDate(row[0]) || row[0] > current.slice(0,10) ||
          dates.length && row[0] <= dates.at(-1).date) throw Error()
      if (row[0] === current.slice(0,10) && current.slice(-5) < '15:05') continue
      const close = decimal(row[2])
      if (!close) throw Error()
      dates.push({date:row[0],close})
    }
    if (dates.length < 2 || dates.at(-1).date < localTime(now - 14*DAY).slice(0,10)) throw Error()
    const {date:asOf,close:last} = dates.at(-1)
    const changePct = Number(((last / dates.at(-2).close - 1) * 100).toFixed(2))
    return {...base,status:'ok',asOf,last,changePct,note:'最近可用收盘及较前收盘涨跌幅，不代表实时行情或全市场涨跌家数。'}
  } catch {
    return {...base,note:'指数收盘数据暂不可用。'}
  }
}

export async function loadStockExtras(code, options = {}) {
  if (typeof code !== 'string' || !A_SHARE.test(code)) throw new TypeError('请填写沪深 A 股六位代码')
  const id = exchange(code) + code, now = Number(options.now ?? Date.now())
  const [minute,index] = await Promise.all([minuteSeries(id,now,options),benchmark(id,now,options)])
  const warnings = [minute,index].filter(s => s.status !== 'ok').map(s => s.note)
  if (minute.date && index.asOf && minute.date !== index.asOf) warnings.push('分时与指数日期不同，请分别核对。')
  return {code,minute,benchmark:index,warnings}
}

export async function searchStocks(keyword, options = {}) {
  const q = typeof keyword === 'string' ? keyword.trim() : ''
  if (!/^[\p{Script=Han}A-Za-z0-9*]{1,24}$/u.test(q)) throw new TypeError('请输入股票名称、拼音或代码')
  const url = 'https://smartbox.gtimg.cn/s3/?v=2&q=' + encodeURIComponent(q) + '&t=all'
  try {
    const raw = await read(url,options)
    const match = /^\s*v_hint\s*=\s*("(?:[^"\\]|\\.)*")\s*;?\s*$/.exec(raw)
    if (!match) throw Error()
    const items = [], seen = new Set()
    for (const row of JSON.parse(match[1]).split('^').slice(0,60)) {
      const [market,code,name,,category] = row.split('~')
      if (category !== 'GP-A' || !A_SHARE.test(code) || market !== exchange(code) || seen.has(code) ||
          !name || !/^[\p{Script=Han}A-Za-z0-9* .·()-]{1,40}$/u.test(name) || !name.trim()) continue
      if (/^\d{6}$/.test(q) && code !== q) continue
      seen.add(code)
      items.push({kind:'stock',code,name:name.trim(),exchange:market})
      if (items.length === 10) break
    }
    return {items,warnings:items.length ? [] : ['未找到匹配的沪深 A 股，可改用六位代码。']}
  } catch {
    return {items:[],warnings:['股票名称检索暂不可用，可直接输入六位代码。']}
  }
}

// Separate opt-in request. type=2 is Eastmoney's *single quarter* series;
// cumulative EPS is not additive in general and is never used as a fallback.
// Period end is not disclosure time. Never use this endpoint as a point-in-time
// financial statement source for historical signals or backtests.
export async function loadStockEarnings(code, options = {}) {
  if (typeof code !== 'string' || !A_SHARE.test(code)) throw new TypeError('请填写沪深 A 股六位代码')
  const market = exchange(code).toUpperCase()
  const sourceUrl = 'https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/ZYZBAjaxNew?code=' +
    market + code + '&type=2'
  const base = {status:'unavailable',period:null,asOf:null,eps:null,previousEps:null,epsYoYPct:null,
    source:'东方财富 F10 单季指标',sourceUrl}
  try {
    const {data} = JSON.parse(await read(sourceUrl,options))
    if (!Array.isArray(data) || !data.length || data.length > 40) throw Error()
    const now = Number(options.now ?? Date.now())
    const today = localTime(now).slice(0,10)
    const rows = new Map()
    for (const row of data) {
      if (row?.SECURITY_CODE !== code || row.SECUCODE !== code + '.' + market ||
          typeof row.REPORT_DATE !== 'string' || !/^20\d\d-(?:03-31|06-30|09-30|12-31)(?: 00:00:00)?$/.test(row.REPORT_DATE))
        throw Error()
      const date = row.REPORT_DATE.slice(0,10)
      if (date >= today || rows.has(date)) throw Error()
      rows.set(date,row)
    }
    const asOf = [...rows.keys()].sort().at(-1)
    if (asOf < localTime(now - 240*DAY).slice(0,10)) throw Error()
    const year = Number(asOf.slice(0,4))
    const quarter = Number(asOf.slice(5,7)) / 3
    const current = rows.get(asOf)
    const prior = rows.get(String(year-1) + asOf.slice(4))
    const eps = current.EPSJB
    if (!Number.isFinite(eps) || Math.abs(eps) > 1e6) throw Error()
    const previousEps = prior && prior.ORG_CODE && prior.ORG_CODE === current.ORG_CODE &&
      Number.isFinite(prior.EPSJB) && Math.abs(prior.EPSJB) <= 1e6 ? prior.EPSJB : null
    const epsYoYPct = previousEps >= 0.000001 ? Number(((eps/previousEps-1)*100).toFixed(2)) : null
    const note = '单季基本每股收益（元/股），日期是报告期末，不是公告日。' +
      (epsYoYPct == null ? '去年同期缺失、不可比或基数非正/过小，不计算同比。' : '同比按两期已列示数值计算。')
    return {...base,status:'ok',period:year + 'Q' + quarter,asOf,eps,previousEps,epsYoYPct,note}
  } catch {
    return {...base,note:'单季每股收益暂不可用，不用累计值或日线推算。'}
  }
}
