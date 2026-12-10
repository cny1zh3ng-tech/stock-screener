/**
 * 真实网络下“查看结果”排查：用本机 Chrome 打开应用，等待首次同步完成后，
 * 进入筛选页，分别在不设条件和只设一个条件的情况下点击“查看结果”，记录结果页显示的数量与实际渲染的行数，
 * 并收集页面脚本异常。会真实请求东方财富数据中心（约 320 次）和腾讯（约 10 次），请勿连续重复运行。
 *
 * 用法（先启动本地服务，例如 `npm run preview -- --port 5174`）：
 *   node tools/check_results_real.mjs [--base http://localhost:5174] [--timeout 480000]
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
const TIMEOUT = Number(opt('--timeout', 480000))
const PORT = Number(opt('--port', 9345))
const CHROME = opt('--chrome', [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => existsSync(p)))

// 固定的浏览器配置目录：再次运行时本地库里已有数据，不必重新下载（首次同步约 320 次请求）
const profile = path.join(tmpdir(), 'stock-screener-results-real-profile')
mkdirSync(profile, { recursive: true })
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--disable-extensions', '--window-size=390,844', 'about:blank',
], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let seq = 0
function send(ws, method, params = {}, sessionId) {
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
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
  })
}

const exceptions = []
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
  await send(ws, 'Page.navigate', { url: `${BASE}/` })
  const t0 = Date.now()
  let text = ''
  while (Date.now() - t0 < TIMEOUT) {
    await sleep(3000)
    text = await evaluate('document.body.innerText')
    if (/数据源暂时限制|无法连接|更新中断|无法访问此网站/.test(text)) break
    if (/行情更新于/.test(text) && !/正在同步/.test(text)) {
      await sleep(5000)
      break
    }
  }
  console.log(`启动用时 ${Math.round((Date.now() - t0) / 1000)} 秒`)
  const store = (expr) => evaluate(`(() => { const m = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia.state.value; return (${expr}) })()`)
  console.log('本地状态：', JSON.stringify(await store(`({ status: m.market.status, stocks: m.market.snapshot?.n, error: m.market.error, quoteSource: m.market.quoteSource, finReport: m.market.finReportDate, ranges: m.screen ? m.screen.conditions.ranges : null, sw: !!navigator.serviceWorker?.controller })`)))

  const screenerCount = () => evaluate(`document.querySelector('.screener .sc-count')?.textContent.trim() ?? '(没有数量元素) ' + document.body.innerText.slice(0, 200)`)
  const goResults = async (label) => {
    const clicked = await evaluate(`(() => { const b = document.querySelector('.sc-go'); if (!b) return 'missing'; const d = b.disabled; b.click(); return d ? 'disabled' : 'clicked' })()`)
    await sleep(2500)
    const info = await evaluate(`(() => { const v = document.querySelector('.vlist'); const r = document.querySelector('.results'); return { rows: document.querySelectorAll('.rrow').length, vlistHeight: v ? v.clientHeight : null, vlistScrollH: v ? v.scrollHeight : null, resultsHeight: r ? r.clientHeight : null, bodyText: document.body.innerText.slice(0, 260).replace(/\\n+/g, ' | ') } })()`)
    console.log(`【${label}】按钮：${clicked}；筛选页数量：${await screenerCount().catch(() => '(已离开筛选页)')}`)
    console.log(`  结果页：渲染 ${info.rows} 行，列表可视高度 ${info.vlistHeight}，内容高度 ${info.vlistScrollH}，页面高度 ${info.resultsHeight}`)
    console.log(`  结果页文字：${info.bodyText}`)
  }

  await send(ws, 'Page.navigate', { url: `${BASE}/#/screen` })
  await sleep(2500)
  console.log('不限：', await screenerCount())
  await goResults('不限')

  await send(ws, 'Page.navigate', { url: `${BASE}/#/screen` })
  await sleep(2500)
  const type = (selector, value) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('blur')); return true })()`)
  console.log('输入 ROE 下限 10：', await type('input[aria-label="ROE(TTM)下限，可直接输入"]', '10'))
  await sleep(1500)
  console.log('ROE ≥ 10：', await screenerCount())
  await goResults('ROE ≥ 10')
  ws.close()
} finally {
  chrome.kill()
}
console.log('\n页面脚本异常与报错：', exceptions.length ? [...new Set(exceptions.map((e) => String(e).split('\n')[0]))] : '无')
