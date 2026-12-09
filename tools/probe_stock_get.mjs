/**
 * 单只股票接口探测：用本机真实 Chrome 在本地页面里跨域请求 push2 的 /api/qt/stock/get，
 * 打印原始字段，用于核对「快路径被断开连接时逐只请求」的降级路径与字段编号。
 *
 * clist 与 ulist 各只请求一次（它们按网络地址封禁，不要连续请求）。
 *
 * 用法（先启动本地服务，例如 npx vite --port 5181）：
 *   node tools/probe_stock_get.mjs [--base http://localhost:5181] [--secids 1.600519,0.000001] [--chrome <path>]
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
const opt = (name, def) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : def
}
const BASE = opt('--base', 'http://localhost:5181')
const SECIDS = opt('--secids', '1.600519,0.000001,0.300750,0.920002,0.688981').split(',')
const PORT = Number(opt('--port', 9341))
const FIELDS = opt('--fields', 'f43,f57,f58,f60,f86,f9,f114,f115,f116,f117,f162,f163,f164,f167,f169,f170,f292')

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

const profile = mkdtempSync(path.join(tmpdir(), 'em-stockget-'))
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

async function evaluate(ws, expression) {
  const res = await send(ws, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.text)
  return res.result.value
}

async function main() {
try {
  const ws = new WebSocket(await getWsUrl())
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  await send(ws, 'Page.enable')
  await send(ws, 'Page.navigate', { url: `${BASE}/` })
  await sleep(2500)

  const fetchJson = (url) => evaluate(ws, `(async () => {
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 15000)
    try {
      const r = await fetch(${JSON.stringify(url)}, { signal: ctrl.signal, headers: { Accept: 'application/json' } })
      const text = await r.text()
      return { ok: r.ok, status: r.status, acao: r.headers.get('access-control-allow-origin'), text }
    } catch (e) { return { error: String(e) } } finally { clearTimeout(timer) }
  })()`)

  for (const secid of SECIDS) {
    const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${secid}&fltt=2&invt=2&fields=${FIELDS}`
    const t0 = Date.now()
    const out = await fetchJson(url)
    console.log(`\n[stock/get ${secid}] ${Date.now() - t0}ms ok=${out.ok} status=${out.status} acao=${out.acao} error=${out.error ?? '-'}`)
    if (out.text) {
      try { console.log(JSON.stringify(JSON.parse(out.text).data)) } catch { console.log(out.text.slice(0, 300)) }
    }
    await sleep(200)
  }

  if (args.includes('--list-only')) { ws.close(); return }

  // ulist 与 clist 各只请求一次，仅用于对照
  const fastUrl = `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f2,f3,f12,f18,f20,f115&secids=${SECIDS.join(',')}`
  const fast = await fetchJson(fastUrl)
  console.log(`\n[ulist 一次] ok=${fast.ok} status=${fast.status} error=${fast.error ?? '-'}`)
  if (fast.text) console.log(fast.text.slice(0, 600))

  const pageUrl = 'https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=100&po=1&np=1&fltt=2&invt=2&fid=f12&fs=m:0+t:6&fields=f2,f12'
  const page = await fetchJson(pageUrl)
  console.log(`\n[clist 一次] ok=${page.ok} status=${page.status} error=${page.error ?? '-'}`)
  ws.close()
} finally {
  chrome.kill()
}
}
void main()
