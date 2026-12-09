/**
 * 三大报表指标的真实数据抽样核对：
 * 用应用里同一个计算函数（src/core/finmetrics.ts）计算贵州茅台、平安银行、宁德时代三只股票的报表指标，
 * 与东方财富主要财务指标接口给出的资产负债率、毛利率、净利率、每股净资产逐项对比（银行、保险等金融类公司不在这份通用报表接口里）。
 *
 * 用法：node tools/check_statements.mjs
 * 请求量：东方财富数据中心 12 次（3 只股票 × 三张报表 + 主要指标）、腾讯行情接口 1 次，不要连续运行。
 */
import { build } from 'esbuild'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CODES = ['600519', '000858', '300750'] // 银行、保险等金融类公司不在这份通用报表接口里（实测 000001、600036、601318 返回为空）
const DC = 'https://datacenter-web.eastmoney.com/api/data/v1/get'
const HEADERS = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://data.eastmoney.com/' }

async function dcGet(reportName, filter, sort = 'REPORT_DATE', pageSize = 100, columns = 'ALL') {
  const q = new URLSearchParams({ reportName, columns, filter, pageNumber: '1', pageSize: String(pageSize), sortColumns: sort, sortTypes: '-1', source: 'WEB', client: 'WEB' })
  // 数据中心偶尔返回「返回数据为空」，隔 1.5 秒重试，最多 3 次
  let json
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(`${DC}?${q}`, { headers: HEADERS })
    json = await res.json()
    if (json?.result?.data) return json.result.data
    await sleep(3000)
  }
  throw new Error(`${reportName} ${filter}: ${json?.message ?? 'no result'}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const inFilter = (code) => `(SECUCODE="${code.startsWith('6') ? `${code}.SH` : `${code}.SZ`}")`

/** 每只股票每张报表 1 次请求（不带报告期过滤，返回全部报告期） */
async function allCodes(reportName) {
  const rows = []
  for (const code of CODES) {
    rows.push(...(await dcGet(reportName, inFilter(code), 'REPORT_DATE', 100)))
    await sleep(700)
  }
  return rows
}
// 三张报表的结果缓存在临时文件里（--refresh 强制重新请求），避免反复请求数据中心
const cache = path.join(tmpdir(), 'stock-screener-fin-check.json')
const cached = args.includes('--refresh') ? null : existsSync(cache) ? JSON.parse(readFileSync(cache, 'utf8')) : null
let balance, income, cashflow
if (cached) {
  ;({ balance, income, cashflow } = cached)
} else {
  balance = await allCodes('RPT_F10_FINANCE_GBALANCE')
  income = await allCodes('RPT_F10_FINANCE_GINCOME')
  cashflow = await allCodes('RPT_F10_FINANCE_GCASHFLOW')
  writeFileSync(cache, JSON.stringify({ balance, income, cashflow }))
}
/** 主要指标只取最近 6 个报告期、指定字段，减少返回数据量 */
const MAIN_COLS = 'SECURITY_CODE,SECUCODE,REPORT_DATE,NOTICE_DATE,ROEJQ,EPSJB,BPS,ZCFZL,XSMLL,XSJLL'
const main = []
for (const code of CODES) {
  main.push(...(await dcGet('RPT_F10_FINANCE_MAINFINADATA', `${inFilter(code)}(REPORT_DATE>='2025-09-30')`, 'REPORT_DATE', 20, MAIN_COLS)))
  await sleep(1500)
}
await sleep(800)
const tx = new TextDecoder('gbk')
const txRes = await fetch(`https://qt.gtimg.cn/q=${CODES.map((c) => (c.startsWith('6') ? 'sh' : 'sz') + c).join(',')}`)
const txText = tx.decode(await txRes.arrayBuffer())
const quotes = {}
for (const line of txText.split('\n')) {
  const m = /v_(s[hz]\d{6})="(.*)";/.exec(line)
  if (!m) continue
  const f = m[2].split('~')
  quotes[m[1].slice(2)] = { price: Number(f[3]), totalMv: Number(f[45]) * 1e8 }
}

// 用应用里的解析与计算函数（打包后在 Node 里执行），不另写一份逻辑
const dir = mkdtempSync(path.join(tmpdir(), 'fin-check-'))
const entry = path.join(dir, 'entry.ts')
writeFileSync(
  entry,
  `import { parseStatementRow } from '${path.join(HERE, '../src/data/sources/eastmoney.ts').replace(/\\/g, '/')}'
import { computeFinMetrics } from '${path.join(HERE, '../src/core/finmetrics.ts').replace(/\\/g, '/')}'
export { parseStatementRow, computeFinMetrics }
`,
)
const out = path.join(dir, 'bundle.mjs')
await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' })
const { parseStatementRow, computeFinMetrics } = await import(`file:///${out.replace(/\\/g, '/')}`)

const metrics = {}
const latestRows = {}
for (const code of CODES) {
  const merged = new Map()
  const put = (kind, rows) => {
    for (const d of rows.filter((r) => r.SECURITY_CODE === code)) {
      const part = parseStatementRow(kind, d, String(d.REPORT_DATE).slice(0, 10))
      if (part) merged.set(part.reportDate, { ...(merged.get(part.reportDate) ?? {}), ...part, code, reportDate: part.reportDate })
    }
  }
  put('balance', balance)
  put('income', income)
  put('cashflow', cashflow)
  const rows = [...merged.values()].map((r) => ({ ...Object.fromEntries(Object.keys(r).map((k) => [k, r[k] ?? null])) }))
  latestRows[code] = [...merged.values()].sort((a, b) => (a.reportDate < b.reportDate ? -1 : 1)).pop()
  const q = quotes[code]
  metrics[code] = { reportDate: [...merged.keys()].sort().pop(), m: computeFinMetrics(rows, q?.totalMv ?? null, q?.price ?? null) }
  void rows
}

const fmt = (v, d = 2) => (v === null || v === undefined ? '—' : typeof v === 'number' ? v.toFixed(d) : String(v))
let bad = 0
const check = (label, mine, ref, tol) => {
  const ok = mine !== null && mine !== undefined && ref !== null && ref !== undefined && Math.abs(mine - ref) <= tol
  if (!ok) bad += 1
  console.log(`  ${ok ? '✓' : '✗'} ${label}: 本应用 ${fmt(mine)} / 东方财富 ${fmt(ref)}`)
}
for (const code of CODES) {
  const { reportDate, m } = metrics[code]
  const ref = main.find((r) => r.SECURITY_CODE === code && String(r.REPORT_DATE).slice(0, 10) === reportDate)
  console.log(`\n${code} 报告期 ${reportDate}${ref ? '' : '（主要指标接口没有该报告期）'}`)
  if (ref) {
    console.log(`  参考字段：${Object.keys(ref).filter((k) => !k.endsWith('_YOY')).join(', ')}\n`)
    check('资产负债率 %', m.debtRatio, ref.ZCFZL, 0.05)
    // 东方财富的毛利率、净利率是“报告期年初至今”口径；本应用筛选用的是近四个季度合计（TTM），这里另算一个年初至今口径来对比
    const latestRow = latestRows[code]
    const ytd = (k) => (latestRow[k] === null || latestRow[k] === undefined ? null : latestRow[k] / 100)
    const rev = ytd('revenue')
    const cost = ytd('operateCost')
    const npYtd = ytd('np')
    check('毛利率 %（年初至今）', rev === null || cost === null ? null : ((rev - cost) / rev) * 100, ref.XSMLL, 0.05)
    check('销售净利率 %（年初至今）', rev === null || npYtd === null ? null : (npYtd / rev) * 100, ref.XSJLL, 0.05)
    check('每股净资产 元', m.bps, ref.BPS, 0.05)
  }
  console.log(`  有息负债 ${fmt(m.interestDebt / 1e8)} 亿，净债务 ${fmt(m.netDebt / 1e8)} 亿，货币资金 ${fmt(m.monetaryFunds / 1e8)} 亿，受限货币资金 ${fmt(m.restrictedFunds / 1e8)} 亿`)
  console.log(`  归母净利润 TTM ${fmt(m.parentNp / 1e8)} 亿，营业收入 TTM ${fmt(m.revenue / 1e8)} 亿，经营现金流 TTM ${fmt(m.ocf / 1e8)} 亿，自由现金流 ${fmt(m.fcf / 1e8)} 亿`)
  console.log(`  流动比率 ${fmt(m.currentRatio)}，速动比率 ${fmt(m.quickRatio)}，市净率 ${fmt(m.pb)}，市现率 ${fmt(m.pcf)}，ROA ${fmt(m.roa)} %`)
  for (const k of ['interestDebt', 'netDebt', 'monetaryFunds', 'restrictedFunds', 'debtRatio', 'parentEquity', 'parentNp', 'revenue', 'grossMargin', 'netMargin', 'ocf', 'ncfRatio', 'fcf', 'pb']) {
    const v = m[k]
    if (v !== null && !Number.isFinite(v)) {
      bad += 1
      console.log(`  ✗ ${k} 不是有限数值：${v}`)
    }
  }
}
console.log(`\n${bad === 0 ? '抽样核对通过' : `有 ${bad} 项不一致`}`)
rmSync(dir, { recursive: true, force: true })
