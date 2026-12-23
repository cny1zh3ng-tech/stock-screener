import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { RANGE_FIELDS, emptyConditions, runFilter } from '../core/screener'
import { dailySnapshot, validPack, type Packs } from '../data/packs'
import { useMarketStore } from './market'
import { useScreenStore } from './screen'
import { DEFAULT_SETTINGS } from '../types'

const meta=new Map<string,string>()
vi.mock('../data/db',()=>({
  getMeta:async (key:string)=>meta.get(key)??null,
  logPerf:async()=>{}, loadSettings:async()=>DEFAULT_SETTINGS,
  db:{
    board_map:{toArray:async()=>[]},stock:{toArray:async()=>[]},
    transaction:(_mode:string,_t:unknown,fn:()=>void)=>fn(),
    meta:{
      get:async (key:string)=>meta.get(key),
      put:async (r:{key:string;value:string})=>meta.set(r.key,r.value),
      bulkPut:async (rows:{key:string;value:string}[])=>rows.forEach(r=>meta.set(r.key,r.value))
    }
  }
}))
vi.mock('../data/sources/staticPack',()=>({downloadStaticPack:async()=>({})}))
const read=(name:string)=>readFileSync('public/data/'+name+'-v6.json','utf8')
const finance:Packs['finance']=JSON.parse(read('finance'))
const close:Packs['close']=JSON.parse(read('close'))
const {snap}=dailySnapshot(close,finance,new Map(),new Map())
const files:Record<string,string>={close:read('close'),finance:read('finance'),packs:read('packs')}
let calls:string[]=[]
beforeEach(()=>{
  meta.clear()
  calls=[]
  setActivePinia(createPinia())
  vi.stubGlobal('document',{baseURI:'https://test.invalid/stock-screener/',addEventListener(){},removeEventListener(){}})
  vi.stubGlobal('window',{addEventListener(){},removeEventListener(){}})
  vi.stubGlobal('fetch',async (url:URL)=>{
    const k=url.pathname.split('/').pop()!.split('-')[0]
    calls.push(k)
    if(!files[k])throw Error('not published')
    return {ok:true,text:async()=>files[k]}
  })
})
afterEach(()=>vi.unstubAllGlobals())
describe('dated data packs',()=>{
  it('ships both complete and verified packs',()=>{
    for(const k of ['finance','close'] as const){
      expect(createHash('sha256').update(files[k]).digest('hex')).toBe(JSON.parse(files.packs)[k].sha)
      expect(validPack(k==='close'?close:finance,k)).toBe(true)
    }
    expect(validPack({...close,rows:close.rows.slice(0,30)},'close')).toBe(false)
    expect(validPack({...finance,keys:[]},'finance')).toBe(false)
    expect(validPack({...finance,rows:finance.rows.map(r=>[...r.slice(0,5),null,r[6]])} as Packs['finance'],'finance')).toBe(false)
  })
  it.each(RANGE_FIELDS)('screens %s at a finite boundary, with missing values excluded',f=>{
    const vals=Array.from(snap.columns[f]).filter(Number.isFinite)
    if(f==='chg60d'){expect(vals.length).toBe(0);return}
    expect(vals.length).toBeGreaterThan(0)
    const v=vals.filter(x=>f!=='peTtm'||x>0).sort((a,b)=>a-b)[Math.floor(vals.length/2)]
    const c=emptyConditions()
    c.ranges[f]={lo:v,hi:null}
    const r=runFilter(snap,c)
    expect(r.rows.length).toBeGreaterThan(0)
    expect(r.rows.every(i=>snap.columns[f][i]>=v)).toBe(true)
  })
  it('keeps 15% as 15, distinguishes no matches from no data',async()=>{
    const m=useMarketStore(),s=useScreenStore()
    await m.init()
    expect(s.coverage.roe).toBeGreaterThan(4000)
    s.conditions.ranges.roe={lo:15,hi:null}
    expect(s.filterResult!.rows.length).toBeGreaterThan(0)
    expect(s.filterResult!.rows.every(i=>m.snapshot!.columns.roe[i]>=15)).toBe(true)
    s.conditions.ranges.roe={lo:1e12,hi:null}
    expect(s.filterResult?.rows.length).toBe(0)
    s.conditions.ranges.chg60d={lo:0,hi:null}
    expect(s.blocked).toEqual(['chg60d'])
    expect(s.filterResult).toBeNull()
    expect(s.conditions.ranges.chg60d?.lo).toBe(0)
    m.$dispose()
  })
  it('downloads finance once even with repeated refreshes, rejects a corrupt update',async()=>{
    const m=useMarketStore()
    await m.init()
    expect(m.status).toBe('ready')
    expect(calls.filter(k=>k==='finance')).toHaveLength(1)
    const saved=files.packs
    const newer=JSON.parse(saved)
    newer.finance.sha='0'.repeat(64)
    files.packs=JSON.stringify(newer)
    try{
      await Promise.all([m.refreshMarket(),m.refreshNow()])
      m.$dispose()
      const next=useMarketStore()
      await next.init()
      expect(calls.filter(k=>k==='finance')).toHaveLength(1)
      await next.syncFinance()
      expect(calls.filter(k=>k==='finance')).toHaveLength(2)
      expect(next.lastFinanceError).toBeTruthy()
      expect(next.financeLatestReport).toBe(finance.report)
      expect(meta.get('hitting-v6-finance-id')).toBe(JSON.parse(saved).finance.sha)
      next.$dispose()
    }finally{files.packs=saved}
  })
  it('uses cached closes offline and blocks old templates without financial data',async()=>{
    meta.set('hitting-v6-close',files.close)
    meta.set('v6-finance-installed','1')
    meta.set('finance_sync_date','old-v5')
    vi.stubGlobal('fetch',async()=>{throw Error('offline')})
    const m=useMarketStore()
    await m.init()
    const s=useScreenStore()
    expect(m.status).toBe('ready')
    expect(m.quoteTimeLabel).toContain(close.date)
    expect(m.error).toBeTruthy()
    s.conditions.ranges.roe={lo:0,hi:null}
    expect(s.blocked).toContain('roe')
    expect(s.filterResult).toBeNull()
    await m.syncFinance()
    expect(m.lastFinanceError).toBeTruthy()
    m.$dispose()
  })
})
