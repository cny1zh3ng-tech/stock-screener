/**
 * 真实网络下检查三大报表是否已经下载完整：用已有的浏览器配置目录打开应用（不重新下载），
 * 读取本地库里各报告期的行数、数据层状态，并用几个报表指标做一次筛选。
 * 用法（先启动本地服务）：
 *   node tools/check_statements_state.mjs --profile <目录> [--base http://localhost:5174]
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const opt = (name, def) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : def
}
const BASE = opt('--base', 'http://localhost:5174')
const PORT = Number(opt('--port', 9347))
const profile = opt('--profile', null)
if (!profile || !existsSync(profile)) throw new Error('需要用 --profile 指定一个已有的浏览器配置目录')
const CHROME = opt('--chrome', [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => existsSync(p)))
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.resolve(profile)}`,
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
  await sleep(9000)
  const result = await evaluate(`(async () => {
    const m = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia.state.value.market
    const dbs = await indexedDB.databases()
    const dbName = dbs.map((d) => d.name).find((n) => /stock|screener|fin/i.test(n)) || dbs[0].name
    const db = await new Promise((r, j) => { const q = indexedDB.open(dbName); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error) })
    const store = db.transaction('fin_statement').objectStore('fin_statement')
    const rows = await new Promise((r, j) => { const q = store.getAll(); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error) })
    const byDate = {}
    const filled = { balance: 0, income: 0, cashflow: 0 }
    for (const r of rows) {
      byDate[r.reportDate] = (byDate[r.reportDate] || 0) + 1
      if (r.totalAssets != null) filled.balance++
      if (r.revenue != null) filled.income++
      if (r.ocf != null) filled.cashflow++
    }
    const meta = db.transaction('meta').objectStore('meta')
    const marks = await new Promise((r, j) => { const q = meta.get('statement_synced_json'); q.onsuccess = () => r(q.result?.value ?? null); q.onerror = () => j(q.error) })
    const snap = m.snapshot
    const nan = (f) => { const c = snap.columns[f]; if (!c) return '无此列'; let n = 0; for (let i = 0; i < c.length; i++) if (Number.isNaN(c[i])) n++; return n }
    return {
      stocks: snap.n, finReady: m.finReady, finReport: m.finReportDate, finError: m.lastFinanceError,
      dbName, tables: dbs.map((d) => d.name), rows: rows.length, byDate, filled,
      marks: JSON.parse(marks || '{}'), financeDate: m.financeSyncDate,
      missing: { totalAssets: nan('totalAssets'), ocf: nan('ocfTtm'), grossMargin: nan('grossMargin'), debtRatio: nan('debtRatio'), npTtm: nan('totalAssets'), netMargin: nan('netMargin') },
    }
  })()`)
  console.log(JSON.stringify(result, null, 1))
  ws.close()
} finally {
  chrome.kill()
}
console.log('\n页面脚本异常与报错：', exceptions.length ? [...new Set(exceptions.map((e) => String(e).split('\n')[0]))] : '无')
