/**
 * 无头浏览器界面检查（零依赖：Node 22+ 自带 WebSocket，通过 Chrome DevTools Protocol 驱动本机 Chrome/Edge）
 *
 * 用法（先在另一个终端启动开发服务 `npm run dev:local`，默认 http://localhost:5173）：
 *   node tools/ui_check.mjs                 # 检查全部页面并把截图写到 ../docs/dev/screenshots/
 *   node tools/ui_check.mjs --base http://localhost:5173 --out ../docs/dev/screenshots
 *   node tools/ui_check.mjs --real          # 不拦截接口，直接请求东方财富（需要网络可用）
 *
 * 默认用 FIXTURE 模式：所有发往 eastmoney.com 的请求都在浏览器内部被拦截并返回一份模拟数据
 * （约 240 只股票、8 个季度财务、部分分红），用于在没有网络或接口变动时检查页面是否正常。
 * 本地静态数据包（public/data/ 下的股票清单、申万行业、交易日历、分红汇总）按真实文件读取，
 * 所以检查时这些数据视为“已就绪”。东方财富在 FIXTURE 模式下请求成功，不会触发腾讯备用行情；
 * 备用行情的回退与冷却用 tools/check_fallback.mjs 检查，真实网络下的跨域可用性用 tools/check_tencent.mjs 检查。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const opt = (name, def) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : def
}
const BASE = opt('--base', 'http://localhost:5173')
const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.resolve(opt('--out', path.join(HERE, '..', '..', 'docs', 'dev', 'screenshots')))
const REAL = args.includes('--real')
const CHROME = opt('--chrome', findChrome())
const PORT = Number(opt('--port', '9337'))
const PROFILE = path.join(tmpdir(), 'stock-screener-ui-check-profile')

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean)
  return candidates.find((p) => existsSync(p)) ?? ''
}

/* ------------------------------------------------------------------ */
/* 模拟数据（仅用于界面检查，不代表真实行情）                              */
/* ------------------------------------------------------------------ */

const INDUSTRIES = ['白酒', '银行', '半导体', '医疗器械', '汽车整车', '电力', '煤炭行业', '软件服务', '化学制药', '房地产开发']
const REGIONS = ['贵州', '北京', '上海', '广东', '江苏', '浙江', '山东', '四川']
const CONCEPTS = ['新能源', '人工智能', '芯片', '消费', '高股息', '国企改革', '机器人', '创新药']
const SURNAMES = '赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜'

function buildStocks(n = 240) {
  const list = []
  for (let i = 0; i < n; i++) {
    const sh = i % 3 === 0
    const code = sh ? String(600000 + i) : String(1 + i).padStart(6, '0')
    const name = `${SURNAMES[i % SURNAMES.length]}${['科技', '药业', '银行', '能源', '电子', '传媒', '重工'][i % 7]}`
    const isSt = i % 37 === 5
    const price = i % 29 === 7 ? '-' : (5 + ((i * 7) % 40000) / 100).toFixed(2)
    const prev = (Number(price || 10) * (1 - ((i % 11) - 5) / 100)).toFixed(2)
    list.push({
      f2: price,
      f3: price === '-' ? '-' : (((i * 13) % 90) / 10 - 4.5).toFixed(2),
      f8: ((i * 3) % 250) / 10,
      f10: ((i * 7) % 300) / 100,
      f12: code,
      f13: sh ? 1 : 0,
      f14: isSt ? `*ST${name.slice(0, 2)}` : name,
      f18: prev,
      f20: (50 + ((i * 977) % 500000)) * 1e8,
      f24: (((i * 17) % 120) - 40).toFixed(2),
      f26: i % 23 === 3 ? '2026-08-01' : `20${String(5 + (i % 20)).padStart(2, '0')}-0${(i % 9) + 1}-15`,
      f100: INDUSTRIES[i % INDUSTRIES.length],
      f102: `${REGIONS[i % REGIONS.length]}板块`,
      f103: `${CONCEPTS[i % CONCEPTS.length]},${CONCEPTS[(i + 3) % CONCEPTS.length]}`,
      f115: (((i * 31) % 300) / 10 - 20).toFixed(2),
    })
  }
  return list
}
const STOCKS = buildStocks()
const QUARTERS = ['2026-09-30', '2026-06-30', '2026-03-31', '2025-12-31', '2025-09-30', '2025-06-30', '2025-03-31', '2024-12-31']

function fixtureFor(url) {
  const u = new URL(url)
  const report = u.searchParams.get('reportName')
  if (u.pathname.includes('/clist/get')) {
    const pn = Number(u.searchParams.get('pn')) || 1
    const pz = Number(u.searchParams.get('pz')) || 100
    const start = (pn - 1) * pz
    return { data: { total: STOCKS.length, diff: STOCKS.slice(start, start + pz) } }
  }
  if (u.pathname.includes('/ulist.np/get')) {
    const secids = (u.searchParams.get('secids') ?? '').split(',').filter(Boolean)
    const diff = []
    for (const s of secids) {
      const code = s.split('.')[1]
      const base = STOCKS.find((x) => x.f12 === code) ?? STOCKS[0]
      diff.push({ f2: base.f2, f3: base.f3, f12: code, f18: base.f18, f115: base.f115, f20: base.f20 })
    }
    return { data: { diff } }
  }
  if (report === 'RPT_LICO_FN_CPD') {
    const filter = u.searchParams.get('filter') ?? ''
    const m = /REPORTDATE='(\d{4}-\d{2}-\d{2})'/.exec(filter)
    const rd = m ? m[1] : QUARTERS[0]
    const idx = QUARTERS.indexOf(rd)
    const growth = 1 + (QUARTERS.length - idx) * 0.04
    const data = STOCKS.map((s, i) => ({
      SECURITY_CODE: s.f12,
      REPORTDATE: `${rd} 00:00:00`,
      TOTAL_OPERATE_INCOME: (2e9 + i * 1e8) * growth,
      PARENT_NETPROFIT: (i % 11 === 4 ? -1 : 1) * (2e8 + i * 1e7) * growth,
      WEIGHTAVG_ROE: (i % 11 === 4 ? -3 : 4 + (i % 9)) * (idx >= 6 ? 0.3 : 1),
      BPS: (() => {
        // 让 ROE(TTM) 落在约 3% ~ 35%：净资产 = 净利润 TTM ÷ 目标 ROE，再除以总股本得到每股净资产
        const np = (i % 11 === 4 ? -1 : 1) * (2e8 + i * 1e7)
        const target = ((i % 11 === 4 ? -1 : 1) * (3 + (i % 17) * 2)) / 100
        const shares = s.f20 / (s.f2 === '-' ? 10 : Number(s.f2))
        return Math.max(0.01, (np * 1.36) / (target * shares))
      })(),
      BASIC_EPS: 0.4 + (i % 7) / 10,
      NOTICE_DATE: `${rd} 00:00:00`,
      DATEMMDD: rd.slice(5),
    }))
    const pageSize = Number(u.searchParams.get('pageSize')) || 500
    const page = Number(u.searchParams.get('pageIndex')) || 1
    return { result: { pages: Math.ceil(data.length / pageSize), count: data.length, data: data.slice((page - 1) * pageSize, page * pageSize) } }
  }
  if (report === 'RPT_F10_FINANCE_GBALANCE' || report === 'RPT_F10_FINANCE_GINCOME' || report === 'RPT_F10_FINANCE_GCASHFLOW') {
    // 三大报表模拟数据：每个报告期返回全部股票；金额随报告期递增，方便核对 TTM
    const filter = u.searchParams.get('filter') ?? ''
    const m = /REPORT_DATE='(\d{4}-\d{2}-\d{2})'/.exec(filter)
    const rd = m ? m[1] : QUARTERS[0]
    const idx = QUARTERS.indexOf(rd)
    const g = 1 + (QUARTERS.length - idx) * 0.1
    const mk = Number(rd.slice(5, 7))
    const cum = mk / 12 // 年初至今累计比例
    const data = STOCKS.map((s, i) => {
      const base = { SECURITY_CODE: s.f12, SECUCODE: `${s.f12}.${s.f12.startsWith('6') ? 'SH' : 'SZ'}`, REPORT_DATE: `${rd} 00:00:00`, NOTICE_DATE: `${rd} 00:00:00` }
      if (report === 'RPT_F10_FINANCE_GBALANCE')
        return { ...base, MONETARYFUNDS: (5e9 + i * 1e8) * g, NOTE_ACCOUNTS_RECE: (1e9 + i * 1e7) * g, INVENTORY: 5e8 + i * 1e7, CONTRACT_LIAB: 3e8, FIXED_ASSET: 4e9, CIP: 1e8, GOODWILL: i % 5 === 0 ? 1e9 : 0, TOTAL_PARENT_EQUITY: (2e10 + i * 1e8) * g, TOTAL_ASSETS: (5e10 + i * 2e8) * g, TOTAL_LIABILITIES: (1e10 + (i % 30) * 0.7e9 + i * 1e8) * g, TOTAL_CURRENT_ASSETS: 2.5e10, TOTAL_CURRENT_LIAB: 1.5e10, SHORT_LOAN: 5e9, NONCURRENT_LIAB_1YEAR: 1e9, LONG_LOAN: 3e9, BONDS_PAYABLE: 0, LEASE_LIAB: 1e8 }
      if (report === 'RPT_F10_FINANCE_GINCOME')
        return { ...base, TOTAL_OPERATE_INCOME: (3e10 + i * 1e9) * g * cum, OPERATE_COST: (1.8e10 + i * 5e8) * g * cum, NETPROFIT: (4e9 + i * 1e8) * g * cum, PARENT_NETPROFIT: (4e9 + i * 1e8) * g * cum, DEDUCT_PARENT_NETPROFIT: 3.5e9 * g * cum, OPERATE_PROFIT: 5e9 * g * cum, BASIC_EPS: 1 * g * cum, RESEARCH_EXPENSE: 1e9 * cum, SALE_EXPENSE: 5e8 * cum, MANAGE_EXPENSE: 8e8 * cum, FINANCE_EXPENSE: 2e8 * cum, CREDIT_IMPAIRMENT_INCOME: -1e8 * cum, ASSET_IMPAIRMENT_INCOME: -5e7 * cum }
      return { ...base, SALES_SERVICES: 3.2e10 * g * cum, NETCASH_OPERATE: (3e9 + i * 1e8) * g * cum, CONSTRUCT_LONG_ASSET: 2e9 * cum, NETCASH_INVEST: -2.5e9 * cum, RECEIVE_LOAN_CASH: 4e9 * cum, PAY_DEBT_CASH: 3e9 * cum, ASSIGN_DIVIDEND_PORFIT: 1e9 * cum, NETCASH_FINANCE: 1e9 * cum, CCE_ADD: 1e8 * cum, END_CCE: (4.5e9 + i * 1e8) * g }
    })
    const pageSize = Number(u.searchParams.get('pageSize')) || 500
    const page = Number(u.searchParams.get('pageIndex')) || 1
    return { result: { pages: Math.ceil(data.length / pageSize), count: data.length, data: data.slice((page - 1) * pageSize, page * pageSize) } }
  }
  if (report === 'RPT_SHAREBONUS_DET') {
    const m = /SECURITY_CODE="(\d{6})"/.exec(u.searchParams.get('filter') ?? '')
    const code = m ? m[1] : ''
    const i = STOCKS.findIndex((s) => s.f12 === code)
    const rows = i % 3 === 0 ? [
      { REPORT_DATE: '2025-12-31 00:00:00', ASSIGN_PROGRESS: '实施分配', PRETAX_BONUS_RMB: 5, EX_DIVIDEND_DATE: '2026-06-26 00:00:00', TOTAL_SHARES: 1e9, IMPL_PLAN_PROFILE: '10派5.00元(含税)' },
      { REPORT_DATE: '2026-09-30 00:00:00', ASSIGN_PROGRESS: '董事会决议通过', PRETAX_BONUS_RMB: 2, EX_DIVIDEND_DATE: null, TOTAL_SHARES: 1e9, IMPL_PLAN_PROFILE: '10派2.00元(含税)' },
    ] : []
    return { result: { pages: 1, count: rows.length, data: rows } }
  }
  if (report === 'RPT_VALUEANALYSIS_DET') {
    return { result: { pages: 1, count: 0, data: [] } }
  }
  return {}
}

/* ------------------------------------------------------------------ */
/* CDP 最小客户端                                                        */
/* ------------------------------------------------------------------ */

class Cdp {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.listeners = new Map()
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        msg.error ? reject(new Error(`${msg.error.message} (${msg.error.data ?? ''})`)) : resolve(msg.result)
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params, msg.sessionId)
      }
    })
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id
    this.ws.send(JSON.stringify({ id, method, params, sessionId }))
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }))
  }
  on(method, fn) {
    this.listeners.set(method, [...(this.listeners.get(method) ?? []), fn])
  }
  waitEvent(method, sessionId, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`等待事件超时：${method}`)), timeoutMs)
      const fn = (params, sid) => {
        if (sid !== sessionId) return
        clearTimeout(timer)
        this.listeners.set(method, (this.listeners.get(method) ?? []).filter((x) => x !== fn))
        resolve(params)
      }
      this.on(method, fn)
    })
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  if (!CHROME) {
    console.error('找不到 Chrome/Edge，可用 --chrome 指定浏览器路径。')
    process.exit(2)
  }
  mkdirSync(OUT, { recursive: true })
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${PROFILE}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--window-size=390,844',
      'about:blank',
    ],
    { stdio: 'ignore' },
  )
  const shutdown = () => {
    try {
      chrome.kill()
    } catch {
      /* ignore */
    }
  }
  process.on('exit', shutdown)
  process.on('SIGINT', () => process.exit(130))

  let version
  for (let i = 0; i < 40 && !version; i++) {
    try {
      version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()
    } catch {
      await sleep(250)
    }
  }
  if (!version) {
    console.error('无法连接到浏览器调试端口。')
    process.exit(2)
  }
  const ws = new WebSocket(version.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  const cdp = new Cdp(ws)
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
  const send = (method, params) => cdp.send(method, params, sessionId)

  const problems = []
  const logs = []
  send('Runtime.enable').catch(() => undefined)
  send('Log.enable').catch(() => undefined)
  send('Page.enable').catch(() => undefined)
  cdp.on('Runtime.exceptionThrown', (p, sid) => {
    if (sid !== sessionId) return
    const text = p?.exceptionDetails?.exception?.description ?? p?.exceptionDetails?.text ?? '未知异常'
    logs.push(`[异常] ${text}`)
    problems.push(`页面脚本异常：${text.split('\n')[0]}`)
  })
  cdp.on('Runtime.consoleAPICalled', (p, sid) => {
    if (sid !== sessionId || p.type !== 'error') return
    const text = (p.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ')
    logs.push(`[console.error] ${text}`)
    if (!/favicon|Failed to load resource/.test(text)) problems.push(`控制台报错：${text}`)
  })

  if (!REAL) {
    await send('Fetch.enable', { patterns: [{ urlPattern: '*eastmoney*', requestStage: 'Request' }, { urlPattern: '*gtimg*', requestStage: 'Request' }] })
    cdp.on('Fetch.requestPaused', async (p, sid) => {
      if (sid !== sessionId) return
      if (new URL(p.request.url).hostname === 'qt.gtimg.cn') {
        // 腾讯是备用行情来源：模拟数据下东方财富请求成功，不应触发；万一触发也不发到真实网络
        problems.push('模拟数据下不应请求腾讯备用行情')
        cdp.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'ConnectionReset' }, sessionId).catch(() => undefined)
        return
      }
      if (!/eastmoney\.com/.test(p.request.url)) {
        // 拦截范围之外的请求（本地文件等）原样放行
        cdp.send('Fetch.continueRequest', { requestId: p.requestId }, sessionId).catch(() => undefined)
        return
      }
      try {
        const body = JSON.stringify(fixtureFor(p.request.url))
        await cdp.send(
          'Fetch.fulfillRequest',
          { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: Buffer.from(body).toString('base64') },
          sessionId,
        )
      } catch {
        /* 目标已关闭 */
      }
    })
  }

  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' })

  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }
  const shot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    const file = path.join(OUT, `${name}.png`)
    writeFileSync(file, Buffer.from(data, 'base64'))
    return file
  }
  const go = async (hash, waitMs = 900) => {
    await evaluate(`location.hash = ${JSON.stringify(hash)}`)
    await sleep(waitMs)
  }
  const text = () => evaluate('document.body.innerText')
  const has = (t, s) => (t.includes(s) ? '' : `缺少文案「${s}」`)
  const click = async (selector, waitMs = 600) => {
    const ok = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true })()`)
    if (!ok) problems.push(`找不到可点击元素：${selector}`)
    await sleep(waitMs)
  }
  const clickText = async (tag, label, waitMs = 700) => {
    const ok = await evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(tag)})].find((e) => e.textContent.trim().includes(${JSON.stringify(label)})); if (!el) return false; el.click(); return true })()`)
    if (!ok) problems.push(`找不到按钮：${label}`)
    await sleep(waitMs)
  }
  const type = async (selector, value, blur = true) => {
    await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); ${blur ? "el.dispatchEvent(new Event('blur'));" : ''} return true })()`)
    await sleep(400)
  }

  const checkPage = async (name, hash, expectations, waitMs) => {
    await go(hash, waitMs)
    const t = await text()
    for (const s of expectations) problems.push(has(t, s))
    const file = await shot(name)
    console.log(`✓ ${name}：${file}`)
    return t
  }

  /* ---------------- 首次打开（模拟数据） ---------------- */
  // 每次检查都从“全新安装”开始：清空本站点的 IndexedDB 等本地数据（仅限测试浏览器专用的配置目录）
  try {
    await send('Storage.clearDataForOrigin', { origin: new URL(BASE).origin, storageTypes: 'all' })
  } catch {
    /* 首次运行时站点尚无存储 */
  }
  await send('Page.navigate', { url: `${BASE}/` })
  await sleep(2500)
  // 首次同步是串行分页（页间 600–900 毫秒），比固定等待时间长：等到主页出现行情更新时间（同步完成）
  // 或出现启动页错误提示为止。页面文字从一开始就渲染在文档里，不能用“开始筛选”判断同步完成。
  let t = await text()
  for (let i = 0; i < 60 && !/行情更新于|数据源|网络不可用/.test(t); i++) {
    await sleep(700)
    t = await text()
  }
  problems.push(has(t, '开始筛选'))
  await shot('00-首次打开后主页')
  if (args.includes('--debug')) {
    const info = await evaluate(`(() => {
      const main = document.querySelector('main')
      const cs = main ? getComputedStyle(main) : null
      const boot = document.querySelector('.boot')
      return {
        sheets: document.styleSheets.length,
        rules: (() => { try { return [...document.styleSheets].reduce((n, s) => n + s.cssRules.length, 0) } catch { return -1 } })(),
        bodyBg: getComputedStyle(document.body).backgroundColor,
        bodyColor: getComputedStyle(document.body).color,
        bodyChildren: [...document.body.children].map((c) => c.tagName + '.' + c.className + ' ' + JSON.stringify(c.getBoundingClientRect().toJSON())),
        mainRect: main ? main.getBoundingClientRect().toJSON() : null,
        mainStyle: cs ? { color: cs.color, opacity: cs.opacity, visibility: cs.visibility, display: cs.display, fontSize: cs.fontSize, background: cs.backgroundColor } : null,
        boot: boot ? { display: getComputedStyle(boot).display, bg: getComputedStyle(boot).backgroundColor, text: boot.innerText.slice(0, 80) } : null,
        bgBase: getComputedStyle(document.documentElement).getPropertyValue('--bg-base'),
        htmlBg: getComputedStyle(document.documentElement).backgroundColor,
        vw: innerWidth, vh: innerHeight, scrollH: document.documentElement.scrollHeight,
      }
    })()`)
    console.log(JSON.stringify(info, null, 2))
    console.log('LOGS:', logs.join(' | ') || '(无)')
    console.log('STORE:', JSON.stringify(await evaluate(`(() => { const m = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia.state.value.market; return { status: m.status, quoteTime: m.quoteTime, error: m.error, errorKind: m.errorKind, coolingDown: m.coolingDown } })()`)))
    console.log('HTML:', await evaluate('document.documentElement.outerHTML.slice(0, 1500)'))
  }
  console.log(`✓ 00-首次打开后主页（已同步 ${STOCKS.length} 只模拟股票）`)

  // 主页右上角的“刷新”：点击后按钮进入刷新中状态，完成后提示行情已更新，行情时间不早于点击前
  {
    const quoteTimeBefore = await evaluate(`document.querySelector('#app').__vue_app__.config.globalProperties.$pinia.state.value.market.quoteTime`)
    const clicked = await evaluate(`(() => { const b = document.querySelector('.home-refresh'); if (!b) return false; b.click(); return true })()`)
    if (!clicked) problems.push('主页缺少“刷新”按钮')
    await sleep(300)
    if (!(await text()).includes('刷新中')) problems.push('点击“刷新”后按钮没有进入刷新中状态')
    let updated = false
    for (let i = 0; i < 40 && !updated; i++) {
      await sleep(300)
      updated = (await text()).includes('行情已更新')
    }
    if (!updated) problems.push('点击“刷新”后没有提示“行情已更新”')
    const quoteTimeAfter = await evaluate(`document.querySelector('#app').__vue_app__.config.globalProperties.$pinia.state.value.market.quoteTime`)
    if (!(quoteTimeAfter >= quoteTimeBefore)) problems.push('点击“刷新”后行情时间没有更新')
    if (!(await text()).includes('刷新')) problems.push('刷新完成后按钮没有恢复')
    console.log('✓ 00b-主页刷新按钮')
  }

  await checkPage('01-主页', '#/', ['提醒', '持仓', '筛选', '自选', '行情更新于'], 600)

  await checkPage('02-筛选器', '#/screen', ['筛选条件', '行情估值', 'PE(TTM)', '申万行业', '排除停牌股', '查看结果'], 1200)
  // 静态数据包（分红汇总、申万行业映射）已随应用存在：股息支付率与申万行业条件可用，不显示“数据准备中 / 尚未生成”的提示
  const payDisabled = await evaluate(`(() => { const el = [...document.querySelectorAll('.rf')].find((e) => e.textContent.includes('股息支付率')); return el ? el.classList.contains('rf--disabled') : null })()`)
  if (payDisabled !== false) problems.push('分红汇总已就绪时，股息支付率条件不应显示为禁用')
  const swDisabled = await evaluate(`[...document.querySelectorAll('*')].some((e) => e.textContent.trim() === '申万行业映射尚未生成：请在电脑上运行静态数据脚本，该条件暂不可用')`)
  if (swDisabled) problems.push('申万行业映射已就绪时不应显示“尚未生成”的提示')

  // 滚到底后，最后一项（默认排除的开关）必须完整露在底部操作栏上方，不被操作栏与标签栏盖住
  const coveredBy = await evaluate(`(() => {
    window.scrollTo(0, document.documentElement.scrollHeight)
    return new Promise((resolve) => setTimeout(() => {
      const last = [...document.querySelectorAll('.screener .toggle-row')].pop()
      const bar = document.querySelector('.screener .bottom-bar')
      if (!last || !bar) return resolve(null)
      resolve(Math.round(last.getBoundingClientRect().bottom - bar.getBoundingClientRect().top))
    }, 400))
  })()`)
  if (coveredBy === null) problems.push('筛选页找不到默认排除开关或底部操作栏')
  else if (coveredBy > -8) problems.push(`筛选页滚到底后最后一项被底部操作栏遮挡（露出不足 ${coveredBy}px）`)
  await shot('02b-筛选器-滚到底')

  // 四个财务报表模块可点选：切换后显示对应的指标，数据已同步时条件可用（置灰时算失败）
  const MODULES = [
    ['资产负债表', ['有息负债', '净债务', '货币资金', '受限货币资金', '资产负债率', '应收票据及应收账款', '存货', '归母所有者权益', '商誉', '流动比率', '速动比率', '合同负债', '固定资产及在建工程']],
    ['利润表', ['归母净利润', '营业收入', '扣非归母净利润', '毛利率', '销售净利率', '期间费用率', '基本每股收益', '营业利润', '研发费用', '信用及资产减值损失']],
    ['现金流量表', ['经营活动现金流量净额', '净现比', '自由现金流', '购建长期资产支付的现金', '销售商品收到的现金', '投资活动现金流量净额', '筹资活动现金流量净额', '分配股利及偿付利息支付的现金', '现金及现金等价物净增加额', '取得借款收到的现金', '偿还债务支付的现金']],
    ['关键指标', ['ROE(TTM)', 'ROA(TTM)', '基本每股收益', '每股净资产', '毛利率', '资产负债率', '每股经营现金流', '销售净利率', '总市值', 'PE(TTM)', '市净率', '市现率']],
  ]
  let finShot = false
  for (const [tab, labels] of MODULES) {
    await clickText('.sc-tab', tab, 500)
    const info = await evaluate(`(() => {
      const labels = [...document.querySelectorAll('.screener .rf .rf__label')].map((e) => e.textContent.trim())
      const disabled = [...document.querySelectorAll('.screener .rf')].filter((e) => e.classList.contains('rf--disabled')).map((e) => e.querySelector('.rf__label').textContent.trim())
      const tabs = [...document.querySelectorAll('.sc-tab')].map((e) => ({ text: e.textContent.trim(), left: Math.round(e.getBoundingClientRect().left), right: Math.round(e.getBoundingClientRect().right) }))
      return { labels, disabled, tabs, vw: innerWidth, note: document.querySelector('.sc-module-note')?.textContent.trim() ?? '' }
    })()`)
    const order = labels.map((l) => info.labels.findIndex((x) => x.startsWith(l)))
    if (order.some((i) => i < 0)) problems.push(`${tab}：缺少指标 ${labels.filter((_, k) => order[k] < 0).join('、')}`)
    else if (order.some((v, k) => k > 0 && v <= order[k - 1])) problems.push(`${tab}：指标顺序与官方报表顺序不一致`)
    if (info.disabled.length) problems.push(`${tab}：报表已同步时以下条件不应置灰：${info.disabled.join('、')}`)
    if (info.tabs.some((tb) => tb.left < 0 || tb.right > info.vw)) problems.push('筛选条件分类标签超出屏幕宽度')
    if (!/报告期 \d{4}-\d{2}-\d{2}/.test(info.note)) problems.push(`${tab}：未显示报告期说明`)
    if (!finShot) {
      await evaluate('window.scrollTo(0, 0)')
      await sleep(300)
      await shot('02c-筛选器-资产负债表')
      finShot = true
    }
  }
  console.log('✓ 02c-筛选器-四个报表模块可点选')

  // 资产负债率 ≤ 50 的条件生效：结果数量减少
  const beforeCount = await evaluate(`document.querySelector('.screener .sc-count')?.textContent.trim()`)
  await clickText('.sc-tab', '资产负债表', 400)
  await type('input[aria-label="资产负债率上限，可直接输入"]', '50')
  await sleep(600)
  const afterCount = await evaluate(`document.querySelector('.screener .sc-count')?.textContent.trim()`)
  const chip = await evaluate(`[...document.querySelectorAll('.screener .chip')].map((e) => e.textContent.trim()).join('|')`)
  if (beforeCount === afterCount) problems.push(`资产负债率条件未生效（条件前后数量相同：${afterCount}）`)
  if (!chip.includes('资产负债率')) problems.push('资产负债率条件未显示在已生效条件中')
  await clickText('.screener .chip', '资产负债率', 400)

  // ROE 条件：只设上限或只设下限都应有结果（不能变成 0）
  await clickText('.sc-tab', '行情估值', 400)
  const roeBase = await evaluate(`document.querySelector('.screener .sc-count')?.textContent.trim()`)
  await type('input[aria-label="ROE(TTM)上限，可直接输入"]', '30')
  await sleep(600)
  const roeHi = await evaluate(`document.querySelector('.screener .sc-count')?.textContent.trim()`)
  await clickText('.screener .chip', 'ROE', 400)
  await type('input[aria-label="ROE(TTM)下限，可直接输入"]', '10')
  await sleep(600)
  const roeLo = await evaluate(`document.querySelector('.screener .sc-count')?.textContent.trim()`)
  console.log('ROE 条件结果数量：不限', roeBase, '/ ≤30', roeHi, '/ ≥10', roeLo)
  const nOf = (t) => Number((t ?? '').replace(/\D/g, ''))
  if (nOf(roeHi) === 0 || nOf(roeHi) >= nOf(roeBase)) problems.push(`ROE 上限条件未生效（不限 ${roeBase}，≤30 为 ${roeHi}）`)
  if (nOf(roeLo) === 0 || nOf(roeLo) >= nOf(roeBase)) problems.push(`ROE 下限条件未生效（不限 ${roeBase}，≥10 为 ${roeLo}）`)
  await clickText('.screener .chip', 'ROE', 400)

  // 设置一个 PE 条件并查看结果
  await type('input[aria-label="PE(TTM)上限，可直接输入"]', '30')
  await clickText('button', '查看结果', 1000)
  t = await text()
  problems.push(has(t, '筛选结果'), has(t, '共 '))
  // 结果行的现价：模拟数据的价格都带小数（例如 3.25），显示成 0.00 说明单位换算错了
  const rowPrices = await evaluate(`[...document.querySelectorAll('.rrow .rrow__line > .num')].slice(0, 20).map((e) => e.textContent.trim())`)
  if (!rowPrices.length || rowPrices.some((p) => p === '0.00')) problems.push(`结果行的现价显示不对：${rowPrices.slice(0, 5).join(' / ')}`)
  await shot('03-筛选结果-PE不超过30')
  console.log('✓ 03-筛选结果-PE不超过30')

  // 打开第一只股票详情
  await click('.rrow', 1500)
  t = await text()
  problems.push(has(t, '指标'), has(t, '归属'), has(t, '加入自选'))
  await shot('04-个股详情')
  console.log('✓ 04-个股详情')

  // 加入自选 → 设置止盈止损（价格区间）
  await clickText('button', '加入自选', 600)
  await clickText('button', '设置止盈止损', 900)
  t = await text()
  problems.push(has(t, '止盈区间'), has(t, '止损区间'))
  const price = await evaluate(`parseFloat(document.querySelector('.quote-line')?.textContent.replace(/[^0-9.]/g, ''))`)
  await type('#tp-low', (price * 1.02).toFixed(2)) // 止盈区间下限在现价上方
  await type('#sl-high', (price * 0.98).toFixed(2)) // 止损区间上限在现价下方
  await shot('05-止盈止损设置页')
  await clickText('button', '保存规则', 1200)
  t = await text()
  problems.push(has(t, '移出自选'))
  console.log('✓ 05-止盈止损设置页（已保存规则）')

  // 自选页
  await checkPage('06-自选', '#/watchlist', ['自选', '已设置止盈止损'], 900)

  // 主页提醒
  await checkPage('07-主页-有提醒', '#/', ['进入止盈区间', '编辑规则', '已设置止盈止损'], 900)

  // 持仓录入
  await go('#/trade/new', 900)
  // 直接用代码搜索：取模拟数据第一只的代码
  const firstCode = STOCKS[0].f12
  await type('input[type="search"]', firstCode, false)
  await sleep(700)
  await click('.ss__item', 600)
  await type('#trade-price', '10.50')
  await type('#trade-qty', '200')
  await shot('08-持仓录入')
  await clickText('button', '保存持仓', 1500)
  t = await text()
  problems.push(has(t, '成交记录'), has(t, '持仓数量'))
  await shot('09-持仓详情')
  console.log('✓ 08-持仓录入 / 09-持仓详情')

  // 盈亏比例模式（止损线为负数）
  await clickText('button', '设置止盈止损', 900)
  await evaluate(`[...document.querySelectorAll('button')].find((e) => e.textContent.trim() === '盈亏比例').click()`)
  await sleep(400)
  await type('#tp-low', '15')
  await type('#sl-high', '-8')
  await clickText('button', '保存规则', 1200)
  t = await text()
  problems.push(has(t, '盈亏比例模式'))
  console.log('✓ 10-盈亏比例模式规则（止损线 -8%）')

  await checkPage('11-持仓', '#/portfolio', ['持仓', '总市值', '总盈亏', '当日盈亏'], 900)
  await checkPage('12-设置', '#/settings', ['行情刷新间隔', '即将进入', '分红汇总', '已就绪', '免责声明'], 900)
  await checkPage('13-模板-空', '#/templates', ['还没有筛选模板', '去设置筛选条件'], 900)

  // 保存模板
  await go('#/results', 900)
  await clickText('button', '保存为模板', 700)
  await type('#tpl-name', '低估值')
  await clickText('button', '保存模板', 900)
  await checkPage('14-模板-已保存', '#/templates', ['低估值', '套用模板'], 900)

  // 不存在的股票代码：应显示具体错误而不是空白
  await checkPage('15-详情-代码不存在', '#/stock/999999', ['暂时没有这只股票', '重新同步'], 1200)

  await sleep(300)
  console.log('\n---- 控制台与异常 ----')
  for (const l of logs) console.log(l)
  console.log('\n---- 检查结果 ----')
  const unique = [...new Set(problems.filter(Boolean))]
  if (unique.length) {
    for (const p of unique) console.log(`✗ ${p}`)
    console.log(`\n发现 ${unique.length} 个问题。`)
  } else {
    console.log('全部检查通过。')
  }
  try {
    await cdp.send('Browser.close')
  } catch {
    /* ignore */
  }
  ws.close()
  process.exit(unique.length ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(2)
})
