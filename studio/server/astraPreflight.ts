import { isDeepStrictEqual } from 'node:util'
import catalogue from '../../engine/src/Platform/Lapin.Protocol/catalogue.json' with {type:'json'}
import { markFailure } from './astraFailure.ts'
import { Problem,record } from './policy.ts'

const command='mep.createSystem'
const definitions=catalogue.commands.filter(item=>item.name===command)
const service:{type?:string;values?:string[];default?:string}|undefined=definitions[0]?.args.find(arg=>arg.name==='service')
const values=service?.values??[]

function verified(active:unknown){
  if(!record(active)||active.format!==catalogue.format||!Array.isArray(active.commands))return false
  const entries=active.commands.filter(item=>record(item)&&item.name===command)
  return definitions.length===1&&entries.length===1&&isDeepStrictEqual(entries[0],definitions[0])&&
    service?.type==='str'&&service.default==='heating'&&values.includes('heating')&&
    values.length===11&&new Set(values).size===11&&values.every(value=>/^[a-z][a-zA-Z]{0,31}$/.test(value))
}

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
  let pending:Record<string,unknown>|undefined
  let used=false
  return {
    async check(call:Record<string,unknown>,args:Record<string,unknown>,catalogueOf:()=>Promise<unknown>,serial:()=>boolean){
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
