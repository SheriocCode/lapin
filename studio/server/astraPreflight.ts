import { isDeepStrictEqual } from 'node:util'
import { batchPreflight,checkedBuilding,serviceSpelling,values,verified,type Target } from './astraBatchPreflight.ts'
import { batchDetail,batchProblem,markFailure } from './astraFailure.ts'
import { Problem,record } from './policy.ts'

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

type Args=Record<string,unknown>
type Read=()=>Promise<unknown>

export function astraPreflight(nodes?:Read){
  const batch=batchPreflight()
  let pending:{building:string;index:number;error:Problem}|{building:string;direct:Args;spelling:string}|undefined
  let used=false
  let accepted:{building:string;service:string;index?:number}|undefined
  let target:Target|undefined
  return {
    // A comparison alone never changes the turn's permission to execute.
    async recheckBatch(...args:Parameters<typeof batch.recheck>){return !!await batch.recheck(...args)},
    async check(call:Args,args:Args,catalogueOf:Read,serial:()=>boolean,name=call.command){
      const previous=pending
      pending=undefined
      if(previous&&'index' in previous){
        const match=nodes&&await batch.recheck(previous.error,call,catalogueOf,nodes,serial)
        batch.clear()
        if(!match||match.building!==previous.building||!serial())throw invalid()
        accepted={...match,index:previous.index}
        return
      }
      batch.clear()
      // Never send a second creation under another spelling of the tool call.
      if(used&&!previous&&(name===command||name==='edit.batch'&&Array.isArray(args.steps)&&
        args.steps.some(step=>record(step)&&step.command===command)))throw invalid()
      if(!previous&&name==='edit.batch'){
        try{return await batch.check(call,args,catalogueOf,serial)}
        catch(error){
          const offer=!used&&nodes&&await batch.offer(error,nodes,serial)
          if(!offer||!serial())throw error
          pending=offer
          used=true
          const hint=batchProblem(batchDetail(offer.error)!,'service_rejected',400)
          hint.message+=' 请用 lapin_catalogue 查询 mep.createSystem，仅将该步 service 的 ASCII 字母大小写改为目录中的精确拼写，不得更换服务，保持其他字段与顺序，单独用完整批次重试一次。无法确定请停止，本轮将回滚。'
          return hint
        }
      }
      const value=name===command&&Object.hasOwn(args,'service')?args.service:undefined
      if(!previous&&(typeof value!=='string'||values.includes(value)))return
      if(call.command!==command||typeof value!=='string'||!simple(call,args)||!serial()||used&&!previous)throw invalid()
      if(!verified(await catalogueOf())||!serial())throw invalid()
      const spelling=previous?.spelling??serviceSpelling(value)
      if(!spelling||previous&&value!==spelling)throw invalid()
      const building=nodes&&checkedBuilding(await nodes())
      if(!building||!serial())throw invalid()
      if(previous){
        if(previous.building!==building||!isDeepStrictEqual({...args,service:null},previous.direct))throw invalid()
        accepted={building,service:value}
        return
      }
      pending={building,spelling,direct:{...args,service:null}}
      used=true
      // Only this return path is recoverable. A throw, including an identical
      // editor error, always follows the normal abort path.
      return markFailure(new Problem(`mep.createSystem 失败，未发送。service 区分大小写，可选 ${values.join('、')}。请用 lapin_catalogue 的 filter 填 mep.createSystem，仅将 service 的 ASCII 字母大小写改为目录中的精确拼写，不得更换服务，单独重试一次。无法确定请停止，本轮将回滚。`),'service_rejected')
    },
    beforeSend(serial:()=>boolean){
      if(used&&!serial())throw invalid()
    },
    async afterEdit(result:unknown,serial:()=>boolean){
      if(accepted){
        const {building,index,service}=accepted
        accepted=undefined
        const created=index===undefined?result:Array.isArray(result)&&result[index]
        if(!record(created)||typeof created.id!=='string')throw invalid()
        target={building,id:created.id,service}
      }
      // Validate the actual pair after every write, including indirect changes.
      if(target&&(!nodes||!checkedBuilding(await nodes(),undefined,target)||!serial()))throw invalid()
    },
    requireCorrection(){
      if(pending&&'error' in pending)throw pending.error
      if(pending)throw markFailure(new Problem('机电系统参数尚未改正，本轮未保留修改。',409),'service_rejected')
    }
  }
}
