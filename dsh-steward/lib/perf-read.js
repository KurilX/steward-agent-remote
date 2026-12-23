// Read-only work: a timeout releases its callers, never starts a second copy
// while an uncooperative host call is still outstanding. An eventual response
// reopens the lane. Never use this for a write or to infer session availability.
export function deadline(promise, ms, message, onTimeout) {
  let timer
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => { onTimeout?.(); reject(Error(message)) }, ms)
  })]).finally(() => clearTimeout(timer))
}

export function singleRead(budget, message) {
  let flight
  return (fn) => {
    if (flight) return flight
    const abort = new AbortController()
    const work = Promise.resolve().then(() => fn(abort.signal))
    const result = deadline(work, budget, message, () => abort.abort())
    flight = result
    const done = () => { if (flight === result) flight = null }
    work.then(done, done)
    return result
  }
}

// Closed vocabulary only; timestamps, identities, text, channel IDs and credentials
// are intentionally not recorded. Delivery lag includes remote clock/network delay.
export function createPerfStats(){
  const counts=Object.create(null),names=new Set(['snapshot','snapshotDirectory','snapshotSchedule','snapshotState','snapshotTitle','snapshotDecisions','snapshotBackground','snapshotChildren','shareList','dispatchDirectory','dispatchState','exportCollect','exportScrub','feishuArrivalLag','feishuHandler'])
  return {
    note(name,ms,failed=false){
      if(!names.has(name)||!Number.isFinite(ms)||ms<0)return
      const v=counts[name]||{count:0,failures:0,lastMs:0,maxMs:0}
      v.count++;if(failed)v.failures++;v.lastMs=Math.round(ms);v.maxMs=Math.max(v.maxMs,v.lastMs);counts[name]=v
    },
    snapshot:()=>Object.fromEntries(Object.entries(counts).map(([k,v])=>[k,{...v}]))
  }
}

// Isolate read-only host adapters. One normal request and at most one older
// timed-out request per key; a host can ignore abort without blocking other lanes.
// No persisted data or successful stale value is returned by this helper.
export function createReadLanes({limit=64,retryMs=1500}={}){
  const byKey=new Map()
  let inUse=0
  return function readLane(key,work,ms,signal){
    if(signal?.aborted)return Promise.resolve({state:'timeout'})
    let jobs=byKey.get(key)
    const live=jobs?.find(j=>!j.expired)
    if(live)return wait(live.result,signal)
    if(inUse>=limit||jobs?.length>=2||jobs?.some(j=>Date.now()-j.expired<retryMs))return Promise.resolve({state:'timeout'})
    if(!jobs)byKey.set(key,jobs=[])
    const ctl=new AbortController(), job={expired:0,result:null}
    inUse++;jobs.push(job)
    let finish
    job.result=new Promise(r=>{finish=r})
    const timer=setTimeout(()=>{
      job.expired=Date.now();finish({state:'timeout'});ctl.abort()
    },Math.max(1,ms))
    const drain=result=>{
      clearTimeout(timer);inUse--
      jobs.splice(jobs.indexOf(job),1)
      if(!jobs.length)byKey.delete(key)
      finish(result)
    }
    Promise.resolve().then(()=>work(ctl.signal)).then(value=>drain({state:'ready',value}),()=>drain({state:'error'}))
    return wait(job.result,signal)
  }
  function wait(result,signal){
    if(!signal)return result
    if(signal.aborted)return Promise.resolve({state:'timeout'})
    return new Promise(resolve=>{
      const stop=()=>{signal.removeEventListener('abort',stop);resolve({state:'timeout'})}
      signal.addEventListener('abort',stop,{once:true})
      result.then(value=>{signal.removeEventListener('abort',stop);resolve(value)})
    })
  }
}
