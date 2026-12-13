import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const code = await readFile(new URL('../web/watchlist.js', import.meta.url),'utf8');
const fund = {kind:'fund',code:'000001'}, stock = {kind:'stock',code:'000001'};
const tick = () => new Promise(resolve => setImmediate(resolve));
function data(item, fields = {}) {
  return {ok:true, json:async () => ({quote:{...item, name:'样本', status:'available', price:1.2345,
    observedAt:'2026-12-11T02:31:00Z', priceKind:item.kind === 'fund' ? '盘中估值' : '股票报价',
    changePct:-1.1, fresh:true, source:'行情源', sourceUrl:'https://gu.qq.com/example', ...fields}})};
}

// A tiny browser fixture keeps network and timers deterministic without a DOM dependency.
class Element {
  children = []; events = {}; className = ''; value = ''; text = '';
  classList = {
    add:name => this.classList.toggle(name,true),
    toggle:(name,yes) => {
      const names = new Set(this.className.split(' ').filter(Boolean));
      if (yes) names.add(name); else names.delete(name);
      this.className = [...names].join(' ');
    }
  };
  constructor(tag) {this.tag = tag;}
  get textContent() {return this.text + this.children.filter(c=>!c.hidden).map(c=>c.textContent).join(' ');}
  set textContent(value) {this.text = value; this.children = [];}
  append(...nodes) {for (const node of nodes) {this.children.push(node);node.parent=this;}}
  remove() {this.parent.children = this.parent.children.filter(x => x !== this);}
  replaceChildren(...nodes) {this.children=[];this.append(...nodes);}
  setAttribute(k,v) {this[k]=v;}
  addEventListener(event,fn) {this.events[event]=fn;}
  fire(event='click') {this.events[event]();}
  requestSubmit() {this.submitted=true;}
  scrollIntoView() {this.scrolled=true;}
  focus() {this.focused=true;}
  all() {return [this,...this.children.flatMap(node=>node.all())];}
  find(value) {return this.all().find(node => node.text === value || node.id === value || node['aria-label'] === value);}
}
function page({initial = {}, hidden = false, blocked = false, respond = dataForUrl} = {}) {
  const doc = new Element('document');
  doc.hidden=hidden;
  const ids = Object.fromEntries(['kind','code','search','watchlist','state'].map(k => [k,new Element(k)]));
  doc.getElementById = id => ids[id];
  doc.createElement = name => new Element(name);
  let storage = JSON.stringify(initial),interval;
  const calls = [];
  vm.runInNewContext(code, {
    document:doc, URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
    localStorage:{
      getItem(){if (blocked) throw Error();return storage;},
      setItem(k,v){if (blocked) throw Error();storage=v;}
    },
    fetch(url,opts) {calls.push({url,opts});return respond(url,opts);},
    setInterval(fn,delay) {assert.equal(delay,60000);interval=fn;return fn;},
    clearInterval(){interval=undefined;}
  });
  return {...ids,calls, saved:()=>JSON.parse(storage), timer:()=>interval,
    hide(value){doc.hidden=value;doc.fire('visibilitychange');},
    add({kind,code}){ids.kind.value=kind;ids.code.value=code;ids.search.find('watch-add').fire();}
  };
}
function dataForUrl(url) {return data(Object.fromEntries(new URL(url,'https://example.org').searchParams));}

test('six-digit code and type are a pair; only preferences persist; item opens report and can be removed', async () => {
  const p=page();
  p.add({kind:'fund',code:'123'});p.add({kind:'invalid',code:'000001'});
  assert.equal(p.calls.length,0);
  p.add(fund);p.add(stock);p.add(fund); await tick();
  assert.deepEqual(p.calls.map(c=>c.url), ['/api/quote?kind=fund&code=000001','/api/quote?kind=stock&code=000001']);
  assert.ok(p.calls.every(c=>(c.opts.method??'GET') === 'GET'));
  assert.deepEqual(p.saved(),{items:[fund,stock],threshold:'0'});
  assert.match(p.watchlist.textContent,/已在自选/);
  assert.match(p.watchlist.textContent,/2026-12-11 10:31:00/);
  p.watchlist.find('查看A 股 000001的复盘').fire();
  assert.equal(p.kind.value,'stock');assert.equal(p.code.value,'000001');assert.ok(p.search.submitted);
  p.watchlist.find('移除基金 000001').fire();
  assert.deepEqual(p.saved().items,[stock]);
  assert.doesNotMatch(p.watchlist.textContent,/盘中估值/);
});

test('untrusted persisted codes are filtered, bounded, deduplicated; max 4 parallel requests', async () => {
  const items = [fund,fund,{kind:'fund',code:123456},{kind:'other',code:'000010'},null,
    ...Array.from({length:23},(_,i)=>({kind:'stock',code:String(i+600000)}))];
  const p=page({initial:{items},hidden:true});
  assert.equal(p.calls.length,0);
  p.hide(false);assert.equal(p.calls.length,4);await tick();
  assert.equal(p.calls.length,20);
  assert.equal(new Set(p.calls.map(c=>c.url)).size,20);
  p.add(stock);assert.match(p.watchlist.textContent,/已满/);
  p.timer()();await tick();assert.equal(p.calls.length,40);
});

test('hide cancels in-flight queries; late responses cannot update a resumed or removed item', async () => {
  const pending=[];
  const p=page({initial:{items:[fund]},respond:()=>new Promise(resolve=>pending.push(resolve))});
  p.hide(true);
  assert.ok(p.calls[0].opts.signal.aborted);assert.equal(p.timer(),undefined);
  p.hide(false);
  pending[1](data(fund,{price:8.8123}));await tick();
  pending[0](data(fund,{price:3.1234}));await tick();
  assert.match(p.watchlist.textContent,/8\.8123/);assert.doesNotMatch(p.watchlist.textContent,/3\.1234/);
  p.timer()();
  p.watchlist.find('移除基金 000001').fire();
  assert.ok(p.calls[2].opts.signal.aborted);
  p.add(fund);pending[3](data(fund,{price:9.9123}));pending[2](data(fund));await tick();
  assert.match(p.watchlist.textContent,/9\.9123/);assert.doesNotMatch(p.watchlist.textContent,/1\.2345/);
});

test('in-page threshold uses absolute percent on fresh quotes only; stale data is labeled and daily NAV has no invented time', async () => {
  const replies=[data(fund,{previousNav:1.125,previousNavDate:'2026-12-10'}),{ok:false,status:503},
    data(fund,{fresh:false,observedAt:'2026-12-11',priceKind:'已披露单位净值',changePct:null,price:1.2})];
  const p=page({initial:{items:[fund]},respond:()=>replies.shift()});await tick();
  const select=p.watchlist.find('watch-threshold');
  assert.match(p.watchlist.textContent,/已披露净值 1\.1250/);
  assert.doesNotMatch(p.watchlist.textContent,/达到阈值/);
  select.value='1';select.fire('change');
  assert.equal(p.saved().threshold,'1');assert.match(p.watchlist.textContent,/达到阈值/);
  p.watchlist.find('立即刷新').fire();await tick();
  assert.match(p.watchlist.textContent,/上次查询结果/);assert.doesNotMatch(p.watchlist.textContent,/达到阈值/);
  p.timer()();await tick();
  assert.match(p.watchlist.textContent,/已披露单位净值 · 2026-12-11/);
  assert.doesNotMatch(p.watchlist.textContent,/00:00:00|达到阈值|0\.00%/);
});

test('unavailable, malformed or mismatched quotes are not shown; local storage and link failures degrade safely', async () => {
  const replies=[data(stock),data(fund,{status:'unavailable'}),data(fund,{price:null}),
    data(fund,{observedAt:'2026-02-30'}),data(fund,{sourceUrl:'javascript:alert(1)',name:'<img src=x>'})];
  const p=page({blocked:true,respond:()=>replies.shift()});
  p.add(fund);await tick();assert.match(p.watchlist.textContent,/仅在当前页面生效/);
  for(let i=0;i<4;i++) {
    assert.match(p.watchlist.textContent,/暂不可用/);
    assert.doesNotMatch(p.watchlist.textContent,/1\.2345/);
    p.timer()();await tick();
  }
  assert.match(p.watchlist.textContent,/<img src=x>/);
  assert.ok(!p.watchlist.all().some(n=>n.tag==='a'||n.tag==='img'));
});
