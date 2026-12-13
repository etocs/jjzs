import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {gzipSync,gunzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
import {CATALOG_SOURCE,publicName,dateOk,shardFor} from '../worker/nav-catalog.mjs';
const DAY=86400000, SIZE=15000, MAX_ROWS=30000, MAX_BODY=4*1024*1024;
const output=new URL('../data/nav-catalog/',import.meta.url);
const positive=s=>typeof s==='string'&&/^\d{1,8}\.\d{1,8}$|^\d{1,8}$/.test(s)&&Number(s)>0&&Number(s)<1e8;

export function parseNavPage(text){
  const m=/^\s*var\s+db\s*=\s*\{chars:\[[^\]]*\],datas:(\[[\s\S]*\]),count:\[[^\]]*\],record:"(\d{1,5})",pages:"([12])",curpage:"([12])",indexsy:\[[^\]]*\],showday:(\["20\d\d-\d\d-\d\d","20\d\d-\d\d-\d\d"\])\}\s*;?\s*$/.exec(text);
  if(!m)throw Error('Unexpected public NAV table format');
  const rows=JSON.parse(m[1]),days=JSON.parse(m[5]),count=Number(m[2]),pages=Number(m[3]),page=Number(m[4]);
  if(!days.every(dateOk)||days[0]<=days[1]||count<1||count>MAX_ROWS||Math.ceil(count/SIZE)!==pages||
    page>pages||rows.length!==Math.min(SIZE,count-(page-1)*SIZE))throw Error('Incomplete NAV table');
  return {rows,count,pages,page,days};
}

export function packPages(pages,now=Date.now()){
  const first=pages[0];
  if(!first||first.page!==1||pages.length!==first.pages||pages.some((p,i)=>p.page!==i+1||p.count!==first.count||
    p.days.join()!==first.days.join()))throw Error('Inconsistent NAV pages');
  const days=first.days; const local=new Date(now+28800000).toISOString().slice(0,10);
  if(days[0]>local||Date.parse(local)-Date.parse(days[0])>10*DAY)throw Error('NAV table is stale or future-dated');
  const shards=Array.from({length:10},()=>({version:1,days,rows:{}}));
  const seen=new Set(), conflicts=new Set();
  for(const p of pages)for(const r of p.rows){
    if(!Array.isArray(r)||r.length<9||!/^\d{6}$/.test(r[0])||!publicName(r[1]))continue;
    const pos=positive(r[3])?0:positive(r[5])?1:-1;
    if(pos<0)continue;
    const code=r[0], name=r[1].trim(), price=Number(r[pos===0?3:5]);
    const row=[name,price,pos,pos===0&&typeof r[8]==='string'&&/^[+-]?\d{1,6}(?:\.\d{1,8})?$/.test(r[8])?Number(r[8]):null];
    const group=shards[Number(shardFor(code))].rows;
    if(seen.has(code)&&JSON.stringify(group[code])!==JSON.stringify(row))conflicts.add(code);
    seen.add(code); group[code]=row;
  }
  for(const code of conflicts) delete shards[Number(shardFor(code))].rows[code];
  for(const shard of shards)shard.rows=Object.fromEntries(Object.entries(shard.rows).sort(([a],[b])=>a.localeCompare(b)));
  return shards;
}

async function getPage(n){
  const url=new URL('https://fund.eastmoney.com/Data/Fund_JJJZ_Data.aspx');
  for(const [k,v] of Object.entries({t:'1',lx:'1',letter:'',gsid:'',text:'',sort:'zdf,desc',page:n+','+SIZE}))url.searchParams.set(k,v);
  const response=await fetch(url,{signal:AbortSignal.timeout(25000),redirect:'error',credentials:'omit',headers:{Referer:CATALOG_SOURCE}});
  if(!response.ok||!response.body||Number(response.headers.get('content-length'))>MAX_BODY)throw Error('Public NAV source unavailable');
  const d=new TextDecoder('utf-8',{fatal:true});
  let length=0,body='';
  for await(const part of response.body){
    if((length+=part.byteLength)>MAX_BODY)throw Error('NAV response exceeded limit');
    body+=d.decode(part,{stream:true});
  }
  return parseNavPage(body+d.decode());
}

async function main(){
  const [path1,path2]=process.argv.slice(2);
  const first=path1?parseNavPage(await readFile(path1,'utf8')):await getPage(1);
  const pages=first.pages===2?[first,path2?parseNavPage(await readFile(path2,'utf8')):await getPage(2)]:[first];
  const shards=packPages(pages), count=shards.reduce((n,s)=>n+Object.keys(s.rows).length,0);
  if(count<5000)throw Error('Refusing to replace a broad catalogue with a partial response');
  const old=await readFile(new URL('0.txt',output),'utf8').then(t=>JSON.parse(gunzipSync(Buffer.from(t,'base64')))).catch(()=>null);
  if(old&&old.days[0]>first.days[0])throw Error('Refusing to replace a newer snapshot');
  // Validate every output before replacing existing assets.
  const files=shards.map(s=>{
    const raw=JSON.stringify(s);
    const file=gzipSync(raw,{level:9}).toString('base64')+'\n';
    if(Buffer.byteLength(raw)>512*1024||file.length>128*1024)throw Error('Packed NAV shard exceeded limit');
    return file;
  });
  await mkdir(output,{recursive:true});
  for(const [i,file] of files.entries())await writeFile(new URL(i+'.txt',output),file);
  console.log('Verified disclosed NAV table',first.days.join('/'),count,'public fund codes');
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url) await main();
