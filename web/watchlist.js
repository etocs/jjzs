(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const root = byId('watchlist'), search = byId('search');
  if (!root || !search) return;
  const KEY = 'jjzs.watchlist.v1', LIMIT = 20, PARALLEL = 4;
  const thresholds = ['0','0.5','1','2','3','5','10'];
  const rows = new Map(), waiting = new Set();
  let timer, running = 0, checkedAt;
  const valid = item => ['fund','stock'].includes(item?.kind) &&
    typeof item.code === 'string' && /^[0-9]{6}$/.test(item.code);
  const key = item => item.kind + ':' + item.code;
  const label = item => (item.kind === 'fund' ? '基金 ' : 'A 股 ') + item.code;
  const positive = value => Number.isFinite(value) && value > 0;
  const clock = new Intl.DateTimeFormat('zh-CN', {
    timeZone:'Asia/Shanghai', hourCycle:'h23', hour:'2-digit', minute:'2-digit', second:'2-digit'
  });
  // A daily NAV has a date, not a market timestamp. Never synthesize a time for it.
  function stamp(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/.test(value)) return '';
    const time = Date.parse(value);
    if (!Number.isFinite(time) || new Date(value.slice(0,10)).toISOString().slice(0,10) !== value.slice(0,10)) return '';
    if (value.length === 10) return value;
    return new Date(time + 8*3600000).toISOString().slice(0,10) + ' ' + clock.format(time);
  }
  function el(tag, text = '', cls = '') {
    const n = document.createElement(tag);
    n.textContent = text;
    if (cls) n.className = cls;
    return n;
  }
  function button(text, fn, cls = 'secondary') {
    const n = el('button', text, cls);
    n.type = 'button';
    n.addEventListener('click', fn);
    return n;
  }

  const add = button('＋ 加入自选', addCurrent);
  add.id = 'watch-add';
  add.setAttribute('aria-controls','watchlist');
  search.append(add);
  root.classList.add('panel');
  root.setAttribute('aria-labelledby','watch-title');
  const head = el('header','','wl-head'), title = el('h2','自选盯盘');
  title.id = 'watch-title';
  const count = el('span','','wl-count');
  title.append(count);
  const controls = el('div','','wl-controls');
  const thresholdLabel = el('label','涨跌幅绝对值提醒');
  const threshold = el('select');
  threshold.id = 'watch-threshold';
  for (const value of thresholds) {
    const opt = el('option', value === '0' ? '关闭' : '≥ ' + value + '%');
    opt.value = value;
    threshold.append(opt);
  }
  threshold.value = '0';
  thresholdLabel.append(threshold);
  const refresh = button('立即刷新', refreshAll);
  controls.append(thresholdLabel, refresh);
  head.append(title, controls);
  const status = el('p','','small wl-status'), warning = el('p','','small wl-warning');
  const feedback = el('p','','wl-feedback'), list = el('ul','','wl-list');
  const alerts = el('p','','small wl-warning');
  alerts.setAttribute('role','status');
  feedback.setAttribute('role','status');
  warning.setAttribute('role','alert');
  const empty = el('p','在上方选择基金或 A 股，输入六位代码，点击「加入自选」。','wl-empty');
  root.append(head, status, empty, feedback, warning, alerts, list,
    el('p','自选仅存于本机浏览器。页面可见时每 60 秒查询一次，提醒只在本页显示。行情时间为北京时间，可能延迟；基金估值不等于实际净值。站内报价缺失时，浏览器可向腾讯查询股票代码，不发送持仓。','small wl-hint'));

  function save() {
    try {
      const items = [...rows.values()].map(r => r.item);
      localStorage.setItem(KEY, JSON.stringify({items, threshold:threshold.value}));
      warning.textContent = '';
    } catch {
      warning.textContent = '浏览器无法保存自选，本次修改仅在当前页面生效。';
    }
  }
  function restore() {
    try {
      const data = JSON.parse(localStorage.getItem(KEY) || '{}');
      threshold.value = thresholds.includes(data?.threshold) ? data.threshold : '0';
      if (Array.isArray(data?.items)) for (const item of data.items) {
        if (rows.size >= LIMIT) break;
        if (valid(item) && !rows.has(key(item))) insert({kind:item.kind, code:item.code});
      }
    } catch {
      warning.textContent = '无法读取本机自选。仍可在当前页面添加。';
    }
  }
  function summary() {
    count.textContent = ' ' + rows.size + ' / ' + LIMIT;
    empty.hidden = rows.size > 0;
    const busy = waiting.size > 0 || [...rows.values()].some(r => r.request);
    refresh.disabled = !rows.size || busy || document.hidden;
    status.textContent = !rows.size ? '' : document.hidden ? '已暂停' : busy ? '正在查询行情…' :
      checkedAt ? '上次查询 ' + clock.format(checkedAt) + ' · 各项行情时间见下方' : '';
    if (!busy) updateAlerts();
  }
  function updateAlerts() {
    const triggered = [...rows.values()].filter(r => r.triggered).map(r => label(r.item));
    const text = triggered.length ? '达到阈值：' + triggered.join('、') : '';
    if (alerts.textContent !== text) alerts.textContent = text;
  }
  function addCurrent() {
    const item = {kind:byId('kind').value, code:byId('code').value.trim()};
    if (!valid(item)) {
      feedback.textContent = '请选择类型并输入六位数字代码。';
      byId('code').focus();
      return;
    }
    if (rows.has(key(item))) {
      feedback.textContent = label(item) + ' 已在自选中。';
      return;
    }
    if (rows.size >= LIMIT) {
      feedback.textContent = '自选已满，请先移除一项。';
      return;
    }
    const row = insert(item);
    save();
    feedback.textContent = '已添加 ' + label(item) + '。';
    if (!document.hidden) waiting.add(row);
    drain();
  }
  function insert(item) {
    const li = el('li','','wl-item'), body = el('div','','wl-body'), actions = el('div','','wl-actions');
    const row = {item, li, body};
    const view = button('查看复盘', () => {
      byId('kind').value = item.kind;
      byId('code').value = item.code;
      search.requestSubmit();
      byId('state')?.scrollIntoView({block:'start'});
    });
    const remove = button('移除', () => {
      rows.delete(key(item));
      waiting.delete(row);
      row.request?.abort();
      li.remove();
      save();
      summary();
      feedback.textContent = '已移除 ' + label(item) + '。';
      (refresh.disabled ? add : refresh).focus();
    }, 'secondary wl-remove');
    view.setAttribute('aria-label','查看' + label(item) + '的复盘');
    remove.setAttribute('aria-label','移除' + label(item));
    actions.append(view,remove);
    li.append(body,actions);
    list.append(li);
    rows.set(key(item),row);
    render(row);
    return row;
  }
  function render(row) {
    const {item,body,quote:q,error} = row;
    const name = el('div','','wl-name');
    name.append(el('strong', q?.name || label(item)));
    if (q?.name) name.append(el('span',label(item),'small'));
    body.replaceChildren(name);
    const triggered = q?.fresh === true && !document.hidden && !error && Number(threshold.value) > 0 &&
      Number.isFinite(q.changePct) && Math.abs(q.changePct) >= Number(threshold.value);
    row.triggered = triggered;
    row.li.classList.toggle('wl-alert', triggered);
    if (!q) {
      body.append(el('div', error || '等待行情…', error ? 'wl-warning' : 'small'));
      return;
    }
    const change = Number.isFinite(q.changePct) ? (q.changePct > 0 ? '+' : '') + q.changePct.toFixed(2) + '%' : '—';
    const price = el('div','','wl-price');
    price.append(el('strong', q.price.toFixed(item.kind === 'fund' ? 4 : 2)),
      el('span', change, q.changePct > 0 ? 'wl-up' : q.changePct < 0 ? 'wl-down' : ''));
    if (triggered) price.append(el('span','达到阈值','wl-badge'));
    const meta = el('div','','wl-meta small');
    meta.append(el('span',q.priceKind + ' · ' + stamp(q.observedAt)));
    let source = el('span',q.source || '');
    try {
      const url = new URL(q.sourceUrl);
      if (url.protocol === 'https:' && !url.username && !url.password) {
        source = el('a',q.source || '来源');
        source.href = url.href; source.rel = 'noopener noreferrer'; source.target = '_blank';
      }
    } catch { /* Keep provider name as plain text. */ }
    meta.append(source);
    if (item.kind === 'fund' && positive(q.previousNav) && stamp(q.previousNavDate))
      meta.append(el('span','已披露净值 ' + q.previousNav.toFixed(4) + ' · ' + q.previousNavDate));
    body.append(price,meta);
    const note = error ? error + ' 仅保留上次查询结果。' : q.note || (!q.fresh ? '非盘中最新行情，不触发提醒。' : '');
    if (note) body.append(el('div',note,error ? 'small wl-warning' : 'small wl-note'));
  }

  // Each pending row has its own cancellation identity: removing and re-adding
  // the same code, or restoring visibility, cannot resurrect an obsolete response.
  async function query(row) {
    const call = new AbortController();
    row.request = call;
    const timeout = setTimeout(() => call.abort(), 20000);
    try {
      let q;
      try {
        const response = await fetch('/api/quote?' + new URLSearchParams(row.item), {signal:call.signal, cache:'no-store'});
        q = response.ok && (await response.json())?.quote;
      } catch { if(call.signal.aborted)throw Error(); }
      if(row.item.kind==='stock'&&!q?.fresh&&!call.signal.aborted){
        try {
          const {loadBrowserStockQuote}=await import('./quote-parser.js');
          q=(await loadBrowserStockQuote(row.item.code,{signal:call.signal}))||q;
        } catch { /* Same-origin snapshot remains the fallback if CORS or data fails. */ }
      }
      if (call.signal.aborted || !valid(q) || key(q) !== key(row.item) || q.status !== 'available' ||
          !positive(q.price) || !q.priceKind || !stamp(q.observedAt)) throw Error();
      if (row.request !== call) return;
      row.quote = q;
      row.error = '';
    } catch {
      if (row.request === call) row.error = call.signal.aborted ? '查询超时。' : '行情暂不可用，请核对代码或稍后重试。';
    } finally {
      clearTimeout(timeout);
      if (row.request === call) {
        row.request = null;
        if (rows.get(key(row.item)) === row) {
          checkedAt = Date.now();
          render(row);
        }
      }
      running--;
      drain();
    }
  }
  function drain() {
    while (!document.hidden && running < PARALLEL && waiting.size) {
      const row = waiting.values().next().value;
      waiting.delete(row);
      running++;
      query(row);
    }
    summary();
  }
  function refreshAll() {
    if (document.hidden) return;
    for (const row of rows.values()) if (!row.request) waiting.add(row);
    drain();
  }
  function visibility() {
    clearInterval(timer);
    if (document.hidden) {
      waiting.clear();
      for (const row of rows.values()) {
        row.request?.abort();
        row.request = null;
        if (row.quote) {
          row.error = '正在等待重新查询。';
          render(row);
        }
      }
      summary();
    } else {
      refreshAll();
      timer = setInterval(refreshAll, 60000);
    }
  }
  threshold.addEventListener('change', () => {
    save();
    for (const row of rows.values()) render(row);
    updateAlerts();
    feedback.textContent = threshold.value === '0' ? '已关闭提醒。' : '仅标记盘中有效报价，非实时数据不触发提醒。';
  });
  document.addEventListener('visibilitychange', visibility);
  restore();
  visibility();
})();
