/**
 * 行情接口探测：用本机真实 Chrome 发请求，观察东财行情列表 / 快路径接口能否访问、
 * 连续请求到第几次被断开，以及被断开后多久恢复。
 *
 * 用法（先启动本地服务，例如 npm run dev，默认 http://localhost:5173）：
 *   node tools/probe_em.mjs [--base http://localhost:5173] [--pages 8] [--gap 150] [--chrome <path>]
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
const BASE = opt('--base', 'http://localhost:5173')
const PAGES = Number(opt('--pages', 8))
const GAP = Number(opt('--gap', 150))
const PORT = Number(opt('--port', 9339))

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

const profile = mkdtempSync(path.join(tmpdir(), 'em-probe-'))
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

try {
  const ws = new WebSocket(await getWsUrl())
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  await send(ws, 'Page.enable')
  await send(ws, 'Page.navigate', { url: `${BASE}/` })
  await sleep(2500)

  const fetchOne = async (label, url) => {
    const t0 = Date.now()
    const out = await evaluate(ws, `(async () => {
      const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 15000)
      try {
        const r = await fetch(${JSON.stringify(url)}, { signal: ctrl.signal })
        const text = await r.text()
        let n = '-'; try { n = JSON.parse(text).data.diff.length } catch {}
        return { ok: r.ok, status: r.status, rows: n, bytes: text.length }
      } catch (e) { return { error: String(e) } } finally { clearTimeout(timer) }
    })()`)
    console.log(`${label.padEnd(22)} ${Date.now() - t0}ms ${JSON.stringify(out)}`)
    return out
  }

  const FIELDS = 'f2,f3,f8,f10,f12,f13,f14,f18,f20,f24,f26,f100,f102,f103,f115'
  const pageUrl = (p) => `https://push2.eastmoney.com/api/qt/clist/get?pn=${p}&pz=100&po=1&np=1&fltt=2&invt=2&fid=f12&fs=${encodeURIComponent('m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048')}&fields=${FIELDS}`
  const fastUrl = 'https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f2,f3,f12,f18,f20,f115&secids=1.600519,0.000001'

  const STOCK_ONLY = args.includes('--stock-only')
  await fetchOne('单股 stock/get', 'https://push2.eastmoney.com/api/qt/stock/get?secid=1.600519&fields=f43,f57,f58')
  if (!STOCK_ONLY) {
    await fetchOne('快路径 ulist', fastUrl)
    for (let p = 1; p <= PAGES; p++) {
      const out = await fetchOne(`列表 clist 第 ${p} 页`, pageUrl(p))
      if (out.error || !out.ok) {
        console.log('第 ' + p + ' 页失败，停止连续请求')
        break
      }
      await sleep(GAP)
    }
    await fetchOne('快路径 ulist(复查)', fastUrl)
  }
  ws.close()
} finally {
  chrome.kill()
}
