import { isDeepStrictEqual } from 'node:util'
import catalogue from '../../engine/src/Platform/Lapin.Protocol/catalogue.json' with {type:'json'}
import { batchProblem,markFailure } from './astraFailure.ts'
import { record,Problem } from './policy.ts'

type Args=Record<string,unknown>
type Read=()=>Promise<unknown>
const system='mep.createSystem'
const definition=catalogue.commands.find(item=>item.name===system)
const service:{type?:string;values?:string[];default?:string}|undefined=definition?.args.find(arg=>arg.name==='service')
export const values=service?.values??[]

function matches(active:unknown,name:string){
  if(!record(active)||active.format!==catalogue.format||!Array.isArray(active.commands))return false
  const entries=active.commands.filter(item=>record(item)&&item.name===name)
  const expected=catalogue.commands.filter(item=>item.name===name)
  return expected.length===1&&entries.length===1&&isDeepStrictEqual(entries[0],expected[0])
}

export function verified(active:unknown){
  return matches(active,system)&&service?.type==='str'&&service.default==='heating'&&values.includes('heating')&&
    values.length===11&&new Set(values).size===11&&values.every(value=>/^[a-z][a-zA-Z]{0,31}$/.test(value))
}

// Only compare against the verified catalogue. Never rewrite the submitted call.
export function serviceSpelling(value:string){
  if(!/^[A-Za-z]{1,32}$/.test(value)||values.includes(value))return
  const lower=value.toLowerCase()
  const candidates=values.filter(item=>item.toLowerCase()===lower)
  if(candidates.length===1)return candidates[0]
}

function structural(step?:number,reason:'invalid_structure'|'nested_batch'='invalid_structure'){
  return batchProblem({stage:'preflight',reason,...step?{step}:{}},'invalid_arguments',400)
}

// CoreModule treats absent or non-object step args as {}. CommandCatalogue
// coerces primitives. Do not validate references against a pre-batch snapshot.
function inspect({steps,label}:Args){
  if(!Array.isArray(steps)||!steps.length||label!=null&&typeof label!=='string')throw structural()
  let rejected:number|undefined
  for(const [index,item] of steps.entries()){
    if(!record(item)||typeof item.command!=='string'||!item.command.trim())throw structural(index+1)
    if(item.command==='edit.batch')throw structural(index+1,'nested_batch')
    if(item.command===system&&record(item.args)&&typeof item.args.service==='string'&&!values.includes(item.args.service))
      rejected??=index+1
  }
  return rejected
}

const only=(obj:Args,...keys:string[])=>Object.keys(obj).every(key=>keys.includes(key))
const text=(s:unknown)=>typeof s==='string'&&!/[\uD800-\uDFFF]/u.test(s)

// A narrow subset for correction, never a restriction on normal edits.
// Count all key tokens after parsing to catch duplicate (including escaped) keys.
function candidate(call:Args,index:number){
  if(call.command!=='edit.batch'||!only(call,'command','args')||typeof call.args!=='string')return
  let args:unknown
  try{args=JSON.parse(call.args)}catch{return}
  if(!record(args)||!only(args,'steps','label')||!Array.isArray(args.steps)||args.steps.length>2||
    args.label!=null&&!text(args.label))return
  let keys=Object.keys(args).length
  let floor:string|undefined
  for(const [i,item] of args.steps.entries()){
    if(!record(item)||!only(item,'command','args')||!record(item.args))return
    const a=item.args
    keys+=2+Object.keys(a).length
    if(i===index){
      if(item.command!==system||!only(a,'service','name')||typeof a.service!=='string'||!a.service.trim()||
        !text(a.service)||a.name!=null&&!text(a.name))return
    }else{
      if(item.command!=='storey.update'||!only(a,'id','name','height')||typeof a.id!=='string'||!a.id||
        !text(a.id)||'name' in a&&!text(a.name)||'height' in a&&
        (typeof a.height!=='number'||!Number.isFinite(a.height)||a.height<=0))return
      floor=a.id
    }
  }
  if(call.args.match(/"(?:[^"\\]|\\.)*"\s*:?/g)?.filter(token=>token.endsWith(':')).length!==keys)return
  const target:unknown=args.steps[index]
  if(!record(target)||!record(target.args)||typeof target.args.service!=='string')return
  const value=target.args.service
  target.args.service=null
  return {value,floor,args}
}

// BUG-016. Read the live graph including earlier edits on this same socket.
export type Target={building:string;id:string;service:string}
export function checkedBuilding(graph:unknown,floor?:string,target?:Target){
  if(!record(graph)||!Array.isArray(graph.nodes)||!Array.isArray(graph.relations))return
  const nodes=new Map<string,string>()
  let building:string|undefined,linked=false
  for(const n of graph.nodes){
    if(!record(n)||typeof n.id!=='string'||!n.id.trim()||nodes.has(n.id)||typeof n.type!=='string'||!n.type.trim())return
    if(n.type==='IfcBuilding'){
      if(building)return
      building=n.id
    }
    if(n.type==='IfcDistributionSystem'&&(!target||n.id!==target.id||!record(n.props)||n.props.service!==target.service))return
    nodes.set(n.id,n.type)
  }
  if(!building||floor&&nodes.get(floor)!=='IfcBuildingStorey')return
  for(const r of graph.relations){
    if(!record(r)||typeof r.class!=='string'||!r.class.trim()||typeof r.relating!=='string'||
      !nodes.has(r.relating)||!Array.isArray(r.related)||
      !r.related.every((id:unknown)=>typeof id==='string'&&nodes.has(id)))return
    if(r.class==='IfcRelServicesBuildings'){
      if(!target||linked||r.relating!==target.id||r.related.length!==1||r.related[0]!==building)return
      linked=true
    }
  }
  if(target&&(!linked||building!==target.building||nodes.get(target.id)!=='IfcDistributionSystem'))return
  return building
}

export function batchPreflight(){
  let pending:{error:Problem;index:number;before:NonNullable<ReturnType<typeof candidate>>}|undefined
  return {
    clear(){pending=undefined},
    async check(call:Args,args:Args,catalogueOf:Read,serial:()=>boolean){
      const step=inspect(args)
      if(!step)return
      const single=serial()
      const active=await catalogueOf()
      if(!verified(active))throw markFailure(new Problem('无法核实机电系统目录，本批次未发送。'),'invalid_arguments')
      const error=batchProblem({stage:'preflight',reason:'service_rejected',step},'service_rejected',400)
      const before=candidate(call,step-1)
      if(single&&serial()&&before&&serviceSpelling(before.value)&&matches(active,'edit.batch')&&
        (!before.floor||matches(active,'storey.update')))pending={error,index:step-1,before}
      throw error
    },
    // Only the actual local throw can be checked, never a wire/trace diagnostic.
    async offer(error:unknown,nodes:Read,serial:()=>boolean){
      const state=pending
      if(!state||state.error!==error||!serial())return
      const building=checkedBuilding(await nodes(),state.before.floor)
      if(building&&state===pending&&serial())return {building,index:state.index,error:state.error}
    },
    async recheck(error:unknown,call:Args,catalogueOf:Read,nodes:Read,serial:()=>boolean){
      const state=pending
      if(!state||state.error!==error||!serial())return false
      const after=candidate(call,state.index)
      if(!after||after.value!==serviceSpelling(state.before.value)||!isDeepStrictEqual(after.args,state.before.args))return false
      const active=await catalogueOf()
      if(!verified(active)||!matches(active,'edit.batch')||after.floor&&!matches(active,'storey.update')||!serial())return false
      const building=checkedBuilding(await nodes(),after.floor)
      return building&&state===pending&&serial()?{building,service:after.value}:false
    }
  }
}
