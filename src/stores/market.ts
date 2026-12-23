import { computed, shallowRef, ref, onScopeDispose } from 'vue'
import { defineStore } from 'pinia'
import { db } from '../data/db'
import { type Packs, cached, fetchIndex, acquire, dailySnapshot } from '../data/packs'
import { downloadStaticPack, toBoardInfoRows } from '../data/sources/staticPack'
import type { StockBasic, BoardInfo } from '../types'
import { useSettingsStore } from './settings'

/** All views observe the same verified close. Personal records remain in the V5 database. */
export const useMarketStore = defineStore('market', () => {
  const status=ref<'idle'|'loading'|'error'|'ready'>('idle')
  const error=ref<string|null>(null)
  const lastFinanceError=ref<string|null>(null)
  const financeSyncing=ref(false)
  const progress=ref<{label:string;done:number;total:number}|null>(null)
  const persistedStorage=ref<boolean|null>(null)
  const data=shallowRef<ReturnType<typeof dailySnapshot>|null>(null)
  const snapshot=computed(()=>data.value?.snap??null)
  const quoteTime=computed(()=>data.value?.time??null)
  const quoteTimeLabel=computed(()=>quoteTime.value?new Date(quoteTime.value).toISOString().slice(0,10)+' 收盘':'')
  const financial=shallowRef<Packs['finance']|null>(null)
  const financeLatestReport=computed(()=>financial.value?.report??null)
  const financeSyncDate=computed(()=>financial.value?.date??null)
  const dividendReady=computed(()=>!!financial.value)
  const swReady=ref(false)
  const listDateUnknown=computed(()=>snapshot.value?.listDateUnknown??0)
  let close:Packs['close']|null=null
  let boards=new Map<string,BoardInfo>()
  let stocks=new Map<string,StockBasic>()
  let started=false, checking:Promise<boolean>|null=null
  let lastCheck=0, timer:ReturnType<typeof setTimeout>|undefined

  function rebuild(){
    if(!close)return
    data.value=dailySnapshot(close,financial.value,boards,stocks)
    status.value='ready'
  }

  async function industry(){
    if(swReady.value)return
    const {sw}=await downloadStaticPack({sw:true,calendar:false,dividends:false})
    if(!sw)return
    const rows=toBoardInfoRows(sw).map(b=>({...boards.get(b.code),...b,region:boards.get(b.code)?.region??null,
      concepts:boards.get(b.code)?.concepts??[],emIndustry:boards.get(b.code)?.emIndustry??null}))
    for(const b of rows)boards.set(b.code,b)
    swReady.value=rows.length>0
    if(rows.length)await db.board_map.bulkPut(rows).catch(()=>undefined)
    rebuild()
  }

  async function syncFinance(){
    if(financeSyncing.value)return
    financeSyncing.value=true
    lastFinanceError.value=null
    progress.value={label:'正在校验财务包…',done:0,total:1}
    try{
      const next=await acquire('finance',await fetchIndex(),financial.value)
      await db.meta.put({key:'v6-finance-installed',value:'1',updatedAt:Date.now()})
      financial.value=next
      rebuild()
    }catch{
      lastFinanceError.value=financial.value?'财务包更新未完成，保留上次数据。':'缺少财务包，请联网后点「更新财务」。'
    }finally{
      financeSyncing.value=false
      progress.value=null
    }
  }

  async function checkClose(){
    lastCheck=Date.now()
    try{
      const next=await acquire('close',await fetchIndex(),close)
      if(close!==next){close=next;rebuild()}
      error.value=null
      return true
    }catch{
      error.value=close?'未能更新收盘行情，继续显示 '+close.date+' 的数据。':'收盘行情包加载失败，请联网重试。'
      if(!close)status.value='error'
      return false
    }
  }
  function refreshMarket(){
    if(!checking)checking=checkClose().finally(()=>{checking=null})
    return checking
  }
  // Only the small published version index is checked. No quote polling or finance downloads.
  function ensureMarketFresh(){
    if(!started||status.value!=='ready'||Date.now()-lastCheck<60000)return
    return refreshMarket()
  }
  function visible(){
    if(document.visibilityState==='visible')void ensureMarketFresh()
  }
  function schedule(){
    const now=Date.now()
    const day=Math.floor((now+28800000)/86400000)*86400000
    const next=[10,13.5,16,34].map(h=>day+h*3600000).find(t=>t>now)!
    timer=setTimeout(()=>{
      visible()
      schedule()
    },next-now)
  }
  onScopeDispose(()=>{
    clearTimeout(timer)
    if(typeof document!=='undefined')document.removeEventListener('visibilitychange',visible)
    if(typeof window!=='undefined')window.removeEventListener('online',refreshMarket)
  })
  async function init(){
    if(started)return
    started=true
    status.value='loading'
    try{
      const [price,finance,sw,base]=await Promise.all([cached('close'),cached('finance'),db.board_map.toArray(),db.stock.toArray(),useSettingsStore().load()])
      close=price
      financial.value=finance
      stocks=new Map(base.map(r=>[r.code,r]))
      boards=new Map(sw.map(b=>[b.code,b]))
      swReady.value=sw.some(b=>b.swL1)
      rebuild()
      if(typeof navigator!=='undefined' && navigator.storage?.persist)void navigator.storage.persist().then(ok=>{persistedStorage.value=ok}).catch(()=>{})
      if(typeof document!=='undefined'){
        document.addEventListener('visibilitychange',visible)
        window.addEventListener('online',refreshMarket)
        schedule()
      }
      void industry().catch(()=>{})
      const first=!finance && !await db.meta.get('v6-finance-installed')
      if(!finance&&!first)lastFinanceError.value='本机财务包不可用，请手动更新财务。'
      await Promise.all([refreshMarket(),first?syncFinance():Promise.resolve()])
    }catch{
      error.value='无法读取本机数据，请重试。自选与持仓未被清除。'
      if(!close)status.value='error'
    }
  }
  async function retryFromBoot(){
    if(!close)status.value='loading'
    return refreshMarket()
  }
  return { init, status, snapshot, quoteTime, quoteTimeLabel, quoteSource:'tencent', quoteSourceLabel:'腾讯',
    lastFinanceError, progress, error, errorActionText:'重试', errorHint:'请检查网络连接，旧数据将在更新成功后替换。',
    financeSyncing, financeLatestReport, financeSyncDate, dividendGeneratedAt:financeSyncDate, dividendReady,
    swReady, listDateUnknown, persistedStorage, finReportDate:financeLatestReport,
    quoteOf:(code:string)=>data.value?.quotes.get(code),
    stockOf:(code:string)=>data.value?.stocks.get(code),
    indicatorOf:(code:string)=>data.value?.indicators.get(code),
    dividendsOf:(code:string)=>data.value?.dividends.get(code)??[],
    refreshMarket, refreshNow:refreshMarket, refreshFast:ensureMarketFresh, retryLast:refreshMarket, retryFromBoot, ensureMarketFresh, syncFinance,
  }
})
