// Build one self-contained, dated finance pack. Never executed on the phone.
const {today,end,filename,collect}=require('./collect-finance.cjs')
const fs=require('node:fs')
const {quarterEnds, computeIndicator}=require('../src/core/indicators.ts')
const {computeFinMetrics}=require('../src/core/finmetrics.ts')
const {FIN_FIELD_LIST:keys}=require('../src/core/screener.ts')
const dir='public/data/'
const get=(p)=>JSON.parse(fs.readFileSync(p,'utf8'))
const codes=new Set(get(dir+'stock_list.json').items.map(s=>s.code))
async function dividends(){
  const file=filename('dividends',today)
  if(fs.existsSync(file)) return get(file)
  const from=String(Number(today.slice(0,4))-3)+'-01-01'
  const result={}
  let pages=1
  for(let p=1;p<=pages;p++){
    const params=new URLSearchParams({reportName:'RPT_SHAREBONUS_DET',columns:'SECURITY_CODE,REPORT_DATE,EX_DIVIDEND_DATE,PRETAX_BONUS_RMB,TOTAL_SHARES,IMPL_PLAN_PROFILE',filter:"(EX_DIVIDEND_DATE>='"+from+"')(EX_DIVIDEND_DATE<='"+today+"')(PRETAX_BONUS_RMB>0)",pageSize:'500',pageNumber:String(p),sortColumns:'EX_DIVIDEND_DATE,SECURITY_CODE',sortTypes:'-1,1',source:'WEB',client:'WEB'})
    const part=file+'.'+p
    if(!fs.existsSync(part)){
      await new Promise(r=>setTimeout(r,350))
      const r=await fetch('https://datacenter-web.eastmoney.com/api/data/v1/get?'+params,{signal:AbortSignal.timeout(25000)})
      const body=await r.json()
      if(!r.ok||!body.result?.data?.length)throw Error('Dividend page '+p+' unavailable')
      fs.writeFileSync(part,JSON.stringify(body.result))
    }
    const b=get(part)
    pages=b.pages
    for(const d of b.data)if(codes.has(d.SECURITY_CODE)){
      const list=result[d.SECURITY_CODE]??=[]
      list.push([d.REPORT_DATE.slice(0,10),d.EX_DIVIDEND_DATE.slice(0,10),Number(d.PRETAX_BONUS_RMB)/10,Number(d.TOTAL_SHARES)||null,d.IMPL_PLAN_PROFILE])
    }
  }
  if(Object.keys(result).length<3000)throw Error('Incomplete dividends')
  fs.writeFileSync(file,JSON.stringify(result))
  return result
}
function isComplete(date){return ['earnings','balance','income','cashflow'].every(k=>fs.existsSync(filename(k,date)))}
async function generate(){
  const divs=await dividends()
  await collect()
  const dates=quarterEnds(end,6).filter(isComplete)
  if(dates.length<5)throw Error('Need at least five reporting periods')
  // If a new quarter has only just started to be disclosed, keep the previous complete period.
  const reports=dates.map(d=>{
    const tables=['earnings','balance','income','cashflow'].map(k=>new Map(get(filename(k,d)).filter(r=>codes.has(r.code)).map(r=>[r.code,r])))
    return {date:d,tables}
  })
  const latest=reports.find(r=>r.tables.every(t=>t.size>codes.size*.80))
  if(!latest)throw Error('No complete report available')
  if(fs.existsSync(dir+'finance-v6.json') && latest.date<get(dir+'finance-v6.json').report)throw Error("Report date would regress")
  const rows=[]
  const counts=keys.map(()=>0)
  for(const code of codes){
    const fins=[], statements=[]
    for(const {date,tables} of reports){
      if(date>latest.date)continue
      const [e,b,i,c]=tables.map(t=>t.get(code))
      if(e)fins.push(e)
      if(b&&i&&c)statements.push({...b,...i,...c,reportDate:date})
    }
    // A single reporting basis for the whole screen. No mixing partial quarters.
    const report=latest.date
    const m=statements[0]?.reportDate===report?computeFinMetrics(statements,null,null):{}
    const prev=statements.find(r=>r.reportDate===quarterEnds(report,5)[4])
    const equity=statements[0]?.parentEquity
    const prior=prev?.parentEquity
    const e=fins[0]?.reportDate===report?computeIndicator({code,fins,dividends:[],quote:null,today}):{}
    const avg=equity!=null&&prior!=null?(equity+prior)/2:null
    const profit=m.parentNp!=null?Math.round(m.parentNp*100):e.npTtm
    const roe=profit!=null&&avg>0 ? profit/avg*100 : null
    const values=keys.map((k,j)=>{if(Number.isFinite(m[k]))counts[j]++;return m[k]??null})
    if(e.latestReport || Object.keys(m).length) rows.push([code,profit,e.revenueTtm,e.npReportYoy,e.revReportYoy,roe,values])
  }
  const coverage=rows.filter(r=>Number.isFinite(r[5])).length
  console.log({asOf:today,report:latest.date,financialRows:rows.length,roe:coverage,dividends:Object.keys(divs).length,coverage:Object.fromEntries(keys.map((k,i)=>[k,counts[i]]))})
  if(coverage<codes.size*.70||['revenue','debtRatio','ocf'].some(k=>counts[keys.indexOf(k)]<codes.size*.70))throw Error('Refusing partial finance data')
  const pack={schema:1,date:today,report:latest.date,keys,rows,dividends:divs}
  fs.writeFileSync(dir+'finance-v6.json',JSON.stringify(pack))
}
module.exports={generate,dividends}
if(require.main===module)generate().catch(e=>{console.error(e);process.exitCode=1})
