// Dynamic tool source consumed by the host's scoped tools.include({get,getAll}).
// Fallback registration on older hosts stays in tools.js. Never setRoot or replace another plugin's tools.
export function makeScopedPanelSource({definitions,owner,configured,epoch=()=>0,eligible,indexed,eager=new Set(),now=Date.now}) {
  const grants=new WeakMap()
  const allowed=(name,scope)=>{
    // Global lookup/inspection has no Agent identity. Do not publish callable definitions there.
    if(!scope || typeof scope!=='object' || !scope.id)return false
    const sid=owner()
    if(!sid)return name==='steward_adopt'
    if(!scope || typeof scope!=='object' || scope.id!==sid || !eligible(name))return false
    if(name==='steward_panel_index'||configured()&&eager.has(name))return true
    if(!indexed.has(name))return true // safe compatibility with additional native plugins/branches
    const slot=grants.get(scope)
    return slot?.owner===sid && slot.epoch===epoch() && slot.name===name && now()-slot.at>=0 && now()-slot.at<120000
  }
  const source={
    get(name,scope){return allowed(name,scope)?definitions.get(name):undefined},
    getAll(scope){return [...definitions.values()].filter(d=>allowed(d.name,scope))}
  }
  const select=(name,agent)=>{
    const sid=owner()
    if(!sid||!agent||agent.id!==sid||typeof agent!=='object'||!indexed.has(name)||!definitions.has(name)||!eligible(name))return
    grants.set(agent,{name,owner:sid,epoch:epoch(),at:now()})
  }
  return {source,select}
}
