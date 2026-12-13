import bundled from '../data/watchlist.json' with {type:'json'};

export const WATCHLIST=['fund:110022','fund:000001','stock:600519','stock:000001'];
const RAW='https://raw.githubusercontent.com/etocs/jjzs/main/data/watchlist.json';
const LIMIT=256*1024;
export function validateSnapshot(doc,key,now=Date.now()){
  if(!WATCHLIST.includes(key)||!doc||typeof doc!=='object'||!Object.hasOwn(doc,key))return null;
  const s=doc[key]; if(!s||typeof s!=='object'||!Number.isFinite(Date.parse(s.collectedAt))||Date.parse(s.collectedAt)>now+300000)return null;
  const m=s.market;
  if(!m||!Array.isArray(m.points)||!m.points.length||m.points.length>160||typeof m.name!=='string'
      || typeof m.source!=='string'||!/^https:\/\/(fund\.eastmoney\.com|gu\.qq\.com|quote\.eastmoney\.com)\//.test(m.sourceUrl)
      || !m.points.every((x,i)=>/^\d{4}-\d{2}-\d{2}$/.test(x.date)&&Number.isFinite(x.close)&&x.close>0
         &&(!i||x.date>m.points[i-1].date))
      ||m.asOf!==m.points.at(-1).date)return null;
  return s;
}
export async function getSnapshot(key,{fetcher=fetch,now=Date.now()}={}){
  if(!WATCHLIST.includes(key))return null;
  const fallback=validateSnapshot(bundled,key,now);
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),3500);
  try{
    const res=await fetcher(RAW,{signal:controller.signal,redirect:'error',cf:{cacheTtl:180}});
    if(!res.ok||Number(res.headers.get('content-length'))>LIMIT||!res.body)return fallback;
    const reader=res.body.getReader(),decoder=new TextDecoder();
    let count=0,output='';
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      if((count+=value.byteLength)>LIMIT){controller.abort();return fallback;}
      output+=decoder.decode(value,{stream:true});
    }
    const found=validateSnapshot(JSON.parse(output+decoder.decode()),key,now);
    if(!found||fallback&&(found.market.asOf<fallback.market.asOf||Date.parse(found.collectedAt)<Date.parse(fallback.collectedAt)))return fallback;
    return found;
  }catch{return fallback;}
  finally{clearTimeout(timer);}
}
