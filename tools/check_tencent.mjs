/**
 * 腾讯备用行情的浏览器检查：用本机 Chrome 访问本地服务，在页面里对腾讯行情接口发 1 次请求（300 只股票），
 * 确认浏览器跨域可用（不需要代理），并用应用里同一个解析函数（src/data/sources/tencent.ts）打印解析结果的前 3 条。
 *
 * 用法（先启动本地服务，例如 npx vite --port 5181）：
 *   node tools/check_tencent.mjs [--base http://localhost:5181] [--count 300]
 *
 * 说明：
 * - 每次运行对腾讯发 1 个请求，不要连续运行。
 * - 页面打开的是本地服务的静态文件地址（/data/manifest.json），只借用它的源，不启动应用，
 *   所以应用不会向东方财富发任何请求，腾讯请求只有本脚本发出的这 1 个。
 * - 请求方式与应用一致：fetch 取 ArrayBuffer 后用 TextDecoder('gbk') 解码，整次运行只有这 1 个请求。
 * - 解析函数通过 esbuild（vite 自带）把 src/data/sources/tencent.ts 打包后在 Node 里执行，不另写一份解析逻辑。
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
const COUNT = Number(opt('--count', 300))
const PORT = Number(opt('--port', '9349'))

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

/* ---------------- 请求清单：按代码前缀分组后轮转，保证沪、深、北交所都在这 300 只里 ---------------- */

const stockList = JSON.parse(readFileSync(path.join(HERE, '..', 'public', 'data', 'stock_list.json'), 'utf8'))
const groups = new Map()
for (const it of stockList.items) {
  const g = it.code.startsWith('92') ? '92' : it.code[0]
  if (!groups.has(g)) groups.set(g, [])
  groups.get(g).push(it.code)
}
const codes = []
for (let i = 0; codes.length < Math.min(COUNT, stockList.items.length); i++) {
  for (const g of [...groups.keys()].sort()) {
    const c = groups.get(g)[i]
    if (c && codes.length < COUNT) codes.push(c)
  }
}

/* ---------------- 应用里的解析函数（打包 tencent.ts 后执行） ---------------- */

async function loadParser() {
  const esbuild = await import('esbuild')
  const out = await esbuild.build({
    entryPoints: [path.join(HERE, '..', 'src', 'data', 'sources', 'tencent.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    logLevel: 'silent',
  })
  const code = out.outputFiles[0].text
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
}

/* ---------------- Chrome / CDP ---------------- */

const profile = mkdtempSync(path.join(tmpdir(), 'tx-check-'))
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

const problems = []
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '通过' : '失败'}  ${label}${ok ? '' : `  —— ${detail}`}`)
  if (!ok) problems.push(label)
}

let parser
try {
  parser = await loadParser()
} catch (err) {
  console.error(`无法加载应用的解析函数：${err}`)
  process.exit(2)
}
const url = parser.tencentBatchUrl(codes)

try {
  const ws = new WebSocket(await getWsUrl())
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  await send(ws, 'Page.enable')
  await send(ws, 'Page.navigate', { url: `${BASE}/data/manifest.json` })
  await sleep(1500)
  const origin = await send(ws, 'Runtime.evaluate', { expression: 'location.origin', returnByValue: true })
  console.log(`页面源：${origin.result.value}；请求 ${codes.length} 只股票（1 个请求）`)

  const t0 = Date.now()
  const out = await send(ws, 'Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => {
      const t = performance.now()
      const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 20000)
      try {
        const r = await fetch(${JSON.stringify(url)}, { signal: ctrl.signal })
        const type = r.headers.get('Content-Type')
        const buf = await r.arrayBuffer()
        return { ok: r.ok, status: r.status, type, bytes: buf.byteLength, ms: Math.round(performance.now() - t), text: new TextDecoder('gbk').decode(buf) }
      } catch (e) { return { error: String(e) } } finally { clearTimeout(timer) }
    })()`,
  })
  if (out.exceptionDetails) throw new Error(out.exceptionDetails.text)
  const res = out.result.value
  check(!res.error && res.ok, `浏览器跨域请求成功（HTTP ${res.status}${res.error ? '，' + res.error : ''}，${res.ms ?? '-'} 毫秒，${res.bytes ?? 0} 字节，Content-Type: ${res.type}）`)
  if (res.error || !res.ok) {
    ws.close()
    process.exit(1)
  }

  // 解码文本随同一个请求取回，在 Node 里用应用的解析函数解析
  const text = res.text
  const result = parser.parseTencentMarketQuotes(text, codes.length)
  console.log(`\n耗时 ${Date.now() - t0} 毫秒；返回 ${result.items.length} 只，缺失 ${result.missing} 只`)
  console.log('\n解析结果前 3 条：')
  for (const item of result.items.slice(0, 3)) console.log('  ' + JSON.stringify(item))
  check(result.items.length > 0 && result.missing < codes.length * 0.05, `解析到 ${result.items.length} 只（缺失 ${result.missing} 只，少于 5%）`)
  ws.close()
} finally {
  chrome.kill()
}

console.log(problems.length ? `\n发现 ${problems.length} 个问题。` : '\n全部检查通过。')
process.exit(problems.length ? 1 : 0)
