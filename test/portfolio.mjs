import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8')
let lastScript
const nodes = new Map()
const document = {
  addEventListener() {},
  createElement() { return { remove() {} } },
  getElementById(id) {
    if (!nodes.has(id)) nodes.set(id, { value: '', style: {}, appendChild() {} })
    return nodes.get(id)
  },
  body: { appendChild(script) { lastScript = script } }
}
const ctx = { window: {}, document, clearTimeout, setTimeout }
vm.runInNewContext(html.split('<script>').at(-1).split('</script>')[0], ctx)
assert.equal(ctx.dailyProfit({ share: 100, gsz: 1.1, dwjz: 1 }).toFixed(2), '10.00')
assert.equal(ctx.dailyProfit({ share: 100, gsz: 0.9, gszzl: -10 }).toFixed(2), '-10.00')
assert.equal(ctx.dailyProfit({ share: 100 }), null)
const item = { code: '000001', share: 100, cost: 1 }
assert.equal(ctx.readBackup(JSON.stringify([item]))[0].code, item.code)
assert.throws(() => ctx.readBackup(JSON.stringify([item, item])))
assert.throws(() => ctx.readBackup('[{"code":"000001","share":-2}]'))
assert.throws(() => ctx.readBackup('[{"code":"oops","share":2}]'))
const first = ctx.fetchFundRealtime(item.code)
assert.equal(first, ctx.fetchFundRealtime(item.code))
document.currentScript = lastScript
ctx.window.jsonpgz({ fundcode: item.code })
assert.equal((await first).fundcode, item.code)
const second = ctx.fetchFundRealtime(item.code)
lastScript.onerror()
assert.equal(await second, null)
ctx.renderList()
assert.equal(document.getElementById('totalAsset').innerText, '0.00')
console.log('Fund display, backup and request checks passed')
