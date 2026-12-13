// Reference NAV only, from the provider's dated public open-end fund table.
// Do not use cumulative NAV, indicative prices or money-market yield fields.
export const CATALOG_SOURCE='https://fund.eastmoney.com/fund.html';
export const publicName=s=>typeof s==='string'&&s.trim()&&s.length<=96&&
  !/[<>\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufffd]|货币|万份收益|七日年化/.test(s);
export const dateOk=d=>typeof d==='string'&&/^20\d\d-\d\d-\d\d$/.test(d)&&
  Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
export const shardFor=code=>code.at(-1);
const dayLocal=ms=>Date.parse(new Date(ms+28800000).toISOString().slice(0,10));
const DAY=86400000;
const MAX_COMPRESSED=128*1024;
const MAX_DECODED=512*1024;

async function readBytes(response,limit){
  if(!response.ok||!response.body||Number(response.headers.get('content-length'))>limit)throw Error();
  const reader=response.body.getReader(), chunks=[];
  let size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if((size+=value.byteLength)>limit)throw Error();
      chunks.push(value);
    }
  }finally{await reader.cancel().catch(()=>{});}
  const bytes=new Uint8Array(size); let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  return bytes;
}

export async function catalogQuote(code,assets,now=Date.now()){
  if(!/^\d{6}$/.test(code)||!assets)return null;
  try{
    const response=await assets.fetch(new Request('https://fund.2020109.xyz/_nav/'+shardFor(code)+'.txt'));
    const encoded=new TextDecoder('utf-8',{fatal:true}).decode(await readBytes(response,MAX_COMPRESSED));
    const bytes=Uint8Array.from(atob(encoded),x=>x.charCodeAt(0));
    const stream=new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'));
    const shard=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readBytes(new Response(stream),MAX_DECODED)));
    if(shard.version!==1||!shard.rows||!Object.hasOwn(shard.rows,code))return null;
    const row=shard.rows[code]; if(!Array.isArray(row)||row.length!==4)return null;
    const [name,price,dayIndex,changePct]=row;
    const observedAt=Array.isArray(shard.days)&&(dayIndex===0||dayIndex===1)&&shard.days[dayIndex];
    const delta=dayLocal(now)-Date.parse(observedAt);
    if(!dateOk(observedAt)||delta<0||delta>14*DAY||!publicName(name)||
      !Number.isFinite(price)||price<=0||price>=1e8||
      (changePct!==null&&!Number.isFinite(changePct)))return null;
    return {kind:'fund',code,name,price,observedAt,changePct,priceKind:'已披露单位净值',
      status:'available',fresh:false,source:'天天基金 · 净值表备用',sourceUrl:'https://fund.eastmoney.com/'+code+'.html',
      note:'按标注净值日显示已披露单位净值，非盘中估算。'};
  }catch{return null;}
}
