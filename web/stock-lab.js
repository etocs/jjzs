(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const html=(tag,text='',cls='')=>{const n=document.createElement(tag);n.textContent=text;if(cls)n.className=cls;return n;};
  const safeLink=(title,url)=>{
    try{const u=new URL(url);if(u.protocol!=='https:')return html('span',title);
      const l=html('a',title);l.href=u.href;l.target='_blank';l.rel='noopener noreferrer';return l;}catch{return html('span',title);}
  };
  const number=(v,places=2)=>Number.isFinite(v)?v.toLocaleString('zh-CN',{maximumFractionDigits:places}):'—';
  const ns='http://www.w3.org/2000/svg';
  const svgEl=(tag,attr,text)=>{const n=document.createElementNS(ns,tag);Object.entries(attr).forEach(([k,v])=>n.setAttribute(k,String(v)));if(text)n.textContent=text;return n;};
  function mkSvg(title){
    const svg=svgEl('svg',{viewBox:'0 0 720 200',role:'img','aria-label':title});
    for(let i=0;i<4;i++)svg.append(svgEl('line',{x1:0,x2:720,y1:12+i*50,y2:12+i*50,stroke:'#294549'}));
    return svg;
  }
  function footer(svg,left,right){
    svg.append(svgEl('text',{x:0,y:194,class:'axis'},left),svgEl('text',{x:720,y:194,class:'axis','text-anchor':'end'},right));
  }
  function intraday(points){
    const rows=points.filter(p=>Number.isFinite(p.price));if(rows.length<2)return null;
    const low=Math.min(...rows.map(x=>Math.min(x.price,Number.isFinite(x.avg)?x.avg:x.price)));
    const high=Math.max(...rows.map(x=>Math.max(x.price,Number.isFinite(x.avg)?x.avg:x.price)));
    const svg=mkSvg('分时价格及可用的均价，最低 '+number(low)+'，最高 '+number(high));
    const span=high-low||1, y=v=>162-(v-low)*150/span;
    const xy=k=>rows.map((r,i)=>Number.isFinite(r[k])?`${i*720/(rows.length-1)},${y(r[k])}`:null).filter(Boolean).join(' ');
    for(const [k,color] of [['price','#b1edcb'],['avg','#efd085']])svg.append(svgEl('polyline',{points:xy(k),stroke:color,'stroke-width':2,fill:'none'}));
    footer(svg,rows[0].time,rows.at(-1).time);
    return svg;
  }
  function candles(points,pivots=[],overlap=null){
    const rows=points.filter(p=>[p.o,p.h,p.l,p.close].every(Number.isFinite)).slice(-50);
    if(rows.length<2)return null;
    const low=Math.min(...rows.map(p=>p.l)),high=Math.max(...rows.map(p=>p.h)),span=high-low||1;
    const svg=mkSvg('前复权日 K 线：最近 '+rows.length+' 期');
    const width=720/rows.length,y=v=>160-(v-low)*147/span;
    rows.forEach((p,i)=>{
      const x=width*(i+.5), ink=p.close>=p.o?'#f6a39b':'#8ce4bd';
      svg.append(svgEl('line',{x1:x,x2:x,y1:y(p.h),y2:y(p.l),stroke:ink}),
        svgEl('rect',{x:x-width*.29,y:Math.min(y(p.close),y(p.o)),width:width*.58,height:Math.max(1,Math.abs(y(p.close)-y(p.o))),fill:ink}));
    });
    if(overlap && [overlap.lower,overlap.upper].every(x=>Number.isFinite(x)&&x>=low&&x<=high)){
      svg.append(svgEl('rect',{x:0,y:y(overlap.upper),width:720,height:y(overlap.lower)-y(overlap.upper),fill:'#efd085','fill-opacity':'.12'}));
    }
    for(const point of pivots.slice(-60)){
      const i=rows.findIndex(p=>p.date===point.date);
      if(i<0||!Number.isFinite(point.price)||point.price<low||point.price>high)continue;
      const cx=width*(i+.5),cy=y(point.price);
      svg.append(svgEl('circle',{cx,cy,r:3.1,fill:point.type==='peak'?'#efd085':'#b1edcb'}));
    }
    footer(svg,rows[0].date,rows.at(-1).date);
    return svg;
  }
  let hash=0,request;
  window.addEventListener('jjzs-report',async event=>{
    const r=event.detail,my=++hash;
    request?.abort();
    const panel=$('stock-lab');
    panel.hidden=r.kind!=='stock';
    if(panel.hidden)return;
    const t=r.technical;
    $('stock-candles').replaceChildren(candles(r.market.points,t?.pivots,t?.metrics?.overlap)??html('p','未取得完整 OHLC，暂不绘制日 K。','small'));
    $('stock-indicators').replaceChildren(...(t?.entries??[]).map(e=>{
      const x=html('div','','level');x.append(html('b',e.title+' · '+(e.value??'暂无')),html('p',e.detail??'','small'));return x;
    }),...(t?.warnings??[]).map(w=>html('p',w,'small')));
    $('stock-minute').replaceChildren(html('p','正在查询对应交易日的分时与指数…','small'));
    $('stock-benchmark').replaceChildren();
    request=new AbortController();
    try{
      const res=await fetch('/api/stock-extras?code='+encodeURIComponent(r.code),{signal:request.signal});
      if(!res.ok)throw Error();const j=await res.json();if(my!==hash)return;
      const m=j.minute;
      if(m?.status==='ok'&&Array.isArray(m.points)){
        $('stock-minute').replaceChildren(html('p',[m.asOf,m.source,m.note].filter(Boolean).join(' · '),'small'),intraday(m.points)??html('p','分时样本不足。','small'));
        if(j.via==='snapshot')$('stock-minute').prepend(html('p','备用分时快照，不是实时行情。','small'));
      }else $('stock-minute').replaceChildren(html('p','暂无可核对的分时数据。','small'));
      const b=j.benchmark;
      if(b?.status==='ok'){
        const p=html('p','市场背景：'+b.name+' '+number(b.last)+' · '+number(b.changePct)+'% · '+b.asOf+' · ','small');
        p.append(safeLink(b.source,b.sourceUrl));$('stock-benchmark').append(p);
      }
      if(j.earnings?.status==='ok'){
        const f=j.earnings,p=html('p',`单季每股收益 ${number(f.eps)}（同期 ${number(f.previousEps)}，同比 ${number(f.epsYoYPct)}%） · ${f.period} · `,'small');
        p.append(safeLink(f.source,f.sourceUrl));$('stock-benchmark').append(p,html('p',f.note,'small'));
      }else $('stock-benchmark').append(html('p','暂无可核对的单季每股收益。','small'));
      $('stock-benchmark').append(...(j.warnings??[]).map(x=>html('p',x,'small')));
    }catch{if(my===hash)$('stock-minute').replaceChildren(html('p','分时源暂不可用。','small'));}
  });
  const batch=$('stock-batch-results');
  let batchId=0;
  $('stock-batch').addEventListener('submit',async e=>{
    e.preventDefault();
    const ids=[...new Set($('stock-batch-codes').value.trim().split(/[，,\s]+/))];
    if(!ids.length||ids.length>8||!ids.every(x=>/^\d{6}$/.test(x))){
      batch.textContent='请输入 1–8 只六位代码，用逗号或空格分隔。';return;
    }
    const run=++batchId;batch.textContent='逐只核对，缺数据单独提示…';
    const results=[];
    for(const code of ids){
      try{
        const f=await fetch('/api/review?kind=stock&code='+encodeURIComponent(code));
        if(!f.ok)throw Error();
        const j=await f.json(); if(run!==batchId)return;
        results.push(html('span',[j.market.name,code,j.analysis.trend,j.analysis.asOf,j.market.via==='snapshot'?'备用':''].filter(Boolean).join(' · '),'level'));
      }catch{if(run===batchId)results.push(html('span',code+' · 暂无可核对行情','level'));}
      if(run!==batchId)return;
      batch.replaceChildren(...results);
    }
  });
  const results=$('stock-lookup-results');
  $('stock-lookup').addEventListener('submit',async e=>{
    e.preventDefault();
    const term=$('stock-keyword').value.trim();
    if(term.length<2){results.textContent='输入至少两个字或数字。';return;}
    results.textContent='正在查询…';
    try{
      const res=await fetch('/api/search-stock?q='+encodeURIComponent(term));
      if(!res.ok)throw Error();const j=await res.json();
      results.replaceChildren(...(j.items??[]).slice(0,8).map(i=>{
        if(!/^\d{6}$/.test(i.code))return html('span','');
        const b=html('button',i.name+' · '+i.code,'secondary');b.type='button';
        b.addEventListener('click',()=>{
          $('kind').value='stock';$('code').value=i.code;$('search').requestSubmit();
        });
        return b;
      }));
      if(!results.childElementCount)results.textContent='没有可信结果，可用六位代码直接查看。';
    }catch{results.textContent='搜索暂不可用，可用六位代码直接查看。';}
  });
})();
