/**
 * 真实网络下“财务报表同步”耗时与卡顿排查：用本机 Chrome 的全新配置目录打开应用（相当于首次安装或升级后的第一次打开），
 * 每秒读取一次数据层的进度文字，记录每一步的起止时间，找出长时间没有变化的步骤，并收集页面脚本异常。
 * 会真实请求东方财富数据中心（约 250 次）和腾讯，请勿连续重复运行。
 *
 * 用法（先启动本地服务，例如 `npm run preview -- --port 5174`）：
 *   node tools/check_sync_timing.mjs [--base http://localhost:5174] [--timeout 900000]
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
const opt = (name, def) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : def
}
const BASE = opt('--base', 'http://localhost:5174')
const TIMEOUT = Number(opt('--timeout', 900000))
const PORT = Number(opt('--port', 9346))
const CHROME = opt('--chrome', [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => existsSync(p)))

// 每次运行都新建配置目录：本地库是空的，才会走完整的首次同步
// --profile 指定已有配置目录时不再重新下载，用于检查“刷新”按钮的过程
const REFRESH = args.includes('--refresh')
const profile = opt('--profile', null) || path.join(tmpdir(), `stock-screener-sync-timing-${Date.now()}`)
mkdirSync(profile, { recursive: true })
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

const exceptions = []
const t0 = Date.now()
const sec = () => ((Date.now() - t0) / 1000).toFixed(0).padStart(4)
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
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.method === 'Runtime.exceptionThrown') exceptions.push(msg.params?.exceptionDetails?.exception?.description ?? msg.params?.exceptionDetails?.text ?? '未知异常')
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') exceptions.push('[console.error] ' + (msg.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' '))
  })
  const evaluate = async (expression) => {
    const r = await send(ws, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }
  const probe = () => evaluate(`(() => { const m = document.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$pinia?.state?.value?.market; if (!m) return null; return JSON.stringify({ btn: document.querySelector('.home-refresh')?.textContent.trim(), p: m.progress, status: m.status, n: m.snapshot?.n ?? 0, fin: m.lastFinanceError, q: !!m.quoteTime, err: m.error }) })()`)
  await send(ws, 'Page.navigate', { url: `${BASE}/` })
  if (REFRESH) {
    // 已有配置目录里可能留着旧版本的网页缓存：先清掉网页缓存和后台脚本，保证测试的是当前构建
    await evaluate(`(async () => {
      for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister()
      for (const k of await caches.keys()) await caches.delete(k)
      return true
    })()`).catch(() => undefined)
    await send(ws, 'Page.navigate', { url: `${BASE}/?fresh=${Date.now()}` })
    // 已有数据的应用：等主页出现后点右上角“刷新”，记录按钮文字与提示条
    await sleep(8000)
    await evaluate(`(() => { const b = document.querySelector('.home-refresh'); if (!b) throw new Error('没有找到刷新按钮'); b.click(); return true })()`)
    
  }

  let last = REFRESH ? 'x' : null
  let lastAt = Date.now()
  const stalls = []
  let done = false
  let ticks = 0
  while (Date.now() - t0 < TIMEOUT) {
    await sleep(1000)
    ticks += 1
    const cur = await probe().catch((e) => `ERR ${String(e).slice(0, 80)}`)
    if (cur !== last) {
      const held = (Date.now() - lastAt) / 1000
      if (last !== null) stalls.push({ held, at: last })
      last = cur
      lastAt = Date.now()
      console.log(`[${sec()}s] ${cur}`)
    }
    // 主线程是否被占用：一次求值超过 2 秒才返回，说明页面正忙
    const q = Date.now()
    await evaluate('1')
    const lag = Date.now() - q
    if (lag > 2500) console.log(`[${sec()}s] 页面主线程繁忙，求值耗时 ${lag} ms`)
    const o = (() => { try { return JSON.parse(cur) } catch { return null } })()
    if (REFRESH ? (o && o.btn === '刷新' && ticks > 6) : (o && o.status === 'ready' && o.q && !o.p && ticks > 8)) { done = true; break }
  }
  const held = (Date.now() - lastAt) / 1000
  stalls.push({ held, at: last })
  console.log(`\n结束：${done ? '同步完成' : '超时'}，总用时 ${sec()} 秒`)
  const sorted = stalls.filter((s) => s.held >= 8).sort((a, b) => b.held - a.held)
  console.log('持续 8 秒以上没有变化的步骤（秒 / 状态）：')
  for (const s of sorted) console.log(`  ${s.held.toFixed(0)} 秒  ${String(s.at).slice(0, 150)}`)
  ws.close()
} finally {
  chrome.kill()
}
console.log('\n页面脚本异常与报错：', exceptions.length ? [...new Set(exceptions.map((e) => String(e).split('\n')[0]))] : '无')
