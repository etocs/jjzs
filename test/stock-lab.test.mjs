import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {analyzeTechnical} from '../worker/technical.mjs';
import {validateSnapshot} from '../worker/snapshot.mjs';

test('production fallback contains complete dated technical and market reports',async()=>{
  const data=JSON.parse(await fs.readFile(new URL('../data/watchlist.json',import.meta.url),'utf8'));
  for(const code of ['600519','000001']){
    const s=data['stock:'+code],now=Date.parse(s.collectedAt)+1;
    assert.ok(validateSnapshot(data,'stock:'+code,now));
    assert.ok(s.market.points.every(x=>[x.o,x.h,x.l,x.close,x.volume].every(Number.isFinite)));
    const result=analyzeTechnical(s.market.points,{kind:'stock',now});
    assert.equal(result.status,'ok');
    assert.ok(result.entries.length>=7);
    assert.equal(s.extras.minute.status,'ok');assert.ok(s.extras.minute.points.length>=200);
    assert.equal(s.extras.earnings.status,'ok');assert.ok(Number.isFinite(s.extras.earnings.eps));
  }
});
test('stock chart, search and capped batch are wired on the page',async()=>{
  const [html,js]=await Promise.all(['web/index.html','web/stock-lab.js'].map(p=>fs.readFile(new URL('../'+p,import.meta.url),'utf8')));
  for(const m of js.matchAll(/\$\('([\w-]+)'\)/g))assert.ok(html.includes('id="'+m[1]+'"'),m[1]);
  assert.match(js,/ids.length>8/);assert.doesNotMatch(js,/innerHTML/);
});
