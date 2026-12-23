// Public financial statements only. No quote requests or personal holdings.
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
require.extensions['.ts'] = (m, p) => m._compile(ts.transpileModule(fs.readFileSync(p, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText, p)
const em = require('../src/data/sources/eastmoney.ts')
const {quarterEnds} = require('../src/core/indicators.ts')
const today = new Date(Date.now()+8*3600000).toISOString().slice(0,10)
const year = Number(today.slice(0,4))
const last = ['09-30','06-30','03-31'].find(md => today.slice(5)>md)
const end = last ? year+'-'+last : (year-1)+'-12-31'
const dir = process.env.HITTING_WORK || path.resolve('.workbuddy/finance', today)
fs.mkdirSync(dir, {recursive:true})
const filename = (kind,date) => path.join(dir, kind+'-'+date+'.json')
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms))
async function table(kind,date) {
  const file = filename(kind,date)
  if(fs.existsSync(file))return JSON.parse(fs.readFileSync(file))
  const rows = []
  let pages=1, expected=0
  for(let p=1;p<=pages;p++){
    const part = file+'.'+p
    let data
    if(fs.existsSync(part))data=JSON.parse(fs.readFileSync(part))
    else {
      await wait(250)
      data = kind==='earnings' ? await em.fetchFinQuarterPage(date,p) : await em.fetchStatementPage(kind,date,p)
      if((kind==='earnings' && !data.items.length) || data.items.some(r=>r.reportDate!==date))throw Error('Empty or wrong report date '+date)
      fs.writeFileSync(part,JSON.stringify(data))
    }
    if(p===1){pages=data.pages;expected=data.count}
    if(data.pages!==pages || data.count!==expected)throw Error('Data changed mid-download '+date)
    rows.push(...data.items)
  }
  // The raw total includes NEEQ and other markets filtered out by parseStatementRow.
  if(new Set(rows.map(r=>r.code)).size<rows.length*0.99 || !rows.length ||
    (kind==='earnings' && rows.length!==expected) ||
    (date!==end && rows.length<4000))throw Error('Incomplete financial table '+kind+' '+date)
  console.log(kind,date,rows.length,em.getDroppedColumns(kind))
  fs.writeFileSync(file,JSON.stringify(rows))
  return rows
}
async function collect(){
  const dates=quarterEnds(end,6)
  const kinds=['earnings','balance','income','cashflow']
  const fails=[]
  for(const date of dates)for(const kind of kinds) {
    try{await table(kind,date)}
    catch(e){fails.push([kind,date]); console.warn(kind,date,e.message)}
  }
  for(const [kind,date] of fails){
    try{await table(kind,date)}
    catch(e){if(date!==end)throw e;console.warn('Current reporting period still incomplete:',kind,date)}
  }
}
module.exports={today,end,filename,collect,em}
if(require.main===module)collect().catch(e=>{console.error(e);process.exitCode=1})
