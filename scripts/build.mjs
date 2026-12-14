import {mkdir,copyFile,readFile,writeFile,cp} from 'node:fs/promises';
await mkdir('dist',{recursive:true});
for (const n of ['index.html','styles.css','app.js','watchlist.js','watchlist.css','holdings.js','holdings.css','stock-lab.js']) await copyFile('web/'+n,'dist/'+n);
const portfolio=(await readFile('index.html','utf8'))
  .replace('<div class="header-actions">','<div class="header-actions"><a href="/" class="action-btn" aria-label="行情复盘">行情复盘</a>')
  .replace('本程序纯前端运行','本持仓页面在您的浏览器中运行');
await writeFile('dist/portfolio.html',portfolio);

await cp('data/nav-catalog','dist/_nav',{recursive:true});

await copyFile('worker/quotes.mjs','dist/quote-parser.js');
