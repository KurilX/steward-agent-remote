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
  const counts=Object.create(null),names=new Set(['snapshot','shareList','exportCollect','exportScrub','feishuArrivalLag','feishuHandler'])
  return {
    note(name,ms,failed=false){
      if(!names.has(name)||!Number.isFinite(ms)||ms<0)return
      const v=counts[name]||{count:0,failures:0,lastMs:0,maxMs:0}
      v.count++;if(failed)v.failures++;v.lastMs=Math.round(ms);v.maxMs=Math.max(v.maxMs,v.lastMs);counts[name]=v
    },
    snapshot:()=>Object.fromEntries(Object.entries(counts).map(([k,v])=>[k,{...v}]))
  }
}
