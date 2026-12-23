import { FIN_FIELD_LIST, buildSnapshot } from '../core/screener'
import type { FinField, FinMetrics } from '../core/finmetrics'
import type { BoardInfo, Quote, StockBasic, DividendRecord, Indicator } from '../types'
import { dividendTotals } from '../core/indicators'
import { deriveBoard } from './sources/eastmoney'
import { db, getMeta } from './db'

type N = number | null
type PriceRow = [string,string,0|1,N,N,N,N,N,N,N,boolean]
type FinRow = [string,N,N,N,N,N,N[]]
type Dividend = [string,string,N,N,string|null]
export interface ClosePack {schema:1; date:string; rows:PriceRow[]}
export interface FinancePack {schema:1; date:string; report:string; rows:FinRow[]; keys:FinField[]; dividends:Record<string,Dividend[]>}
export interface Packs {close:ClosePack;finance:FinancePack}
type Version = {date:string;sha:string}
type Index = Record<keyof Packs,Version>
export const cacheKey = (kind:keyof Packs) => 'hitting-v6-'+kind
const datePattern=/^\d{4}-\d\d-\d\d$/
const chinaDay=()=>new Date(Date.now()+28800000).toISOString().slice(0,10)
const numberOrNull=(v:unknown)=>v===null||Number.isFinite(v)

export function validPack(p:ClosePack|FinancePack, kind:keyof Packs) {
  if(p?.schema!==1||!datePattern.test(p.date)||p.date>chinaDay()||!Array.isArray(p.rows)||p.rows.length<4000)return false
  if(new Set(p.rows.map(r=>r[0])).size!==p.rows.length || p.rows.some(r=>!/^\d{6}$/.test(r[0])))return false
  if(kind==='close'){
    if(p.date===chinaDay()&&new Date(Date.now()+28800000).getUTCHours()<15)return false
    return !('report' in p) && p.rows.every(r=>r.length===11&&typeof r[1]==='string'&&r.slice(3,10).every(numberOrNull)&&typeof r[10]==='boolean') &&
      p.rows.filter(r=>r[3]!=null&&r[3]>0).length>=p.rows.length*.95
  }
  return 'report' in p && datePattern.test(p.report)&&p.report<=p.date && !!p.dividends &&
    p.keys.join()===FIN_FIELD_LIST.join()&&p.rows.filter(r=>r[5]!=null).length>=p.rows.length*.7&&
    p.rows.every(r=>r.length===7 && r.slice(1,6).every(numberOrNull)&&r[6]?.length===p.keys.length&&r[6].every(numberOrNull))
}

async function download(file:string) {
  const controller=new AbortController()
  const timer=setTimeout(()=>controller.abort(),35000)
  try{
    const res=await fetch(new URL('data/'+file,document.baseURI),{cache:'no-store',signal:controller.signal})
    if(!res.ok)throw Error(file+' HTTP '+res.status)
    return await res.text()
  }finally{clearTimeout(timer)}
}
export async function fetchIndex():Promise<Index>{
  return JSON.parse(await download('packs-v6.json?t='+Date.now()))
}

export async function cached<K extends keyof Packs>(kind:K):Promise<Packs[K]|null>{
  try{
    const raw=await getMeta(cacheKey(kind))
    if(!raw)return null
    const parsed=JSON.parse(raw)
    return validPack(parsed,kind)?parsed:null
  }catch{return null}
}

export async function acquire<K extends keyof Packs>(kind:K,index:Index,previous:Packs[K]|null):Promise<Packs[K]>{
  const v=index[kind]
  if(!v || !datePattern.test(v.date)||!/^[0-9a-f]{64}$/.test(v.sha))throw Error('无效数据版本')
  if(previous && (previous.date>v.date || (previous.date===v.date && await getMeta(cacheKey(kind)+'-id')===v.sha)))return previous
  const raw=await download(kind+'-v6.json?v='+v.sha)
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))
  const hex=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')
  if(hex!==v.sha)throw Error('数据包校验不通过，请稍后重试')
  const data=JSON.parse(raw)
  if(data.date!==v.date||!validPack(data,kind)|| (kind==='finance' && previous && 'report' in previous && data.report<previous.report))throw Error('数据不完整或报告期倒退')
  // Commit only verified content. Unrelated tables (trades, watchlist, alerts) are never touched.
  const updatedAt=Date.now()
  await db.transaction('rw',db.meta,()=>db.meta.bulkPut([
    {key:cacheKey(kind),value:raw,updatedAt},
    {key:cacheKey(kind)+'-id',value:v.sha,updatedAt},
  ]))
  return data
}

export function dailySnapshot(close:ClosePack,finance:FinancePack|null,boards:Map<string,BoardInfo>,priorStocks:Map<string,StockBasic>){
  const stocks: StockBasic[]=[]
  const quotes=new Map<string,Quote>()
  const dividends=new Map<string,DividendRecord[]>()
  const indicators=new Map<string,Indicator>()
  const financials=new Map<string,FinMetrics>()
  const time=Date.parse(close.date+'T15:00:00+08:00')
  for(const [code,name,market,price,prevClose,changePct,turnoverRate,volumeRatio,totalMv,peTtm,suspended] of close.rows){
    stocks.push({code,name,market,board:deriveBoard(code),isSt:/ST/i.test(name),listDate:priorStocks.get(code)?.listDate??null})
    quotes.set(code,{code,price,prevClose,changePct,turnoverRate,volumeRatio,totalMv,peTtm,suspended,chg60d:null})
  }
  if(finance){
    for(const [code,history] of Object.entries(finance.dividends)){
      dividends.set(code,history.filter(d=>d[1]<=close.date).map(([reportDate,exDate,dpsPretax,totalShares,planText])=>({reportDate,exDate,dpsPretax,totalShares,planText})))
    }
    for(const [code,npTtm,revenueTtm,npReportYoy,revReportYoy,roeTtm,nums] of finance.rows){
      const q=quotes.get(code)
      if(!q)continue
      const price=q.price==null?null:q.price/10000
      const mv=q.totalMv
      const shares=price&&mv&&price>0&&mv>0?mv/price:null
      const m:FinMetrics={}
      finance.keys.forEach((key,i)=>{m[key]=nums[i]})
      m.bps=m.parentEquity!=null&&shares?m.parentEquity/shares:null
      m.pb=mv!=null&&m.parentEquity!=null&&m.parentEquity>0?mv/m.parentEquity:null
      m.pcf=mv!=null&&m.ocf!=null&&m.ocf>0?mv/m.ocf:null
      m.ocfPerShare=m.ocf!=null&&shares?m.ocf/shares:null
      financials.set(code,m)
      const {totalCents,dps}=dividendTotals(dividends.get(code)??[],close.date,shares)
      const payoutTtm=totalCents!==null&&npTtm!==null&&npTtm>0?100*totalCents/npTtm:null
      const divYield=dps!==null&&price&&price>0?dps/100/price:null
      indicators.set(code,{code,npTtm,revenueTtm,npReportYoy,revReportYoy,roeTtm,dpsTtm:dps,payoutTtm,divYield,latestReport:finance.report,updatedAt:Date.parse(finance.date)})
    }
  }
  const snap=buildSnapshot({stocks,quotes,boards,indicators,financials,swLoaded:boards.size>0,today:close.date})
  return {stocks:new Map(stocks.map(s=>[s.code,s])),quotes,indicators,dividends,time,snap}
}
