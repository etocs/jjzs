import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {execFileSync} from 'node:child_process';

test('new root and legacy portfolio are packaged, and script targets exist in HTML',async()=>{
  execFileSync(process.execPath,['scripts/build.mjs']);
  const [html,js,legacy]=await Promise.all(['dist/index.html','dist/app.js','dist/portfolio.html'].map(p=>fs.readFile(p,'utf8')));
  for(const m of js.matchAll(/\$\('([\w-]+)'\)/g))assert.ok(html.includes('id="'+m[1]+'"'),m[1]);
  assert.match(html,/href="\/portfolio.html"/);
  assert.match(legacy,/href="\/" class="action-btn" aria-label="行情复盘"/);
  assert.match(legacy,/myFunds_v5/);
  assert.doesNotMatch(js,/innerHTML|localStorage/);
});
