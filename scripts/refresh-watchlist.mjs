import {readFile,writeFile} from 'node:fs/promises';
import {loadMarket,loadEvidence} from '../worker/market.mjs';
import {loadStockExtras,loadStockEarnings} from '../worker/stock-extras.mjs';
const path=new URL('../data/watchlist.json',import.meta.url);
const existing=JSON.parse(await readFile(path,'utf8'));
const keys=['fund:110022','fund:000001','stock:600519','stock:000001'];
const now=new Date();
let updated=0;
for(const key of keys){
  const [kind,code]=key.split(':');
  try{
    const market=await loadMarket(kind,code,{timeoutMs:9000});
    const old=existing[key];
    if(old?.market?.asOf&&market.asOf<old.market.asOf){console.warn(key,'older result discarded');continue;}
    const e=await loadEvidence(market.name,code,{kind,timeoutMs:6000});
    const evidence={items:(e.items??[]).slice(0,10),links:e.links??[],warnings:e.warnings??[]};
    let extras=old?.extras;
    if(kind==='stock'){
      try {
        const [latest,earnings]=await Promise.all([loadStockExtras(code,{timeoutMs:7000}),loadStockEarnings(code,{timeoutMs:7000})]);
        if(latest.minute?.status==='ok'&&(!extras?.minute?.date||latest.minute.date>=extras.minute.date))extras={...extras,...latest};
        if(earnings?.status==='ok'&&(!extras?.earnings?.asOf||earnings.asOf>=extras.earnings.asOf))extras={...extras,earnings};
      }catch{}
    }
    if(old?.market?.asOf===market.asOf&&JSON.stringify(old.market)===JSON.stringify(market)
       &&JSON.stringify(old.evidence)===JSON.stringify(evidence)&&JSON.stringify(old.extras)===JSON.stringify(extras))continue;
    existing[key]={collectedAt:now.toISOString(),market,evidence,...(extras?{extras}:{})};
    updated++;
    console.log(key,market.asOf,market.points.length,evidence.items.length);
  }catch(e){console.warn(key,'fetch failed; keeping last verified snapshot',e.message);}
}
if(updated)await writeFile(path,JSON.stringify(existing,null,2)+'\n');
if(!Object.keys(existing).length)process.exitCode=1;
