/**
 * 备用行情来源（腾讯）回退的浏览器检查：
 *   - 快路径：ulist（自选行情）连接被断开时，应用改用腾讯批量行情更新自选，并进入冷却；
 *   - 冷却期内不再请求 ulist，自选行情继续走腾讯；
 *   - 全市场行情：冷却期内点“立即更新全市场行情”，手动重试对东方财富只放行一次，被断开后整轮改用腾讯；
 *   - 腾讯请求失败时保留旧行情并明确提示，不回到东方财富重试。
 *
 * 用法（先启动本地服务，例如 npx vite --port 5181）：
 *   node tools/check_fallback.mjs --base http://localhost:5181
 *   node tools/check_fallback.mjs --base http://localhost:5181 --shot ../docs/dev/checks/B01.png
 *
 * 全部外部请求都在浏览器内拦截，不会访问真实网络：
 *   - clist（全市场）、数据中心（季度财务）→ 返回模拟数据，用于完成首次同步；
 *   - ulist → 一律按“连接被重置”失败；
 *   - stock/get → 一律按“连接被重置”失败并计数（回退到逐只接口的旧逻辑已移除，请求数应始终为 0）；
 *   - 腾讯 qt.gtimg.cn → 按请求的代码返回 GBK 编码的模拟行情（600519 用 2026-12-09 实测值），
 *     最后一个场景改为“连接被重置”。
 * --trace 时打印每次行情 / 财务请求和 store 状态，用于排查同步耗时。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
const opt = (name, def) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : def
}
const BASE = opt('--base', 'http://localhost:5183')
const PORT = Number(opt('--port', '9343'))
const TRACE = args.includes('--trace')
const SHOT = opt('--shot', '')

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
  console.error('找不到 Chrome 或 Edge')
  process.exit(1)
}

/** 全市场模拟数据：300 只，600519 排第一，其余为占位代码 */
const MISSING_CODE = '600003' // 模拟“腾讯没有这只股票”
function fixture(url) {
  const u = new URL(url)
  if (u.pathname.includes('/clist/get')) {
    const all = [{ f2: 1511.5, f3: 0.63, f12: '600519', f13: 1, f14: '贵州茅台', f18: 1502, f20: 1889498339911.5, f115: 23 }, ...Array.from({ length: 299 }, (_, i) => ({ f2: 10, f3: 0, f12: String(600001 + i), f13: 1, f14: `占位${i}`, f18: 10, f20: 1e9, f115: 10 }))]
    const pn = Number(u.searchParams.get('pn')) || 1
    return { rc: 0, data: { total: all.length, diff: all.slice((pn - 1) * 100, pn * 100) } }
  }
  if (u.searchParams.get('reportName') === 'RPT_LICO_FN_CPD') {
    return { success: true, result: { pages: 1, count: 1, data: [{ SECURITY_CODE: '600519', REPORTDATE: '2026-09-30 00:00:00', TOTAL_OPERATE_INCOME: 1e11, PARENT_NETPROFIT: 6.4e10, WEIGHTAVG_ROE: 24, BPS: 200, BASIC_EPS: 51, NOTICE_DATE: '2026-10-25 00:00:00', DATEMMDD: '09-30' }] } }
  }
  return {}
}

/** “贵州茅台”“浦发银行”的 GBK 字节（其余文字只用 ASCII，GBK 与 ASCII 编码相同） */
const GBK_NAME = { '600519': [0xb9, 0xf3, 0xd6, 0xdd, 0xc3, 0xa9, 0xcc, 0xa8], '600000': [0xc6, 0xd6, 0xb7, 0xa2, 0xd2, 0xf8, 0xd0, 0xd0] }

/** 腾讯响应（GBK 编码）：按请求的代码逐只生成一行；600519 用 2026-12-09 10:22 的实测值 */
function tencentBody(url) {
  const codes = new URL(url).pathname.replace(/^\/q=/, '').split(',').map((s) => s.slice(2)).filter((c) => c !== MISSING_CODE)
  const parts = []
  codes.forEach((code, idx) => {
    const moutai = code === '600519'
    const f = new Array(54).fill('')
    f[2] = code
    f[3] = moutai ? '1511.50' : '10.00'
    f[4] = moutai ? '1502.00' : '9.80'
    f[5] = moutai ? '1510.00' : '10.00'
    f[6] = moutai ? '10132' : '100'
    f[30] = moutai ? '20261209102234' : '20261209103000'
    f[31] = moutai ? '14.00' : '0.20'
    f[32] = moutai ? '0.93' : '2.04'
    f[38] = moutai ? '0.08' : '0.50'
    f[39] = moutai ? '23.07' : '12.00'
    f[45] = moutai ? '18951.24' : '501.00'
    f[49] = moutai ? '1.09' : '1.20'
    // 行 = v_sh600519="1~<GBK 名称>~600519~…";
    parts.push(Buffer.from(`v_${code.startsWith('6') ? 'sh' : 'sz'}${code}="1~`, 'latin1'))
    parts.push(GBK_NAME[code] ? Buffer.from(GBK_NAME[code]) : Buffer.from(`name${code}`, 'latin1'))
    parts.push(Buffer.from(`~${f.slice(2).join('~')}~";${idx < codes.length - 1 ? '\n' : ''}`, 'latin1'))
  })
  return Buffer.concat(parts).toString('base64')
}

const profile = mkdtempSync(path.join(tmpdir(), 'stock-fallback-'))
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-extensions', 'about:blank'], { stdio: 'ignore' })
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

const problems = []
const check = (ok, label, detail = '') => {
  console.log(`${ok ? '通过' : '失败'}  ${label}${ok ? '' : `  —— ${detail}`}`)
  if (!ok) problems.push(label)
}

try {
  let wsUrl
  for (let i = 0; i < 40 && !wsUrl; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl
    } catch { /* not ready */ }
    if (!wsUrl) await sleep(250)
  }
  const ws = new WebSocket(wsUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  const counts = { clist: 0, ulist: 0, stock: 0, tencent: 0 }
  const seen = new Set()
  let dropClist = false // 置为 true 后，clist 请求一律按“连接被重置”失败
  let dropTencent = false // 置为 true 后，腾讯请求一律按“连接被重置”失败
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.method !== 'Fetch.requestPaused') return
    const { requestId, request } = msg.params
    const reqUrl = new URL(request.url)
    const p = reqUrl.pathname
    const isEm = /eastmoney\.com/.test(reqUrl.hostname)
    const isTx = reqUrl.hostname === 'qt.gtimg.cn'
    if (TRACE && (isEm || isTx) && /clist|ulist|stock\/get|data\/v1|^\/q=/.test(p)) console.log(`[${new Date().toISOString().slice(11, 19)}] 请求 ${request.method} ${p} ${p.includes('data/v1') ? (reqUrl.searchParams.get('reportName') ?? '') + ' ' + (reqUrl.searchParams.get('filter') ?? '').slice(0, 40) : ''}`)
    const reply = (method, params) => ws.send(JSON.stringify({ id: ++seq, method, params: { requestId, ...params } }))
    // 同一请求可能被暂停两次（重定向等），按 requestId 去重计数
    if (seen.has(requestId)) return
    seen.add(requestId)
    if (isEm && p.includes('/clist/get')) {
      counts.clist += 1
      if (dropClist) {
        reply('Fetch.failRequest', { errorReason: 'ConnectionReset' })
        return
      }
      const body = Buffer.from(JSON.stringify(fixture(request.url))).toString('base64')
      reply('Fetch.fulfillRequest', { responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body })
    } else if (isEm) {
      if (p.includes('/ulist.np/get')) {
        counts.ulist += 1
        reply('Fetch.failRequest', { errorReason: 'ConnectionReset' })
      } else if (p.includes('/stock/get')) {
        // 逐只接口回退已移除：这个分支不应被触发
        counts.stock += 1
        reply('Fetch.failRequest', { errorReason: 'ConnectionReset' })
      } else {
        const body = Buffer.from(JSON.stringify(fixture(request.url))).toString('base64')
        reply('Fetch.fulfillRequest', { responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body })
      }
    } else if (isTx) {
      counts.tencent += 1
      if (dropTencent) {
        reply('Fetch.failRequest', { errorReason: 'ConnectionReset' })
        return
      }
      reply('Fetch.fulfillRequest', { responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=GBK' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: tencentBody(request.url) })
    } else {
      reply('Fetch.continueRequest', {})
    }
  })

  await send(ws, 'Page.enable')
  await send(ws, 'Fetch.enable', { patterns: [{ urlPattern: '*' }] })
  const evaluate = async (expression) => {
    const r = await send(ws, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
    return r.result.value
  }
  const text = () => evaluate('document.body.innerText')
  const store = () => evaluate(`(() => { const m = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia.state.value.market; return { status: m.status, error: m.error, errorKind: m.errorKind, quoteTime: m.quoteTime, quoteSource: m.quoteSource, cooldownUntil: m.cooldownUntil, marketRefreshing: m.marketRefreshing, notice: m.sourceNotice } })()`)
  const waitFor = async (re, ms = 30000) => {
    for (let i = 0; i < ms / 500; i++) {
      const t = await text()
      if (re.test(t)) return t
      await sleep(500)
    }
    return text()
  }
  const waitMarketIdle = async (ms = 30000) => {
    await sleep(600)
    for (let i = 0; i < ms / 300; i++) {
      if (!(await store()).marketRefreshing) return
      await sleep(300)
    }
  }
  const go = async (hash, waitMs = 900) => {
    await evaluate(`location.hash = ${JSON.stringify(hash)}`)
    await sleep(waitMs)
  }
  const click = async (label, waitMs = 600) => {
    const ok = await evaluate(`(() => { const el = [...document.querySelectorAll('button')].find((e) => e.textContent.includes(${JSON.stringify(label)})); if (!el) return false; el.click(); return true })()`)
    if (!ok) problems.push(`找不到按钮：${label}`)
    await sleep(waitMs)
  }
  try {
    await send(ws, 'Storage.clearDataForOrigin', { origin: new URL(BASE).origin, storageTypes: 'all' })
  } catch { /* ignore */ }
  await send(ws, 'Page.navigate', { url: `${BASE}/` })

  if (TRACE) {
    for (let i = 0; i < 24; i++) {
      await sleep(2500)
      console.log(`[${new Date().toISOString().slice(11, 19)}] ${JSON.stringify(await store())}`)
    }
  }

  /* 1. 首次同步（东方财富正常） */
  let t = await waitFor(/行情更新于/)
  check(/行情更新于 \d{2}:\d{2} · 东方财富/.test(t), '首次同步完成（东方财富模拟全市场行情），主页显示来源与更新时间', t.slice(0, 100).replace(/\n/g, ' | '))
  check((await store()).quoteSource === 'eastmoney', '行情来源为东方财富')
  check(counts.ulist === 0 && counts.tencent === 0, '首次同步没有请求快路径与腾讯')

  /* 2. 快路径：ulist 被断开 → 腾讯 */
  await go('#/stock/600519', 1500)
  const added = await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((e) => e.textContent.trim() === '加入自选'); if (!b) return false; b.click(); return true })()`)
  check(added, '个股详情页点击“加入自选”')
  await sleep(600)
  await go('#/', 500)
  t = await waitFor(/期间行情改用腾讯备用来源/)
  check(/东方财富暂时限制访问，全市场行情将于 \d{2}:\d{2} 后自动重试；期间行情改用腾讯备用来源/.test(t), '主页提示：东方财富暂时限制访问，期间行情改用腾讯备用来源', t.slice(0, 160).replace(/\n/g, ' | '))
  check(!/行情更新失败|更新失败/.test(t), '没有出现“行情更新失败”的错误提示')
  check(/1,?511\.50/.test(t), '主页自选预览显示腾讯行情的现价 1511.50（模拟响应）', t.slice(0, 200).replace(/\n/g, ' | '))
  check(/行情更新于 \d{2}:\d{2} · 腾讯/.test(t), '主页行情来源显示为腾讯')
  // 加入自选后个股详情页刷新一次、返回主页再刷新一次：共 2 次腾讯请求
  // 加入自选后个股详情页刷新一次、返回主页再刷新一次，共 2 次（页面另有 30 秒一次的定时刷新，次数可能更多）
  check(counts.ulist === 1 && counts.tencent >= 2 && counts.stock === 0, `请求次数：ulist ${counts.ulist} 次，腾讯 ${counts.tencent} 次（加入自选后 1 次，主页 1 次），stock/get ${counts.stock} 次`)
  const cooling = await evaluate("document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('market').coolingDown")
  check(cooling === true, '已进入冷却')

  /* 3. 冷却期内再次进入主页：不请求 ulist，只请求腾讯 */
  await go('#/watchlist', 800)
  await go('#/', 500)
  await waitFor(/腾讯备用来源|行情更新于/)
  await sleep(1500)
  t = await text()
  // 页面有 30 秒一次的定时刷新，腾讯次数可能多于页面触发的次数，这里只要求 ulist 不增加、腾讯有新增
  check(counts.ulist === 1, `冷却期内再次刷新：ulist 仍为 ${counts.ulist} 次（没有新增）`)
  check(counts.tencent > 2, `冷却期内自选行情继续走腾讯：腾讯共 ${counts.tencent} 次（进入自选页、主页后有新增）`)
  check(/自选/.test(t) && !/NaN|undefined|\[object/.test(t), '页面无 NaN / undefined')

  /* 4. 冷却期内点“立即更新全市场行情”：对东方财富手动重试只放行一次，被断开后整轮改用腾讯 */
  const c4 = { ...counts }
  dropClist = true
  await go('#/settings', 800)
  await click('立即更新全市场行情', 300)
  await waitMarketIdle()
  await sleep(800)
  t = await text()
  check(counts.clist === c4.clist + 1, `点“立即更新全市场行情”：放行一次手动重试，第 1 页被断开后立即停止 clist（新增 ${counts.clist - c4.clist} 次）`)
  check(counts.tencent >= c4.tencent + 1, `被断开后整轮改用腾讯取得全市场行情（300 只 1 批，腾讯新增 ${counts.tencent - c4.tencent} 次）`)
  let st = await store()
  check(st.status === 'ready' && st.error === null && st.quoteSource === 'tencent', '更新成功：没有错误提示，行情来源为腾讯', JSON.stringify(st))
  check(/腾讯/.test(t) && /已设置止盈止损|自选/.test(await (async () => { await go('#/', 600); return text() })()), '主页行情来源显示为腾讯')

  const action = await evaluate(`[...document.querySelectorAll('.notice__action')].map((b) => b.textContent.trim()).join(',')`)
  check(action === '', `本次冷却期已手动重试过：提示条不再显示“立即重试”按钮（实际：“${action}”）`)

  /* 5. 再次点击：不再请求东方财富，仍用腾讯完成更新 */
  const c5 = { ...counts }
  await go('#/settings', 800)
  await click('立即更新全市场行情', 300)
  await waitMarketIdle()
  check(counts.clist === c5.clist && counts.tencent >= c5.tencent + 1, `再次点击“立即更新”不再请求东方财富，改用腾讯（clist 没有新增，腾讯新增 ${counts.tencent - c5.tencent} 次）`)

  /* 6. 腾讯请求失败：保留旧行情并明确提示 */
  const before = await store()
  dropTencent = true
  await go('#/settings', 800)
  await click('立即更新全市场行情', 300)
  await waitMarketIdle()
  await sleep(800)
  t = await text()
  st = await store()
  check(/腾讯备用行情更新失败，全市场行情暂未更新/.test(t), '页面提示“腾讯备用行情更新失败，全市场行情暂未更新”', t.slice(0, 160).replace(/\n/g, ' | '))
  check(st.quoteTime === before.quoteTime && st.errorKind === 'source', '旧行情保留（更新时间不变），错误归类为数据源异常', JSON.stringify(st))
  check(counts.clist === c5.clist && counts.ulist === 1, `腾讯失败后没有回到东方财富重试（clist 没有新增，ulist 仍为 ${counts.ulist} 次）`)

  /* 7. 筛选页：60 日涨幅置灰并说明；来源与更新时间 */
  await go('#/screen', 1500)
  t = await text()
  const chgDisabled = await evaluate(`(() => { const el = [...document.querySelectorAll('.rf')].find((e) => e.textContent.includes('60 日涨幅')); return el ? el.classList.contains('rf--disabled') && !!el.querySelector('.rf__range[disabled]') : null })()`)
  check(chgDisabled === true, '筛选页：腾讯行情没有 60 日涨幅时，该条件置灰')
  check(/备用行情来源暂不提供该数据/.test(t), '筛选页：60 日涨幅条件旁说明“备用行情来源暂不提供该数据”')
  check(/行情来源：腾讯 · 更新于 \d{2}:\d{2}/.test(t), '筛选页显示行情来源（腾讯）与更新时间', t.slice(0, 200).replace(/\n/g, ' | '))
  if (SHOT) {
    const { data } = await send(ws, 'Page.captureScreenshot', { format: 'png' })
    writeFileSync(SHOT, Buffer.from(data, 'base64'))
    console.log(`截图：${SHOT}`)
  }
  ws.close()
} finally {
  chrome.kill()
}

console.log(problems.length ? `\n发现 ${problems.length} 个问题。` : '\n全部检查通过。')
process.exit(problems.length ? 1 : 0)
