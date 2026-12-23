// Run after market close (China Standard Time). Only public end-of-day data enters Pages.
const fs=require('node:fs')
const crypto=require('node:crypto')
const {today}=require('./collect-finance.cjs')
const {fetchTencentMarketQuotes}=require('../src/data/sources/tencent.ts')
const dir='public/data/'
const names={close:'close-v6.json',finance:'finance-v6.json'}
const read=name=>JSON.parse(fs.readFileSync(dir+name,'utf8'))
const stocks=read('stock_list.json').items
const sha=buf=>crypto.createHash('sha256').update(buf).digest('hex')
function indexPacks(){
  const manifest={}
  for(const [type,name] of Object.entries(names)){
    const buf=fs.readFileSync(dir+name)
    const data=JSON.parse(buf)
    if(data.schema!==1 || data.rows.length<4000)throw Error('Incomplete '+name)
    manifest[type]={date:data.date,sha:sha(buf)}
  }
  fs.writeFileSync(dir+'packs-v6.json',JSON.stringify(manifest))
}
function storeClose(date,items){
  const map=new Map(items.map(v=>[v.code,v]))
  // Tencent can stamp retired tickers with today's date and a historic quote.
  const reported=new Set(read(names.finance).rows.map(r=>r[0]))
  const rows=stocks.map(({code,name,market})=>{
    const v=map.get(code)
    const inactive=!v?.price || v.suspended || v.noTrades || (!v.turnoverRate && !v.volumeRatio && !v.changePct)
    if(inactive && !reported.has(code))return null
    return [code,v?.name||name,market,v?.price,v?.prevClose,v?.changePct,v?.turnoverRate,v?.volumeRatio,v?.totalMv,v?.peTtm,!!inactive]
  }).filter(Boolean)
  if(rows.length<stocks.length*.9)throw Error("Incomplete universe")
  for(const j of [3,4,5,6,7,8,9])if(rows.filter(row=>Number.isFinite(row[j])).length<rows.length*.90)throw Error('Missing price column '+j)
  if(rows.filter(r=>r[3]>0).length<rows.length*.95)throw Error('Close coverage under 95%')
  fs.writeFileSync(dir+names.close,JSON.stringify({schema:1,date,rows}))
  console.log('Published Tencent close',date,rows.length)
}
async function updateClose(){
  const now=new Date(Date.now()+8*3600000)
  if([0,6].includes(now.getUTCDay()) || now.getUTCHours()<16)return
  const calendar=read('trade_calendar.json').dates
  if(today<=calendar[calendar.length-1]&&!calendar.includes(today))return
  const local=read(names.close)
  if(local.date>=today)return
  const stamps=new Map(), details=new Map()
  const {items}=await fetchTencentMarketQuotes(stocks.map(k=>k.code),{fetchText:async url=>{
    const res=await fetch(url,{signal:AbortSignal.timeout(25000)})
    if(!res.ok)throw Error('Tencent HTTP '+res.status)
    const text=new TextDecoder('gbk').decode(await res.arrayBuffer())
    for(const line of text.split('\n')){
      const fields=line.split('~')
      if(fields[2]){
        stamps.set(fields[2],fields[30])
        details.set(fields[2],{name:fields[1],noTrades:fields[6]==='0'})
      }
    }
    return text
  }})
  const day=today.replaceAll('-','')
  const closed=items.filter(r=>{
    const stamp=stamps.get(r.code)||''
    return /^\d{14}$/.test(stamp) && stamp.slice(0,8)===day && stamp.slice(8)>='150000'
  })
  if(!closed.length&&items.length>stocks.length*.95&&![...stamps.values()].some(x=>x?.startsWith(day)))return
  storeClose(today,closed.map(q=>({...q,...details.get(q.code)})))
}
// Do not write time-series data to the source branch. Carry the last valid deployed packs forward.
async function restore(base){
  const get=async name=>fetch(new URL('data/'+name+'?release='+Date.now(),base),{signal:AbortSignal.timeout(50000)})
  const response=await get('packs-v6.json')
  if(response.status===404)return
  if(!response.ok)throw Error('Cannot verify previous deployment')
  const manifest=await response.json()
  for(const [type,name] of Object.entries(names)){
    const old=manifest[type]
    if(old.date<=read(name).date)continue
    const remote=await get(name)
    const bytes=Buffer.from(await remote.arrayBuffer())
    if(!remote.ok || sha(bytes)!==old.sha || JSON.parse(bytes).date!==old.date)throw Error('Invalid published '+type)
    fs.writeFileSync(dir+name,bytes)
  }
}
async function main(){
  if(process.env.HITTING_SITE)await restore(process.env.HITTING_SITE)
  if(process.argv.includes('--close')){
    try{await updateClose()}
    catch(e){
      if(process.env.GITHUB_EVENT_NAME==='schedule')throw e
      console.warn('::warning::Retained previous close. '+e.message)
    }
  }
  if(process.argv.includes('--finance')){
    const last=read(names.finance).date
    const interval=['01','03','04','07','08','10'].includes(today.slice(5,7))?1:7
    if(Date.parse(today)-Date.parse(last)>=interval*86400000 || process.env.FORCE_FINANCE==='true'){
      try{await require('./pack-finance.cjs').generate()}
      catch(e){console.warn('::warning::Retained prior finance pack. '+e.message)}
    }
  }
  indexPacks()
}
module.exports={storeClose,indexPacks}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1})
