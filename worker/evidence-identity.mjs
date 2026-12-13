// A shared marketing stem does not identify a fund or its share class.
export function matchesFundTitle(title, name, code) {
  if (typeof title !== 'string' || !name || !/^\d{6}$/.test(code)) return false;
  const normalized = s => s.normalize('NFKC').replace(/\s+/g, '');
  const t = normalized(title), n = normalized(name);
  const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exactName = new RegExp(escaped + '(?![A-Za-z0-9])', 'u');
  const explicitCode = new RegExp('(?:基金代码:?' + code + '(?![0-9])|[(]' + code + '[)])', 'u');
  return exactName.test(t) || explicitCode.test(t);
}

export function filterFundEvidence(evidence, name, code) {
  const original = Array.isArray(evidence?.items) ? evidence.items : [];
  const items = original.filter(item => {
    if (item?.kind === 'news' || item?.kind === 'wechat')
      return matchesFundTitle(item.title, name, code);
    if (item?.kind !== 'comment' && item?.kind !== 'announcement') return false;
    try {
      const url = new URL(item.url);
      return url.origin === 'https://guba.eastmoney.com' &&
        new RegExp('^/news,of' + code + ',[0-9]{5,16}\\.html$').test(url.pathname);
    } catch { return false; }
  });
  const warnings = [...(Array.isArray(evidence?.warnings) ? evidence.warnings : [])];
  if (items.length !== original.length) {
    const removed = '已排除不能确认属于该基金的资讯。';
    if (!warnings.includes(removed)) warnings.push(removed);
    const missing = '未获取到近 30 天相关公开新闻标题';
    if (!items.some(i=>i.kind === 'news') && !warnings.includes(missing)) warnings.push(missing);
  }
  return {...evidence, items, warnings};
}
