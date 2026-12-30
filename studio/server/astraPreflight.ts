import { isDeepStrictEqual } from 'node:util'
import { batchPreflight,values,verified } from './astraBatchPreflight.ts'
import { markFailure } from './astraFailure.ts'
import { Problem } from './policy.ts'

const command='mep.createSystem'

function invalid(){
  return markFailure(new Problem('无法确认机电系统参数，请重新核对命令目录。'),'invalid_arguments')
}

// Restrict correction to the flat, verifiable subset. JSON.parse keeps only the
// last duplicate key. Count key tokens in the already parsed, flat JSON too.
function simple(call:Record<string,unknown>,args:Record<string,unknown>){
  const keys=Object.keys(args)
  return Object.keys(call).length===2&&Object.hasOwn(call,'command')&&Object.hasOwn(call,'args')&&
    typeof call.args==='string'&&keys.every(key=>key==='service'||key==='name')&&
    (args.name==null||typeof args.name==='string'&&!/[\uD800-\uDFFF]/u.test(args.name))&&
    call.args.match(/"(?:[^"\\]|\\.)*"\s*:?/g)?.filter(token=>token.endsWith(':')).length===keys.length
}

export function astraPreflight(){
  const batch=batchPreflight()
  let pending:Record<string,unknown>|undefined
  let used=false
  return {
    recheckBatch:batch.recheck,
    async check(call:Record<string,unknown>,args:Record<string,unknown>,catalogueOf:()=>Promise<unknown>,serial:()=>boolean,name=call.command){
      batch.clear()
      if(!pending&&name==='edit.batch')return batch.check(call,args,catalogueOf,serial)
      const value=call.command===command&&Object.hasOwn(args,'service')?args.service:undefined
      if(!pending&&(typeof value!=='string'||values.includes(value)))return
      if(typeof value!=='string'||!value.trim()||!simple(call,args)||!serial()||used&&!pending)throw invalid()
      if(!verified(await catalogueOf())||!serial())throw invalid()
      if(pending){
        if(!values.includes(value)||!isDeepStrictEqual({...args,service:null},pending))throw invalid()
        pending=undefined
        return
      }
      pending={...args,service:null}
      used=true
      // Only this return path is recoverable. A throw, including an identical
      // editor error, always follows the normal abort path.
      return markFailure(new Problem(`mep.createSystem 失败，未发送。service 区分大小写，可选 ${values.join('、')}。请用 lapin_catalogue 的 filter 填 mep.createSystem，核对委托后仅改 service，单独重试一次。无法确定请停止，本轮将回滚。`),'service_rejected')
    },
    requireCorrection(){
      if(pending)throw markFailure(new Problem('机电系统参数尚未改正，本轮未保留修改。',409),'service_rejected')
    }
  }
}
