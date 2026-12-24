// Host activation is a side effect: unlike passive reads, a timed-out activation
// must NOT spawn a second call until the first actually settles.
const hosts=new WeakMap()
const BACKOFF=30_000, LIMIT=4, MAX_TRACKED=64
export function restoreLane(controller) {
  if(!hosts.has(controller))hosts.set(controller,new Map())
  const entries=hosts.get(controller)
  const prune=()=>{for(const [id,e] of entries)if(!e.work&&e.after<=Date.now())entries.delete(id)}
  return {
    available(id){prune();const e=entries.get(id);return e?!!e.work&&!e.timedOut:entries.size<MAX_TRACKED&&[...entries.values()].filter(x=>x.work).length<LIMIT},
    async resolve(id,eligible,ms=1200){
      prune()
      if(!eligible()||!this.available(id))return null
      let e=entries.get(id)
      if(!e){
        e={work:null,after:0,timedOut:false};entries.set(id,e)
        e.work=Promise.resolve().then(()=>eligible()?controller.resolveAgent(id):null).catch(()=>null)
          .finally(()=>{e.work=null;e.after=Date.now()+BACKOFF})
      }
      let timer
      try{return await Promise.race([e.work,new Promise(r=>{timer=setTimeout(()=>{e.timedOut=true;r(null)},ms)})])}
      finally{clearTimeout(timer)}
    }
  }
}
