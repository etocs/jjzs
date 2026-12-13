import {readFile,writeFile} from 'node:fs/promises';
import {loadMarket,loadEvidence} from '../worker/market.mjs';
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
    if(old?.market?.asOf===market.asOf&&JSON.stringify(old.market)===JSON.stringify(market)
       &&JSON.stringify(old.evidence)===JSON.stringify(evidence))continue;
    existing[key]={collectedAt:now.toISOString(),market,evidence};
    updated++;
    console.log(key,market.asOf,market.points.length,evidence.items.length);
  }catch(e){console.warn(key,'fetch failed; keeping last verified snapshot',e.message);}
}
if(updated)await writeFile(path,JSON.stringify(existing,null,2)+'\n');
if(!Object.keys(existing).length)process.exitCode=1;
