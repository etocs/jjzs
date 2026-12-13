'use strict';
const $=x=>document.getElementById(x),nf=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:4});
const format=x=>x==null||!Number.isFinite(Number(x))?'—':nf.format(Number(x));
function el(tag,text='',klass){const n=document.createElement(tag);n.textContent=text;if(klass)n.className=klass;return n;}
function list(id,values){$(id).replaceChildren(...(values||[]).map(s=>el('li',String(s))));}
function anchor(url,title){
  try{let u=new URL(url);if(u.protocol!=='https:')return null;
  const a=el('a',title);a.href=u.href;a.target='_blank';a.rel='noopener noreferrer';return a;}catch{return null;}
}
function sources(id,items){
  $(id).replaceChildren(...(items||[]).slice(0,12).map(x=>{
    const li=el('li');const a=anchor(x.url,x.title||x.source||'来源');if(!a)return null;
    const tag={announcement:'公告',comment:'评论 · 未核实',news:'新闻',wechat:'公众号'}[x.kind];
    li.append(a,el('small',' · '+[tag,x.source,x.date].filter(Boolean).join(' · '),'small'));return li;
  }).filter(Boolean));
}
const svgNS='http://www.w3.org/2000/svg';
function chart(points){
  const root=$('chart');root.replaceChildren();
  const rows=points.filter(x=>Number.isFinite(x.close)).slice(-60);
  if(rows.length<2)return;
  const data=rows.map(x=>x.close),min=Math.min(...data),max=Math.max(...data),span=max-min||1;
  const svg=document.createElementNS(svgNS,'svg');
  svg.setAttribute('viewBox','0 0 760 190');svg.setAttribute('role','img');
  svg.setAttribute('aria-label',`最近${rows.length}个观测，最低 ${format(min)}，最高 ${format(max)}`);
  const append=(tag,attrs,text)=>{const n=document.createElementNS(svgNS,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));if(text)n.textContent=text;svg.append(n);};
  for(let i=0;i<3;i++)append('line',{x1:0,y1:12+i*72,x2:760,y2:12+i*72,stroke:'#294549'});
  append('polyline',{points:data.map((v,i)=>[i*760/(data.length-1),156-144*(v-min)/span].join(',')).join(' '),fill:'none',stroke:'#b1edcb','stroke-width':2});
  append('text',{x:0,y:182,class:'axis'},rows[0].date);
  append('text',{x:760,y:182,'text-anchor':'end',class:'axis'},rows.at(-1).date);
  root.append(svg);
}
function showAi(ai){
  const enabled=ai?.mode==='ai';
  $('aiState').textContent=enabled?`AI 摘要 · ${ai.generatedDay||''} · ${ai.model||''}`:ai?.reason||'未使用 AI。';
  $('aiBody').replaceChildren(...(enabled?[['行情',ai.summary],['资讯',ai.evidence],['风险',ai.risk]].map(([k,v])=>el('p',k+'：'+v)):[]));
}
function show(r){
  const m=r.market,a=r.analysis,e=r.evidence||{};
  $('ticker').textContent=(r.kind==='fund'?'公募基金':'A 股')+' · '+r.code;
  $('name').textContent=m.name||r.code;$('price').textContent=format(a.last??m.points.at(-1)?.close);
  const asOf=a.asOf??m.asOf;
  $('basis').textContent=[m.priceKind,a.unit,asOf].filter(Boolean).join(' · ');
  chart(m.points.filter(p=>!asOf||p.date<=asOf));
  const p=$('provenance');p.replaceChildren(el('span','行情来源：'));
  p.append(anchor(m.sourceUrl,m.source||'数据来源')||el('span',m.source||''),el('span',m.via==='snapshot'?' · 行情源暂不可用，正在显示备用快照；请核对上方观测日期。':' · 不保证实时，请核对行情时间。'));
  $('trend').textContent=a.trend||'走势与情景';$('analysis').textContent=[a.summary,a.trendMethod].filter(Boolean).join(' ');
  const labels={ma5:'MA5',ma20:'MA20',ma60:'MA60',momentum20Pct:'20期涨跌 %',volatility20Pct:'20期波动 %',drawdown20Pct:'20期回撤 %'};
  $('metrics').replaceChildren(...Object.entries(labels).filter(([k])=>a.metrics?.[k]!=null).map(([k,v])=>el('span',v+' '+format(a.metrics[k]))));
  $('scenario').textContent=a.scenario?`未来 ${a.scenario.horizon} 个观测期情景：${format(a.scenario.low)} / ${format(a.scenario.base)} / ${format(a.scenario.high)}。${a.scenario.method||''}`:'';
  list('warnings',a.warnings);
  const d=r.decisions;
  const decisions=d?['buy','sell'].map((key,i)=>{
    const cell=el('div','','level');const value=d[key];
    cell.append(el('b',(i===0?'买入观察':'卖出观察')+' · '+value.state),el('p',value.detail));return cell;
  }):[];
  if(d?.scope)decisions.push(el('p',[d.asOf,d.scope].filter(Boolean).join(' · '),'small'));
  $('decisions').replaceChildren(...decisions);
  const levels=[];
  for(const [k,label] of [['buy','关注买点'],['watch','观察区'],['exit','关注卖点']]){
    const x=a.levels?.[k];if(!x)continue;
    const c=el('div','','level');
    c.append(el('b',label+' · '+format(x.low)+' – '+format(x.high)),el('p','触发：'+(x.trigger||'')),el('p','失效：'+(x.invalidation||''),'small'));levels.push(c);
  }
  if(a.levelMethod)levels.push(el('p',a.levelMethod,'small'));
  if(!levels.length)levels.push(el('p','当前数据不足以给出参考区间。','small'));
  $('levels').replaceChildren(...levels);
  sources('headlines',e.items);sources('links',e.links);
  list('newsWarnings',e.warnings);
  showAi(r.ai);$('report').hidden=false;window.dispatchEvent(new CustomEvent('jjzs-report',{detail:r}));
}
let active,current;
async function search(withAi=false){
  const kind=$('kind').value,code=$('code').value.trim();
  if(!/^\d{6}$/.test(code)){ $('state').textContent='请输入六位代码。';return; }
  if(withAi && (!current||current.kind!==kind||current.code!==code))return search(false);
  active?.abort();const call=new AbortController();active=call;
  $('state').textContent=withAi?'正在请求 AI 摘要…':'正在加载行情和公开资讯…';
  $('AI').disabled=true;
  if(!withAi)$('report').hidden=true;
  try{
    const r=await fetch('/api/review?'+new URLSearchParams({kind,code}),{signal:call.signal,method:withAi?'POST':'GET'});
    const j=await r.json();if(call!==active)return;
    if(!r.ok)throw Error(j.error||'数据源暂不可用。');
    current={kind,code};show(j);$('state').textContent='';
  }catch(e){if(call===active)$('state').textContent=e.name==='AbortError'?'':e.message||'暂时无法查询。';}
  finally{if(call===active)$('AI').disabled=false;}
}
$('search').addEventListener('submit',e=>{e.preventDefault();search();});
$('AI').addEventListener('click',()=>search(true));
for(const b of document.querySelectorAll('[data-code]'))b.addEventListener('click',()=>{
  $('code').value=b.dataset.code;$('kind').value=b.dataset.kind;search();
});
