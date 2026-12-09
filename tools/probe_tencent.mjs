/**
 * 腾讯行情接口探测：用本机真实 Chrome 在页面里跨域请求 qt.gtimg.cn，核对字段位置、市场前缀规则和单次批量上限。
 *
 * 注意：腾讯是备用行情来源，请勿连续运行（每次运行最多 4 个请求，批间间隔 1 秒）。
 *
 * 用法（先启动本地服务，例如 npx vite --port 5181）：
 *   node tools/probe_tencent.mjs [--base http://localhost:5181] [--sizes 3,300,600,1000]
 *
 * 页面用本地服务的静态文件地址（/data/manifest.json）打开，只借用它的源，不启动应用，
 * 这样应用不会向东方财富发任何请求，腾讯请求只有本脚本发出的这几个。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name, def) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : def
}
const BASE = opt('--base', 'http://localhost:5181')
const SIZES = opt('--sizes', '3,300,600,1000').split(',').map(Number)
const PORT = Number(opt('--port', '9347'))
const GAP_MS = 1000

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean)
  return candidates.find((p) => existsSync(p))
}

const CHROME = opt('--chrome', findChrome())
if (!CHROME) {
  console.error('找不到 Chrome 或 Edge，请用 --chrome 指定路径')
  process.exit(1)
}

/* ---------------- 代码清单：按前缀分组后轮转排列，保证每个批次里沪、深、北都有 ---------------- */

function symbolOf(code) {
  if (/^(4|8|92)/.test(code)) return `bj${code}`
  if (/^(6|5|9)/.test(code)) return `sh${code}`
  return `sz${code}`
}

const stockList = JSON.parse(readFileSync(path.join(HERE, '..', 'public', 'data', 'stock_list.json'), 'utf8'))
const groupOf = (code) => (code.startsWith('92') ? '92' : code[0])
const groups = new Map()
for (const it of stockList.items) {
  const g = groupOf(it.code)
  if (!groups.has(g)) groups.set(g, [])
  groups.get(g).push(it.code)
}
const interleaved = []
for (let i = 0; interleaved.length < stockList.items.length; i++) {
  for (const g of [...groups.keys()].sort()) {
    const c = groups.get(g)[i]
    if (c) interleaved.push(c)
  }
}
const codeSets = SIZES.map((n) => (n === 3 ? ['600519', '000001', '920002'] : interleaved.slice(0, n)))
console.log(`清单 ${stockList.items.length} 只；分组 ${[...groups.keys()].sort().map((g) => `${g}×${groups.get(g).length}`).join(' ')}`)

/* ---------------- Chrome / CDP ---------------- */

const profile = mkdtempSync(path.join(tmpdir(), 'tx-probe-'))
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--disable-extensions', 'about:blank',
], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function getWsUrl() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      const page = list.find((t) => t.type === 'page')
      if (page) return page.webSocketDebuggerUrl
    } catch { /* not ready */ }
    await sleep(250)
  }
  throw new Error('Chrome 调试端口未就绪')
}

let seq = 0
function send(ws, method, params = {}) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    const onMsg = (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id !== id) return
      ws.removeEventListener('message', onMsg)
      if (msg.error) reject(new Error(msg.error.message))
      else resolve(msg.result)
    }
    ws.addEventListener('message', onMsg)
    ws.send(JSON.stringify({ id, method, params }))
  })
}

const FIELD_NAMES = {
  1: '名称', 2: '代码', 3: '现价', 4: '昨收', 5: '今开', 6: '成交量(手)', 7: '外盘', 8: '内盘', 9: '买一', 10: '买一量', 19: '卖一', 20: '卖一量',
  30: '行情时间', 31: '涨跌额', 32: '涨跌幅', 33: '最高', 34: '最低', 35: '价格/成交量(手)/成交额', 36: '成交量(手)', 37: '成交量(手)', 38: '换手率',
  39: 'PE(TTM)', 40: '?', 41: '最高', 42: '最低', 43: '振幅', 44: '流通市值', 45: '总市值', 46: 'PB', 47: '涨停价', 48: '跌停价', 49: '量比',
  50: '?', 51: '均价', 52: 'PE(动)', 53: 'PE(静)',
}

try {
  const ws = new WebSocket(await getWsUrl())
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  await send(ws, 'Page.enable')
  await send(ws, 'Page.navigate', { url: `${BASE}/data/manifest.json` })
  await sleep(1500)

  let previous = null
  for (const [idx, codes] of codeSets.entries()) {
    if (idx > 0) await sleep(GAP_MS)
    const url = `https://qt.gtimg.cn/q=${codes.map(symbolOf).join(',')}`
    const out = await send(ws, 'Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const t0 = performance.now()
        const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 20000)
        try {
          const r = await fetch(${JSON.stringify(url)}, { signal: ctrl.signal })
          const acao = r.headers.get('Access-Control-Allow-Origin')
          const buf = await r.arrayBuffer()
          const text = new TextDecoder('gbk').decode(buf)
          return { ok: r.ok, status: r.status, acao, ms: Math.round(performance.now() - t0), bytes: buf.byteLength, text }
        } catch (e) { return { error: String(e) } } finally { clearTimeout(timer) }
      })()`,
    })
    if (out.exceptionDetails) throw new Error(out.exceptionDetails.text)
    const res = out.result.value
    if (res.error) {
      console.log(`\n[${codes.length}] 请求失败：${res.error}`)
      break
    }
    const lines = res.text.split(/\r?\n/).filter(Boolean)
    const rows = new Map()
    const unknown = []
    for (const line of lines) {
      const m = /^v_(sh|sz|bj)(\d{6})="(.*)";?\s*$/.exec(line)
      if (!m) {
        unknown.push(line.slice(0, 60))
        continue
      }
      rows.set(m[2], { prefix: m[1], fields: m[3].split('~') })
    }
    const missing = codes.filter((c) => !rows.has(c))
    const nested = previous ? previous.filter((c) => rows.has(c)).length : null
    console.log(`\n[${codes.length}] HTTP ${res.status} ACAO=${res.acao} ${res.ms}ms ${res.bytes} 字节；行数 ${lines.length}，解析到 ${rows.size} 只，缺 ${missing.length} 只${missing.length ? '：' + missing.slice(0, 8).join(',') : ''}`)
    console.log(`   字段数分布：${[...new Set([...rows.values()].map((r) => r.fields.length))].map((n) => `${n}×${[...rows.values()].filter((r) => r.fields.length === n).length}`).join(' ')}`)
    if (unknown.length) console.log(`   无法识别的行：${unknown.slice(0, 3).join(' | ')}`)
    if (nested !== null) console.log(`   与上一次相同的 ${previous.length} 只里，这次返回 ${nested} 只`)
    if (idx === 0) {
      for (const code of ['600519', '000001', '920002']) {
        console.log(`\n--- ${code} 解码后的整行（JSON 转义，用于单测） ---`)
        console.log(JSON.stringify(lines.find((l) => l.includes(code))))
      }
      const f = rows.get('000001').fields
      console.log('\n--- 000001 字段位置对照 ---')
      for (let i = 0; i < f.length; i++) console.log(`   ${String(i).padStart(2)} ${f[i].padEnd(22)} ${FIELD_NAMES[i] ?? ''}`)
      // 停牌/异常样本
      const odd = [...rows.entries()].filter(([, r]) => !(Number(r.fields[3]) > 0) || r.fields[38] === '' || r.fields[49] === '')
      console.log(`\n现价不为正或换手/量比为空的样本 ${odd.length} 只：${odd.slice(0, 5).map(([c]) => c).join(',')}`)
      if (odd.length) console.log(JSON.stringify(lines.find((l) => l.includes(odd[0][0]))))
    }
    previous = codes
  }
  ws.close()
} finally {
  chrome.kill()
}
