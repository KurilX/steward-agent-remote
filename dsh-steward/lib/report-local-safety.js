// Steward's local report gate. No model sees the raw contents, and a derivative is
// permitted only when every change made by the existing scrubber is explainable by
// this explicit policy. This is not a catch-all conversion or removal of DLP rules.
import {isIP} from 'node:net'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {scrub} from './scrub.js'

const mask='[REDACTED]'
const mail=String.raw`[a-z0-9.!#$%&'*+/=?^_{}|~-]+@[a-z0-9.-]+\.[a-z]{2,}`
const privateV4=value=>{
  if(isIP(value)!==4)return false
  const [a,b]=value.split('.').map(Number)
  return a===10||a===127||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===169&&b===254)
}
const complex=/[<>\\{}`]|!\[|\[[^\]\r\n]*\]\s*(?:\(|\[|:)|(?:^|\n)\s*\[[^\]\r\n]+\]\s*:|&(?:#[\da-fx]+|\w{2,16});|(?:[a-z][a-z\d+-]+):\/\//i
const hard=/---+BEGIN|secret|credential|passwd|password|api[\s_-]*key|access[\s_-]*key|token|cookie|bearer|session[\s_-]*key|private[\s_-]*key|authorization|密钥|令牌|口令|密码|凭据|授权码|身份证|银行卡/i
const opaque=/[A-Za-z0-9+/_=-]{48,}/
const receipt=/^[A-Za-z0-9_-]{1,240}$/
export const validReceiptId=id=>typeof id==='string'&&receipt.test(id)

export function inspectLocalText(name,text,includeCopy=false) {
  if(!text||text.includes('\0'))return {kind:'blocked'}
  const scanned=scrub(text)
  if(scanned===text)return {kind:'clear'}
  if(!['.txt','.md'].includes(path.extname(name).toLowerCase())||hard.test(text)||
      complex.test(text.replaceAll(mask,''))||opaque.test(text)||/[\u200b-\u200f\u202a-\u202e\u2060-\u2069]/.test(text))
    return {kind:'blocked'}
  const candidate=text.replace(new RegExp('(?:邮箱)\\s*[:=：]\\s*'+mail,'gi'),mask)
    .replace(new RegExp(mail,'gi'),mask)
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g,m=>privateV4(m)?mask:m)
  // Do not automatically publish classifications or unparsed secrets alongside masked fields.
  const riskyRemaining=/\b(?:\d[\s().-]?){8,}\d\b|(?:账号|手机号|电话号码|电话|证件|bank|passport|phone|account)\s*[:=：]/i
  if(candidate!==scanned||candidate===text||scrub(candidate)!==candidate||scrub(candidate.normalize('NFKC'))!==candidate.normalize('NFKC')||riskyRemaining.test(candidate)||
      candidate.split(/\r\n|\r|\n/).length!==text.split(/\r\n|\r|\n/).length)
    return {kind:'blocked'}
  return {kind:'derivable',proof:createHash('sha256').update(candidate).digest('hex'),...(includeCopy?{sanitized:candidate}:{})}
}

