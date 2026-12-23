import {isIP} from 'node:net'
const MASK='[REDACTED]'
const sensitive=/secret|password|passwd|token|cookie|authorization|credential|privatekey|apikey|account|username|userid|openid|unionid|email|webhook|hostname|internalhost|ipaddress|home(dir)?$|账号|密码|密钥|邮箱/i
const normalized=k=>k.replace(/[^a-z0-9\u3400-\u9fff]/gi,'')
const mailPattern=/[a-z0-9.!#$%&'*+/=?^_{}|~-]+@[a-z0-9.-]+\.[a-z]{2,}/gi
const patterns=[
 /-----BEGIN [^\r\n-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n-]*PRIVATE KEY-----|$)/gi,
 /\b(?:authorization|(?:set-)?cookie)\s*[:=][^\r\n]*/gi,
 /(?:["']?(?:pass(?:word|wd)?|user(?:name|id)?|account|api[_-]?key|(?:app[_-]?)?secret|(?:access[_-]?|refresh[_-]?)?token|账号|密码|密钥|邮箱)["']?\s*[:=：]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)/gi,
 /(?:https?|wss?|ftp|ssh|postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?):\/\/[^\s<>"']+/gi,
 /\b(?:bearer|basic)\s+[a-z0-9+/=._~-]+/gi,
 /(?:[a-z]:[\\/](?:users|documents and settings)[\\/]|\/(?:home|Users)\/)[^\\/\s"']+/gi,
 /\\\\[^\\\s]+\\[^\s"']+/g,
 mailPattern,
 /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,

 /\b(?:[\w-]+\.)+(?:local|internal|lan|corp|intranet|localhost|home|test)\b|\blocalhost\b/gi,
 /\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ou_|on_|oc_)[a-z0-9_-]+|\beyJ[\w-]+\.[\w-]+\.[\w-]+/gi
]
// Keys repeat thousands of times in large exports. Memoize *only for this pass*
// (not across owners/exports), including redacted results; no raw values leave the worker.
export function scrub(value,key=''){
 const keys=new Map(), small=new Map()
 function text(input){
   if(small.has(input))return small.get(input)
   let s=input
   if(s.includes(':'))s=s.replace(/(?<![a-z0-9:])(?:[a-f\d]{0,4}:){2,7}[a-f\d]{0,4}(?:%[\w.-]+)?(?![a-z0-9:])/gi,m=>isIP(m)===6?MASK:m)
   for(const re of patterns){
     // The email pattern requires an @. Avoid scanning long opaque host IDs and words
     // for a mailbox that cannot occur. Rule order/replacement semantics are unchanged.
     if(re===mailPattern && !s.includes('@'))continue
     s=s.replace(re,MASK)
   }
   if(input.length<=128 && small.size<512)small.set(input,s)
   return s
 }
 function visit(v,k){
   if(v==null)return v
   let classified=keys.get(k)
   if(!classified){classified={mask:sensitive.test(normalized(k)),safe:text(k)};if(keys.size<256)keys.set(k,classified)}
   if(classified.mask)return MASK
   if(Array.isArray(v))return v.map(x=>visit(x,''))
   if(typeof v==='object'){
     const out=Object.create(null)
     for(const [name,child] of Object.entries(v)){
       let safe=keys.get(name)?.safe??text(name)
       while(Object.hasOwn(out,safe))safe+='_'
       out[safe]=visit(child,name)
     }
     return out
   }
   return typeof v==='string'?text(v):v
 }
 return visit(value,key)
}
