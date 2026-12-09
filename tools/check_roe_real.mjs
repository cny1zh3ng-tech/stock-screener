/**
 * 真实网络下 ROE 条件排查：用本机 Chrome 打开应用，等待首次同步完成后，
 * 读取本地库里 ROE 的分布，并在筛选页分别只设上限、只设下限，记录结果数量。
 * 会真实请求东方财富数据中心（约 320 次）和腾讯（约 10 次），请勿连续重复运行。
 *
 * 用法（先启动本地服务）：
 *   node tools/check_roe_real.mjs [--base http://localhost:5173] [--timeout 420000]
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
const TIMEOUT = Number(opt('--timeout', 420000))
const PORT = Number(opt('--port', 9343))
const CHROME = opt('--chrome', [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => existsSync(p)))

const profile = mkdtempSync(path.join(tmpdir(), 'roe-real-'))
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
    // 行情已到且后台没有正在同步的提示，再等 5 秒收尾
    if (/行情更新于/.test(text) && !/正在同步/.test(text)) {
      await sleep(5000)
      break
    }
  }
  console.log(`启动用时 ${Math.round((Date.now() - t0) / 1000)} 秒`)
  console.log('页面文字（前 400 字）：', text.slice(0, 400).replace(/\n+/g, ' | '))

  // 本地库里 ROE 的分布
  const stat = await evaluate(`new Promise((resolve) => {
    const req = indexedDB.open('stock-screener')
    req.onsuccess = () => {
      const db = req.result
      const tx = db.transaction(['indicator', 'quote', 'fin_quarter'], 'readonly')
      const out = { version: db.version }
      const done = (k) => { out[k] = true; if (out.indicator && out.quote && out.fin) resolve(out) }
      const ind = tx.objectStore('indicator').getAll()
      ind.onsuccess = () => {
        const rows = ind.result
        const vals = rows.map((r) => r.roeTtm).filter((v) => v !== null && v !== undefined && Number.isFinite(v)).sort((a, b) => a - b)
        out.indicator = { rows: rows.length, roeNotNull: vals.length, min: vals[0], p25: vals[Math.floor(vals.length * 0.25)], median: vals[Math.floor(vals.length / 2)], p75: vals[Math.floor(vals.length * 0.75)], max: vals[vals.length - 1], over10: vals.filter((v) => v >= 10).length, under30: vals.filter((v) => v <= 30).length, sample: rows.slice(0, 3).map((r) => ({ code: r.code, npTtm: r.npTtm, roeTtm: r.roeTtm, payoutTtm: r.payoutTtm })) }
      }
      const q = tx.objectStore('quote').getAll()
      q.onsuccess = () => {
        const rows = q.result
        out.quote = { rows: rows.length, withMv: rows.filter((r) => r.totalMv !== null && r.totalMv !== undefined).length, withPrice: rows.filter((r) => r.price !== null && r.price !== undefined).length, sample: rows.slice(0, 2) }
      }
      const f = tx.objectStore('fin_quarter').getAll()
      f.onsuccess = () => {
        const per = {}
        for (const r of f.result) per[r.code] = (per[r.code] ?? 0) + 1
        const sizes = Object.values(per)
        out.fin = { rows: f.result.length, codes: sizes.length, withEight: sizes.filter((n) => n >= 8).length, sample: f.result.slice(0, 2) }
      }
      const check = setInterval(() => { if (out.indicator && out.quote && out.fin) { clearInterval(check); resolve(out) } }, 100)
    }
  })`)
  console.log('本地库：', JSON.stringify(stat))

  await send(ws, 'Page.navigate', { url: `${BASE}/#/screen` })
  await sleep(2500)
  const count = () => evaluate(`document.querySelector('.screener .sc-count')?.textContent.trim() ?? document.body.innerText.slice(0, 200)`)
  console.log('不限：', await count())
  const type = (selector, value) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('blur')); return true })()`)
  console.log('输入上限 30：', await type('input[aria-label="ROE(TTM)上限，可直接输入"]', '30'))
  await sleep(1200)
  console.log('ROE ≤ 30：', await count())
  await type('input[aria-label="ROE(TTM)上限，可直接输入"]', '')
  await sleep(800)
  console.log('ROE ≥ 10：', await type('input[aria-label="ROE(TTM)下限，可直接输入"]', '10'))
  await sleep(1200)
  console.log('ROE ≥ 10：', await count())
  console.log('条件行文字：', await evaluate(`[...document.querySelectorAll('.screener .rf')].slice(0, 3).map((e) => e.innerText.replace(/\\n+/g, ' | ')).join(' || ')`))
  ws.close()
} finally {
  chrome.kill()
}
