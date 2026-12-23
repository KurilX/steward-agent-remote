/*
 * Install into a dedicated, nonproduction DSH_HOME only.
 * Supplies catalog metadata; no chat, API key, network, or token usage.
 */
export const name = 'steward-catalog-fixture';
export const inject = ['llm'];
const provider='steward-catalog-fixture';
const model={provider,id:'unauthenticated-fixture-long-model-id-'+'m'.repeat(145),name:'结项样例：极长名称 / '+('fixture-name-').repeat(17)};
export function apply(ctx) {
  ctx.llm.registerAdapter([provider],{
    providerInfo:id=>({id,name:'隔离 UI 验收（不提供推理）'}),
    providerRetryPolicy:()=>undefined,
    listModels:async()=>[model],
    resolveModel:async(_provider,id)=>{if(id!==model.id)throw Error('fixture model unavailable');return model},
    stream(){throw Error('fixture intentionally cannot run any inference')},
    complete(){throw Error('fixture intentionally cannot run any inference')},
  });
}