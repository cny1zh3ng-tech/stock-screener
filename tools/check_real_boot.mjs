/**
 * 真实网络首次启动检查：用本机 Chrome 打开应用，观察首次同步是否完成、行情来自哪个来源。
 * 会真实请求东方财富（最多一次全市场行情尝试）和腾讯（约 10 次），请勿连续重复运行。
 *
 * 用法（先启动本地服务，例如 npm run dev）：
 *   node tools/check_real_boot.mjs [--base http://localhost:5173] [--timeout 240000] [--chrome <path>]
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
const TIMEOUT = Number(opt('--timeout', 240000))
const PORT = Number(opt('--port', 9341))
const CHROME = opt('--chrome', [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => existsSync(p)))

const profile = mkdtempSync(path.join(tmpdir(), 'real-boot-'))
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--disable-extensions', '--window-size=390,844', 'about:blank',
], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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

try {
  let wsUrl = null
  for (let i = 0; i < 40 && !wsUrl; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      wsUrl = (list.find((t) => t.type === 'page') || {}).webSocketDebuggerUrl || null
    } catch { /* not ready */ }
    if (!wsUrl) await sleep(250)
  }
  if (!wsUrl) throw new Error('Chrome 调试端口未就绪')
  const ws = new WebSocket(wsUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  await send(ws, 'Page.enable')
  await send(ws, 'Runtime.enable')
  const requests = []
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data)
    if (m.method === 'Network.requestWillBeSent') {
      const u = m.params.request.url
      if (/eastmoney|gtimg/.test(u)) requests.push({ host: new URL(u).host, path: new URL(u).pathname, status: 'pending' })
    }
    if (m.method === 'Network.loadingFailed') {
      const r = requests.findLast((x) => x.requestId === m.params.requestId)
      if (r) r.status = 'failed:' + m.params.errorText
    }
    if (m.method === 'Network.responseReceived') {
      const r = requests.findLast((x) => x.requestId === m.params.requestId)
      if (r) r.status = 'http ' + m.params.response.status
    }
    if (m.method === 'Network.requestWillBeSent' && /eastmoney|gtimg/.test(m.params.request.url)) {
      requests[requests.length - 1].requestId = m.params.requestId
    }
  })
  await send(ws, 'Network.enable')
  await send(ws, 'Page.navigate', { url: `${BASE}/` })
  const t0 = Date.now()
  let text = ''
  while (Date.now() - t0 < TIMEOUT) {
    await sleep(3000)
    const res = await send(ws, 'Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true })
    text = res.result.value || ''
    if (/行情更新于|行情来自|数据源暂时限制|无法连接|更新中断|数据不完整/.test(text)) break
  }
  console.log(`用时 ${Math.round((Date.now() - t0) / 1000)} 秒`)
  console.log('页面文字（前 900 字）：')
  console.log(text.slice(0, 900))
  const summary = {}
  for (const r of requests) {
    const k = `${r.host}${r.path} -> ${r.status}`
    summary[k] = (summary[k] || 0) + 1
  }
  console.log('外部请求统计：')
  for (const [k, n] of Object.entries(summary)) console.log(`  ${n} × ${k}`)
  const shot = await send(ws, 'Page.captureScreenshot', { format: 'png' })
  const out = path.resolve('..', 'docs', 'dev', 'checks', 'B03-真实网络首次启动.png')
  const { writeFileSync } = await import('node:fs')
  writeFileSync(out, Buffer.from(shot.data, 'base64'))
  console.log('截图：' + out)
  ws.close()
} finally {
  chrome.kill()
}
