import {catalogQuote} from './nav-catalog.mjs';
import {filterFundEvidence} from './evidence-identity.mjs';
import {loadMarket,loadEvidence} from './market.mjs';
import {analyzeSeries} from './analysis.mjs';
import {getAi} from './ai.mjs';
import {getSnapshot} from './snapshot.mjs';
import {evaluateConditions} from './decisions.mjs';
import {analyzeTechnical} from './technical.mjs';
import {loadStockExtras,loadStockEarnings,searchStocks} from './stock-extras.mjs';
import {loadQuote} from './quotes.mjs';
import {loadPublishedNav,loadGuguQuote} from './nav-sources.mjs';

const states={'fund':'基金','stock':'A股'};
const HEADERS={'x-content-type-options':'nosniff','referrer-policy':'strict-origin-when-cross-origin','permissions-policy':'camera=(), microphone=(), geolocation=()','x-frame-options':'DENY'};
function json(value,status=200){
  return new Response(JSON.stringify(value),{status,headers:{...HEADERS,'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
}
export function validCode(kind,code){
  return Object.hasOwn(states,kind)&&typeof code==='string'&&/^\d{6}$/.test(code);
}
export function createWorker(marketLoader=loadMarket,evidenceLoader=loadEvidence,analyzer=analyzeSeries,snapshotLoader=getSnapshot,quoteLoader=loadQuote,publishedLoader=loadPublishedNav,guguLoader=loadGuguQuote,catalogLoader=catalogQuote){
  async function review(kind,code,env,withAi){
    let market=null;
    try{market=await marketLoader(kind,code);}catch{}
    let evidence;
    if(!market||!Array.isArray(market.points)||!market.points.length){
      const snap=await snapshotLoader(kind+':'+code);
      if(!snap)return json({error:'此标的行情源暂不可用，且没有备用快照。可稍后再试或查看首页示例。'},503);
      market={...snap.market,via:'snapshot',collectedAt:snap.collectedAt};
      evidence={...snap.evidence,warnings:['以下资讯为备用快照，不是当前实时检索。',...(snap.evidence?.warnings??[])]};
    }else{
      try{evidence=await evidenceLoader(market.name,code,{kind});}
      catch{evidence={items:[],links:[],warnings:['新闻源暂不可用。']};}
    }
    if(kind==='fund') evidence=filterFundEvidence(evidence,market.name,code);
    const analysis=analyzer(market.points,{kind,priceKind:market.priceKind,source:market.source});
    const decisions=evaluateConditions(market,analysis);
    const ai=await getAi(env,kind+':'+code,{...market,asOf:analysis.asOf??market.asOf},{...analysis,decisions},evidence,{generate:withAi});
    return json({kind,code,market,analysis,evidence,ai,decisions,technical:kind==='stock'?analyzeTechnical(market.points,{kind}):null});
  }
  return {
    async fetch(req,env){
      let url=new URL(req.url);
      if(url.pathname==='/api/health')return json({status:'ok',app:'jjzs',version:'1.4.4',aiConfigured:Boolean(env.AI&&env.REVIEW_DB)});
      if(url.pathname==='/api/search-stock'){
        if(req.method!=='GET')return json({error:'方法不支持。'},405);
        const term=(url.searchParams.get('q')??'').trim();
        if(!/^[\p{Script=Han}A-Za-z0-9 ]{2,24}$/u.test(term))return json({error:'请输入股票名称或代码。'},400);
        let result;
        try{result=await searchStocks(term,{timeoutMs:4500});}catch{}
        if(result?.items?.length)return json(result);
        // A transparent bounded catalog fallback, not a full market search.
        const fallback=[{kind:'stock',code:'600519',name:'贵州茅台',exchange:'sh'},{kind:'stock',code:'000001',name:'平安银行',exchange:'sz'}]
          .filter(x=>x.name.includes(term)||x.code.includes(term));
        return json({items:fallback,warnings:['搜索源暂无可核对结果；这里只补充站内示例。']});
      }
      if(url.pathname==='/api/stock-extras'){
        if(req.method!=='GET')return json({error:'方法不支持。'},405);
        const code=url.searchParams.get('code');
        if(!validCode('stock',code))return json({error:'请输入六位股票代码。'},400);
        let result,earnings;
        const loaded=await Promise.allSettled([loadStockExtras(code,{timeoutMs:4800}),loadStockEarnings(code,{timeoutMs:4800})]);
        if(loaded[0].status==='fulfilled')result=loaded[0].value;
        if(loaded[1].status==='fulfilled')earnings=loaded[1].value;
        if(result?.minute?.status==='ok'&&result?.benchmark?.status==='ok'&&earnings?.status==='ok')return json({...result,earnings});
        let snap;
        try{snap=(await snapshotLoader('stock:'+code))?.extras;}catch{}
        const useMinute=result?.minute?.status!=='ok'&&snap?.minute?.status==='ok';
        const useBench=result?.benchmark?.status!=='ok'&&snap?.benchmark?.status==='ok';
        return json({code,minute:useMinute?snap.minute:(result?.minute??{status:'unavailable'}),
          benchmark:useBench?snap.benchmark:(result?.benchmark??{status:'unavailable'}),
          earnings:earnings?.status==='ok'?earnings:(snap?.earnings??{status:'unavailable'}),
          via:useMinute?'snapshot':'source',warnings:[...(result?.warnings??[]),
            ...(useBench?['指数为最近已验证的备用收盘；不是实时市场宽度。']:[])]});
      }
      if(url.pathname==='/api/quote'){
        if(req.method!=='GET') return json({error:'方法不支持。'},405);
        const kind=url.searchParams.get('kind'),code=url.searchParams.get('code');
        if(!validCode(kind,code))return json({error:'请选择基金或 A 股，输入六位代码。'},400);
        // Public, location-independent quotes. Cache is optional, and URL supplied
        // by the client is never forwarded to an upstream data provider.
        const cache=globalThis.caches?.default;
        const cacheKey=new Request(url.origin+'/api/quote?'+new URLSearchParams({kind,code,...(kind==='stock'?{v:'2'}:{})}));
        if(cache){
          try{
            const hit=await cache.match(cacheKey);
            if(hit){
              if(kind!=='stock')return hit;
              const saved=(await hit.clone().json()).quote;
              if(!saved?.fresh||Date.now()-Date.parse(saved.observedAt)<=300000)return hit;
            }
          }catch{}
        }
        let quote;
        if(kind==='fund'){
          const providers=[quoteLoader(kind,code,{timeoutMs:4000}),publishedLoader(code,{timeoutMs:6000}),catalogLoader(code,env.ASSETS)];
          if(env.GUGU_APP_KEY)providers.push(guguLoader(code,{appKey:env.GUGU_APP_KEY,timeoutMs:3500}));
          const settled=await Promise.allSettled(providers);
          const valid=settled.flatMap(x=>x.status==='fulfilled'&&x.value?.status==='available'?[x.value]:[]);
          const estimate=valid.filter(x=>x.fresh===true&&['盘中估值','盘中估算'].includes(x.priceKind))
            .sort((a,b)=>Date.parse(b.observedAt)-Date.parse(a.observedAt))[0];
          const published=valid.filter(x=>x.priceKind==='已披露单位净值')
            .sort((a,b)=>Date.parse(b.observedAt)-Date.parse(a.observedAt))[0];
          quote=estimate??published;
          if(estimate&&published&&Date.parse(published.observedAt)>Date.parse(estimate.previousNavDate??'1900-01-01')){
            quote={...estimate,previousNav:published.price,previousNavDate:published.observedAt};
          }
        }else{
          try{quote=await quoteLoader(kind,code,{timeoutMs:6800});}catch{}
        }
        if(!quote||quote.status!=='available'){
          let m, via='day';
          try{m=await marketLoader(kind,code,{timeoutMs:2200});}catch{}
          if(!m?.points?.length){
            try{m=(await snapshotLoader(kind+':'+code))?.market;via='snapshot';}catch{}
          }
          const last=m?.points?.at(-1), prev=m?.points?.at(-2);
          if(!last)return json({error:'暂无可核实报价。请确认代码或稍后再试。'},503);
          quote={kind,code,name:m.name,price:last.close,observedAt:m.asOf,
            priceKind:kind==='fund'?'已披露单位净值':'前复权收盘价',source:m.source,sourceUrl:m.sourceUrl,
            changePct:prev?.close>0?(last.close/prev.close-1)*100:null,fresh:false,status:'available',
            note:(kind==='fund'?'盘中估算暂不可用。':'快照不是盘中报价。')+(via==='snapshot'?' 显示备用日线快照。':' 显示已结束观测日。')};
        }
        const reply=json({quote});
        if(cache){
          const saved=new Response(reply.clone().body,{headers:{...Object.fromEntries(reply.headers),'cache-control':'public, max-age='+(kind==='stock'&&!quote.fresh?8:35)}});
          try{await cache.put(cacheKey,saved);}catch{}
        }
        return reply;
      }
      if(url.pathname==='/api/review'){
        if(!['GET','POST'].includes(req.method)) return json({error:'方法不支持。'},405);
        if(req.method==='POST'&&(req.headers.get('origin')!==url.origin||req.headers.get('sec-fetch-site')==='cross-site')){
          return json({error:'请在本站发出请求。'},403);
        }
        const kind=url.searchParams.get('kind'),code=url.searchParams.get('code');
        if(!validCode(kind,code))return json({error:'请选择基金或 A 股，输入六位代码。'},400);
        try {return await review(kind,code,env,req.method==='POST');}
        catch {return json({error:'行情源暂不可用。回顾报告不使用示例数据替代。'},503);}
      }
      if(url.pathname.startsWith('/_nav/'))return json({error:'页面不存在。'},404);
      if(url.pathname.startsWith('/api/'))return json({error:'页面不存在。'},404);
      if(req.method!=='GET'&&req.method!=='HEAD')return json({error:'方法不支持。'},405);
      const served=await env.ASSETS.fetch(req);
      const hdr=new Headers(served.headers);
      for(const [k,v] of Object.entries(HEADERS))hdr.set(k,v);
      if(url.pathname!=='/portfolio'&&url.pathname!=='/portfolio.html')hdr.set('content-security-policy',
        "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' https://qt.gtimg.cn; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
      return new Response(served.body,{status:served.status,headers:hdr});
    },
    async scheduled(event,env,ctx){
      if(!env.AI||!env.REVIEW_DB) return;
      const watch=String(env.WATCHLIST??'').split(',').slice(0,4);
      ctx.waitUntil(Promise.allSettled(watch.map(s=>s.split(':')).filter(([k,c])=>validCode(k,c)).map(([k,c])=>review(k,c,env,true))));
    }
  };
}
export default createWorker(undefined,undefined,undefined,undefined,undefined,undefined,undefined,
  (code,assets)=>catalogQuote(code,assets,Date.now(),{fetcher:fetch}));
