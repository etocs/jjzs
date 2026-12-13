const currencies={CNY:'人民币',USD:'美元',OTHER:'原币'};
const KEY='jjzs.holdings.v1';
const LIMIT=20;
const num=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:4});
const money=new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const stamp=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)?v:
  (Number.isFinite(Date.parse(v))?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(v)):'—');
const fmt=n=>Number.isFinite(n)?money.format(n):'—';
const nav=n=>Number.isFinite(n)?num.format(n):'—';

export function normalizePosition(x){
  if(!x||typeof x.code!=='string'||!/^\d{6}$/.test(x.code))return null;
  if([x.cost,x.shares].some(n=>!['number','string'].includes(typeof n)||String(n).trim()===''))return null;
  const shares=Number(x.shares),cost=Number(x.cost)/(x.costMode==='total'?shares:1);
  if(!Number.isFinite(shares)||shares<=0||shares>1e9||!Number.isFinite(cost)||cost<0||cost>1e6)return null;
  if(!Object.hasOwn(currencies,x.currency))return null;
  return {code:x.code,shares,cost,currency:x.currency};
}

export function valuation(p,q,now=Date.now()){
  const pos=normalizePosition(p);if(!pos||q?.status!=='available'||q.kind!=='fund'||q.code!==pos.code)return null;
  const valueOk=(x,d)=>Number.isFinite(x)&&x>0&&Number.isFinite(Date.parse(d));
  const published=q.priceKind==='已披露单位净值'&&valueOk(q.price,q.observedAt)?{value:q.price,at:q.observedAt}:
    valueOk(q.previousNav,q.previousNavDate)?{value:q.previousNav,at:q.previousNavDate}:null;
  const age=Number(now)-Date.parse(q.observedAt);
  const estimate=['盘中估值','盘中估算'].includes(q.priceKind)&&q.fresh===true&&valueOk(q.price,q.observedAt)
    &&q.observedAt.includes('T')&&age>=-30000&&age<360000?{value:q.price,at:q.observedAt}:null;
  const reference=estimate||published;
  return {estimate,published,value:reference?reference.value*pos.shares:null,
    pnl:reference?(reference.value-pos.cost)*pos.shares:null,
    dayPnl:estimate&&published?(estimate.value-published.value)*pos.shares:null};
}

export function totalsByCurrency(items){
  const result={};let missing=0;
  for(const {position,val} of items){
    if(!val||!Number.isFinite(val.value)){missing++;continue;}
    if(position.currency==='OTHER')continue;
    const total=result[position.currency]??={value:0,pnl:0,count:0,estimated:0};
    total.value+=val.value;total.pnl+=val.pnl;total.count++;
    if(val.estimate)total.estimated++;
  }
  return {groups:result,missing};
}
const start=()=>{
  const $=id=>document.getElementById(id);
  if(!$('holding-form')) return;
  const message=$('holding-summary');
  const el=(tag,text='',cls='')=>{const n=document.createElement(tag);n.textContent=text;if(cls)n.className=cls;return n;};
  const button=(label,fn)=>{const b=el('button',label,'secondary');b.type='button';b.addEventListener('click',fn);return b;};
  const state=new Map(),quotes=new Map(),previous=new Map();
  let busy=false,cycle,cursor=0;
  function read(k){try{return JSON.parse(localStorage.getItem(k)||'[]');}catch{return [];}}
  function save(){try{localStorage.setItem(KEY,JSON.stringify([...state.values()]));return true;}catch{return false;}}
  function legacy(){const rows=read('myFunds_v5');return Array.isArray(rows)?rows.map(x=>normalizePosition({code:x?.code,shares:x?.share,cost:x?.cost??0,currency:'OTHER'})).filter(Boolean):[];}
  const saved=read(KEY);
  if(Array.isArray(saved))for(const x of saved.slice(0,LIMIT)){const pos=normalizePosition(x);if(pos)state.set(pos.code,pos);}
  $('holding-import').hidden=!legacy().some(p=>!state.has(p.code));
  $('holding-import').addEventListener('click',()=>{
    for(const p of legacy())if(!state.has(p.code)&&state.size<LIMIT)state.set(p.code,p);
    message.textContent=save()?'旧持仓已复制；请核对币种。':'复制成功，但浏览器未能保存。';
    $('holding-import').hidden=true;render();refresh();
  });
  $('holding-form').addEventListener('submit',e=>{
    e.preventDefault();
    const x=normalizePosition({code:$('holding-code').value.trim(),cost:$('holding-cost').value,
      shares:$('holding-shares').value,currency:$('holding-currency').value,costMode:$('holding-cost-mode').value});
    if(!x){message.textContent='请检查代码、每份成本、持有份额和币种。';return;}
    if(!state.has(x.code)&&state.size>=LIMIT){message.textContent='最多 20 项持仓。';return;}
    state.set(x.code,x);
    message.textContent=save()?'已保存 '+x.code+'。行情加载中。':'浏览器未能保存；本页内仍可估算。';
    render();refresh();
  });
  function cell(label,value){
    const s=el('span',label,'small');s.append(el('strong',value,'holding-local'));return s;
  }
  function render(){
    const cells=[],computed=[];
    for(const pos of state.values()){
      const q=quotes.get(pos.code),prior=previous.get(pos.code);
      const val=valuation(pos,q);computed.push({position:pos,val});
      const card=el('article','','holding-item'), controls=el('div','','holding-actions'),title=el('div','','split');
      controls.append(button('编辑',()=>{
        $('holding-code').value=pos.code;$('holding-shares').value=pos.shares;
        $('holding-cost-mode').value='unit';$('holding-cost').value=pos.cost;$('holding-currency').value=pos.currency;$('holding-shares').focus();
      }),button('移除',()=>{
        state.delete(pos.code);quotes.delete(pos.code);previous.delete(pos.code);
        message.textContent=save()?'已移除 '+pos.code+'。':'浏览器未能保存移除结果。';render();
      }));
      title.append(el('strong',(q?.name||'基金')+' · '+pos.code),controls);
      const k=el('div','','holding-kpis');
      k.append(cell('盘中估值',val?.estimate?nav(val.estimate.value):'暂无'),
        cell('已披露单位净值',nav(val?.published?.value)),
        cell(val?.estimate?'估算持仓金额':'按披露净值计持仓金额',fmt(val?.value)),
        cell(val?.estimate?'估算持仓盈亏':'按披露净值计盈亏',fmt(val?.pnl)));
      if(val?.dayPnl!=null)k.append(cell('盘中估算日盈亏',fmt(val.dayPnl)));
      const meta=[`每份成本 ${nav(pos.cost)} · ${nav(pos.shares)} 份 · ${currencies[pos.currency]}`];
      if(val?.estimate)meta.push('盘中估值 '+stamp(val.estimate.at));
      if(val?.published)meta.push('披露 '+stamp(val.published.at));
      if(q?.source)meta.push(q.source);
      if(q?.note)meta.push(q.note);
      if(!q&&prior)meta.push('本次无可用行情，暂不计入；上一轮披露 '+stamp(prior.observedAt));
      if(!q&&!prior)meta.push(busy?'正在查询…':'暂无可核实行情，不计入汇总。');
      card.append(title,k,el('p',meta.join(' · '),'small'));cells.push(card);
    }
    $('holding-rows').replaceChildren(...cells);
    const totals=totalsByCurrency(computed);
    $('holding-totals').replaceChildren(...Object.entries(totals.groups).map(([c,v])=>
      el('p',`${currencies[c]}参考市值 ${fmt(v.value)} · 参考盈亏 ${fmt(v.pnl)} · ${v.estimated}/${v.count} 项用盘中估值`,'holding-total')),
      ...(totals.missing?[el('p',`${totals.missing} 项无可核实净值，未计入合计。`,'small')]:[]));
    $('holding-refresh').disabled=!state.size||busy||document.hidden;
  }
  async function refresh(){
    if(busy||document.hidden||!state.size)return;
    busy=true;cursor=0;const current=[...state.keys()];cycle=new AbortController();
    const abort=cycle;message.textContent='正在查询基金估值与披露净值…';render();
    async function next(){
      while(cursor<current.length&&!abort.signal.aborted){
        const code=current[cursor++];
        try{
          const signal=typeof AbortSignal.any==='function'?AbortSignal.any([abort.signal,AbortSignal.timeout(21_000)]):abort.signal;
          const r=await fetch('/api/quote?kind=fund&code='+encodeURIComponent(code),{signal});
          if(!r.ok)throw Error('unavailable');
          const q=(await r.json()).quote;
          if(abort.signal.aborted||!state.has(code))continue;
          if(!valuation(state.get(code),q)?.value)throw Error('no valid price');
          quotes.set(code,q);
        }catch{if(!abort.signal.aborted&&state.has(code)){
          if(quotes.has(code))previous.set(code,quotes.get(code));
          quotes.delete(code);
        }}
        render();
      }
    }
    await Promise.all(Array.from({length:Math.min(4,current.length)},next));
    busy=false;
    if(!abort.signal.aborted)message.textContent='已查询 '+current.length+' 项 · 不同基金估值时间可能不同。';
    render();
    if(!document.hidden&&[...state.keys()].some(k=>!current.includes(k)))refresh();
  }
  $('holding-refresh').addEventListener('click',refresh);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){cycle?.abort();message.textContent='页面隐藏，已暂停自动查询。';}
    else{render();refresh();}
  });
  render();refresh();setInterval(()=>{if(!document.hidden)refresh();},60000);
};
if(typeof document!=='undefined')start();
