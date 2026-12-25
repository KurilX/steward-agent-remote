// File-specific adapter: a platform rejection does not authorize resubmission or redaction.
const contentCodes=new Set([230022,230028])
const permissionCodes=new Set([99991663,99991664,99991672,230013,230017,230018,230027,230035])
function reason(code,status){
  if(status!==undefined&&!(Number.isInteger(status)&&status>=200&&status<500))return null
  if([408,425,429].includes(status))return null
  if(typeof code==='string'&&/^\d{1,9}$/.test(code))code=Number(code)
  if(contentCodes.has(code))return 'content'
  if(permissionCodes.has(code)||status===401||status===403)return 'permission'
  return null
}
export class ReportFileRejection extends Error{
  constructor(reason){super('飞书明确拒绝附件');this.reason=reason}
}
export async function reportPlatformStep(request){
  let response
  try{response=await request()}catch(e){
    const why=reason(e?.response?.data?.code,e?.response?.status)
    if(why)throw new ReportFileRejection(why)
    throw Error('飞书文件请求未确认')
  }
  const why=reason(response?.code)
  if(why)throw new ReportFileRejection(why)
  return response
}
