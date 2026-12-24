// The owner's private notes never enter the common ledger, snapshots or diagnostics.
import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash, randomUUID} from 'node:crypto'

export const SECTIONS=Object.freeze({progress:'推进',blocked:'阻塞',next:'下一步'})
const DAY=86400000, HISTORY=30, RECEIPTS=96, LIMIT=200
const validId=s=>typeof s==='string'&&/^[A-Za-z0-9_.:-]{8,110}$/.test(s)
const hash=s=>createHash('sha256').update(s).digest('hex')
const yr=s=>new Date(s+'T00:00:00.000Z')
const date=ms=>new Date(ms).toISOString().slice(0,10)
export class WorklogError extends Error {
  constructor(code,message,details){super(message);this.code='steward/worklog-'+code;this.details=details}
}
const error=(code,msg,details)=>new WorklogError(code,msg,details)
const scopeError=()=>error('scope','请求所属的总管家或私聊绑定已变化，请重新发起。')
function check(valid){if(!valid())throw scopeError()}
export function worklogZone(value){
  if(typeof value!=='string'||value.length>100||!/^[A-Za-z0-9_./+-]+$/.test(value))throw error('zone','请输入有效时区，例如 Asia/Shanghai。')
  try{return new Intl.DateTimeFormat('en',{timeZone:value}).resolvedOptions().timeZone}catch{throw error('zone','请输入有效时区，例如 Asia/Shanghai。')}
}
export function weekKey(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||value<'1900-01-01'||value>'9999-12-26')
    throw error('week','周次须为有效的周一日期（YYYY-MM-DD）。')
  const d=yr(value)
  if(!Number.isFinite(+d)||d.getUTCDay()!==1||date(d)!==value)throw error('week','周次须为有效的周一日期（YYYY-MM-DD）。')
  return value
}
export function mondayAt(now, zone){
  const fields=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now).map(p=>[p.type,p.value]))
  const d=yr([fields.year,fields.month,fields.day].join('-'))
  return date(+d - ((d.getUTCDay()+6)%7)*DAY)
}
function validateRecord(value){
  if(!value||!Object.hasOwn(SECTIONS,value.section)||typeof value.text!=='string')throw error('entry','请填写正文并选择推进、阻塞或下一步。')
  const text=value.text.replace(/\r\n?/g,'\n').trim()
  if(!text||Array.from(text).length>2000||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(text))
    throw error('entry','正文应为 1–2,000 字，不含控制字符。')
  return {section:value.section,text}
}
const kinds=new Set(['add','edit','delete'])
function normalizedChange(value){
  if(!value||!kinds.has(value.kind)||Array.isArray(value))throw error('change','无法识别这条操作。')
  const {kind,id}=value
  if(kind!=='add'&&!validId(id))throw error('entry','没有选中有效条目。')
  return {kind,...(kind==='add'?{}:{id}),...(kind==='delete'?{}:validateRecord(value))}
}
const validateChanges=changes=>{
  if(!Array.isArray(changes)||changes.length<1||changes.length>3)throw error('change','每次可提交 1–3 条差异。')
  const out=changes.map(normalizedChange)
  const targets=out.filter(x=>x.id).map(x=>x.id)
  if(new Set(targets).size!==targets.length)throw error('change','一次提案不能重复编辑同一条。')
  return out
}
const newWeek=(key,zone)=>({v:1,key,zone,revision:0,entries:[],changes:[],receipts:[],undoable:[]})
const same=(a,b)=>JSON.stringify(a??null)===JSON.stringify(b??null)
const stateError=()=>error('storage','工作记录文件暂时无法读取，已保留原件；没有用空数据覆盖。')
function validateWeekDoc(data,key){
  try{
    if(data?.v!==1||data.key!==key||!Number.isSafeInteger(data.revision)||data.revision<0||
      !Array.isArray(data.entries)||data.entries.length>LIMIT||!Array.isArray(data.changes)||data.changes.length>HISTORY||
      !Array.isArray(data.receipts)||data.receipts.length>RECEIPTS||!Array.isArray(data.undoable)||data.undoable.length>HISTORY)throw Error()
    worklogZone(data.zone)
    const validEntry=e=>validId(e?.id)&&['owner','assistant'].includes(e.by)&&Number.isFinite(e.createdAt)&&Number.isFinite(e.updatedAt)&&same(validateRecord(e),{section:e.section,text:e.text})
    if(!data.entries.every(validEntry)||data.entries.length!==new Set(data.entries.map(x=>x.id)).size)throw Error()
    if(!data.changes.every(c=>validId(c?.id)&&Number.isFinite(c.at)&&['manual','proposal','undo'].includes(c.kind)&&['owner','assistant'].includes(c.by)&&['panel','dm'].includes(c.channel)&&
      Number.isSafeInteger(c.revision)&&c.revision>0&&c.revision<=data.revision&&Array.isArray(c.delta)&&c.delta.length>=1&&c.delta.length<=3&&
      c.delta.every(x=>validId(x?.id)&&!!(x.before||x.after)&&(!x.before||validEntry(x.before)&&x.before.id===x.id)&&(!x.after||validEntry(x.after)&&x.after.id===x.id)&&
        Number.isSafeInteger(x.index)&&x.index>=0&&x.index<=LIMIT)))throw Error()
    if(!data.undoable.every(id=>data.changes.some(c=>c.id===id&&c.kind!=='undo')))throw Error()
    if(!data.receipts.every(r=>validId(r?.id)&&typeof r.sig==='string'&&typeof r.result==='object'&&
      r.result?.key===key&&Number.isSafeInteger(r.result.revision)&&r.result.revision>0&&r.result.revision<=data.revision&&validId(r.result.changeId)))throw Error()
    return data
  }catch{throw stateError()}
}
const display=d=>({key:d.key,end:date(+yr(d.key)+6*DAY),zone:d.zone,revision:d.revision,entries:d.entries,undoId:d.undoable.at(-1)??null,
  history:d.changes.slice(-HISTORY).reverse().map(({id,kind,by,channel,at,revision,delta})=>({id,kind,by,channel,at,revision,count:delta.length}))})

export function createWorklogStore({dir, now=Date.now, fsApi=fs, hostZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone}){
  // Queue checks and commits, but never hold this lane across a model/network call.
  let lane=Promise.resolve()
  const ordered=work=>{const result=lane.then(work);lane=result.catch(()=>{});return result}
  const root=path.join(dir,'weekly-worklog')
  const fp=name=>path.join(root,name+'.json')
  async function read(name,absent,validate){
    try{
      const file=fp(name), stat=await fsApi.lstat(file)
      if(!stat.isFile()||stat.size>6_000_000)throw stateError()
      return validate(JSON.parse(await fsApi.readFile(file,'utf8')))
    }catch(err){if(err?.code==='ENOENT')return absent;throw stateError()}
  }
  async function write(name,data,valid){
    const file=fp(name), temp=file+'.'+randomUUID()+'.tmp'
    let writer
    try{
      writer=await fsApi.open(temp,'wx',0o600)
      await writer.writeFile(JSON.stringify(data),{encoding:'utf8'})
      await writer.sync()
      await writer.close()
      writer=null
      check(valid)
      await fsApi.rename(temp,file)
    }catch(err){
      if(err instanceof WorklogError)throw err
      throw error('write','没能保存工作记录；没有确认写入。可重试同一操作。')
    }finally{
      if(writer)await writer.close().catch(()=>{})
      await fsApi.unlink(temp).catch(()=>{})
    }
  }
  async function locked(name,work){
    try{await fsApi.mkdir(root,{recursive:true,mode:0o700})}catch{throw error('write','工作记录目录暂时不可写。')}
    const lock=fp(name)+'.lock'
    let handle
    try {handle=await fsApi.open(lock,'wx',0o600)}
    catch(e){throw e?.code==='EEXIST'?error('lock','这个记录正在写入。请稍后重试；若持续出现，请检查是否有另一个 DSH 实例。'):
      error('write','无法取得工作记录的写入权限。')}
    try{return await work()}finally{await handle.close().catch(()=>{});await fsApi.unlink(lock).catch(()=>{})}
  }
  async function prefs(){
    return read('prefs',{zone:worklogZone(hostZone()),configured:false},data=>{
      if(data?.v!==1)throw stateError()
      return {zone:worklogZone(data.zone),configured:true}
    })
  }
  const loadWeek=(key,zone)=>read(key,newWeek(key,zone),data=>validateWeekDoc(data,key))
  const readWeek=async (key,valid)=>{
    check(valid)
    const {zone,configured}=await prefs()
    const current=mondayAt(now(),zone)
    const week=display(await loadWeek(key===undefined||key===''?current:weekKey(key),zone))
    check(valid)
    return {...week,current,settingZone:zone,configured}
  }
  const zone=(value,valid)=>ordered(()=>locked('prefs',async()=>{
    check(valid)
    const timezone=worklogZone(value)
    // Do not silently replace damaged timezone configuration.
    await prefs()
    await write('prefs',{v:1,zone:timezone},valid)
    return {zone:timezone,current:mondayAt(now(),timezone)}
  }))
  const preview=(week,raw)=>validateChanges(raw).map(item=>{
    const before=item.id?week.entries.find(e=>e.id===item.id):null
    if(item.id&&!before)throw error('conflict','找不到要修改的条目。请刷新后重新选择。')
    const after=item.kind==='delete'?null:{section:item.section,text:item.text}
    if(before&&after&&before.text===after.text&&before.section===after.section)throw error('change','新旧内容相同，没有可提交的差异。')
    return {kind:item.kind,id:item.id??null,before:before?{section:before.section,text:before.text}:null,after}
  })
  async function mutate(input,actor,valid){
    // Validate the key before it ever reaches filesystem paths.
    const inputKey=weekKey(input.key)
    const operationId=input.operationId
    if(!validId(operationId)||!Number.isSafeInteger(input.baseRev)||input.baseRev<0)
      throw error('change','缺少版本或操作编号。请刷新后重试。')
    const undo=input.kind==='undo'
    const changes=undo?null:validateChanges(input.changes)
    if(undo&&!validId(input.changeId))throw error('change','没有可撤销的改动。')
    const signature=hash(JSON.stringify([input.baseRev,input.expectedZone??null,input.kind,actor.by,actor.channel,undo?input.changeId:changes]))
    return ordered(async()=>{
      check(valid)
      if(!(await prefs()).configured)await locked('prefs',async()=>{
        const config=await prefs()
        if(!config.configured)await write('prefs',{v:1,zone:config.zone},valid)
      })
      const {zone}=await prefs()
      return locked(inputKey,async()=>{
        check(valid)
        const w=await loadWeek(inputKey,zone)
        check(valid)
        const replay=w.receipts.find(r=>r.id===operationId)
        if(replay){
          if(replay.sig!==signature)throw error('replay','操作编号已用于另一条请求。请刷新后重试。')
          return {...replay.result,replayed:true}
        }
        if(w.revision!==input.baseRev||input.expectedZone!==undefined&&input.expectedZone!==w.zone)
          throw error('conflict','这周的记录或时区已有变化。没有覆盖；请查看新版后重试。',{latest:display(w)})
        const at=now(), delta=[]
        if(undo){
          const target=w.changes.find(c=>w.undoable.at(-1)===input.changeId&&c.id===input.changeId)
          if(!target)throw error('conflict','记录已变化，只能撤销最新且仍可撤销的操作。',{latest:display(w)})
          for(const change of [...target.delta].reverse()){
            const i=w.entries.findIndex(e=>e.id===change.id)
            if(!same(change.after,i<0?null:w.entries[i]))throw error('conflict','记录已变化，未撤销。',{latest:display(w)})
            if(change.before){
              if(i<0)w.entries.splice(change.index,0,change.before)
              else w.entries[i]=change.before
            }else if(i>=0)w.entries.splice(i,1)
            delta.push({id:change.id,index:i<0?change.index:i,before:change.after,after:change.before})
          }
          w.undoable.pop()
        }else{
          for(const item of preview(w,changes)){
            const index=item.id?w.entries.findIndex(e=>e.id===item.id):w.entries.length
            const before= w.entries[index]??null
            const id=item.id||randomUUID()
            const after=item.after?{...item.after,id,by:actor.by,createdAt:before?.createdAt??at,updatedAt:at}:null
            if(after){if(before)w.entries[index]=after;else w.entries.push(after)}
            else w.entries.splice(index,1)
            delta.push({id,index,before,after})
          }
        }
        if(w.entries.length>LIMIT)throw error('limit','本周最多保存 200 条。请先整理出空间；没有截断或保存任何内容。')
        const changeId=randomUUID(), revision=++w.revision
        w.changes.push({id:changeId,kind:input.kind,by:actor.by,channel:actor.channel,at,revision,delta})
        if(!undo)w.undoable.push(changeId)
        w.changes=w.changes.slice(-HISTORY)
        w.undoable=w.undoable.filter(id=>w.changes.some(c=>c.id===id))
        const first=delta[0]
        const result={key:inputKey,revision,changeId,entryId:first.id,count:delta.length}
        w.receipts=[...w.receipts,{id:operationId,sig:signature,result}].slice(-RECEIPTS)
        await write(inputKey,w,valid)
        return result
      })
    })
  }
  return {readWeek,zone,preview,mutate}
}
