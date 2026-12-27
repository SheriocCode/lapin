import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { InputSet, Project } from '../../ui/src/modules/scan/production/types.ts'
import { type DirectService, modelingGoal } from './direct.ts'
import { insist, record } from './policy.ts'
import { draftInputs, sourceGuard } from './scanInputs.ts'
import type { Store } from './store.ts'

// Installed in-process only. The normal server has no multi-scan producer.
// Grants are independent of the variable used by the single-scan CLI.
export type MultiProducer={
  readonly grants:ReadonlyArray<{
    project:string;set:string;id:string;digest:string;revision:number;role:'primary'|'reference';signal:AbortSignal
  }>
  run:(work:string,signal:AbortSignal,goal:string)=>Promise<{digest:string;elements?:string[]}[]>
}
type Ticket={
  project:Project;set:InputSet;goal:string;token:string;stop:AbortController
  deadline:number;running:boolean;check:()=>void;signal:AbortSignal
}

function exact(data:Record<string,unknown>,keys:string[]) {
  insist(Object.keys(data).length===keys.length&&keys.every(k=>Object.hasOwn(data,k)),'请重新核对本次委托范围。',403)
}

export class MultiCommission {
  private readonly store:Store
  private readonly direct:DirectService
  private readonly producer?:MultiProducer
  private ticket?:Ticket
  private expiry?:ReturnType<typeof setTimeout>
  constructor(store:Store,direct:DirectService,producer?:MultiProducer){
    this.store=store
    this.direct=direct
    this.producer=producer
  }

  private grant(p:Project,set:InputSet,item:InputSet['items'][number]){
    return this.producer?.grants.find(g=>g.project===p.id&&g.set===set.id&&g.id===item.id&&
      g.role===item.role&&g.revision===item.revision&&g.digest===item.digest&&!g.signal.aborted)
  }

  // Never return a token, a path or the local grant table in shared state.
  status(p:Project) {
    if(!this.producer)return
    return (this.store.data.inputSets?.[p.id]??[]).map(set=>({
      set:set.id,allowed:set.items.filter(i=>this.grant(p,set,i)).map(i=>i.id)
    }))
  }

  authorize(p:Project,data:Record<string,unknown>) {
    exact(data,['project','inputSet','scope','selection','goal','confirm'])
    insist(this.producer&&data.project===p.id&&data.scope==='multi-draft'&&data.confirm===true,
      '本次多源建模尚未获准。',403)
    const goal=modelingGoal(data.goal)
    const inputs=draftInputs(this.store,p,data.inputSet)
    const set=inputs.inputSnapshot, rows=data.selection
    insist(set.items.length>=2&&Array.isArray(rows)&&rows.length===set.items.length,
      '请逐份确认整张清单，不会改用主点云。',403)
    const grants=set.items.map((item,index)=>{
      const row=rows[index]
      insist(record(row),'缺少资料确认。',403)
      exact(row,['id','digest','revision','role'])
      const grant=this.grant(p,set,item)
      insist(grant&&row.id===item.id&&row.digest===item.digest&&row.revision===item.revision&&row.role===item.role,
        '第 '+(index+1)+' 份资料的范围或许可已变化。',403)
      return grant
    })
    const guard=sourceGuard(this.store,p,inputs,true)
    insist(!this.ticket?.running&&!this.direct.active&&!this.direct.attaching,'已有委托正在执行。',409)
    const stop=new AbortController()
    const signal=AbortSignal.any([stop.signal,...grants.map(g=>g.signal)])
    const check=()=>{
      insist(!signal.aborted,'本次委托已撤销。',409)
      insist(this.store.project(p.id)===p&&isDeepStrictEqual(this.store.data.inputSets?.[p.id]?.find(s=>s.id===set.id),set)&&
        set.items.every((item,i)=>this.grant(p,set,item)===grants[i]),'资料或许可已变化，请重新确认。',409)
      guard.check()
    }
    check()
    this.clear()
    const token=randomUUID(),lifetime=5*60_000,deadline=Date.now()+lifetime
    this.ticket={project:p,set,goal,token,stop,signal,check,deadline,running:false}
    this.expiry=setTimeout(()=>this.clear(),lifetime)
    this.expiry.unref()
    return {token,deadline}
  }

  private find(p:Project,data:Record<string,unknown>){
    exact(data,['project','token'])
    const ticket=this.ticket
    insist(ticket&&p===ticket.project&&data.project===p.id&&data.token===ticket.token,'本次确认已失效，请重新核对。',409)
    return ticket
  }

  revoke(p:Project,data:Record<string,unknown>){
    this.find(p,data)
    this.clear()
  }

  clear(){
    clearTimeout(this.expiry)
    const ticket=this.ticket
    this.ticket=undefined
    ticket?.stop.abort()
  }

  async launch(p:Project,data:Record<string,unknown>,signal:AbortSignal) {
    const ticket=this.find(p,data), producer=this.producer
    insist(producer&&!ticket.running&&!this.direct.active,'委托已启动或当前不可用。',409)
    ticket.running=true
    const active=AbortSignal.any([signal,ticket.signal])
    const beforeStart=()=>{
      insist(!active.aborted&&Date.now()<ticket.deadline,'委托已取消或确认已过期。',409)
      ticket.check()
    }
    try{
      beforeStart()
      const request={project:p.id,inputSet:ticket.set.id,scope:'local-draft',selection:ticket.set.items}
      return await this.direct.deliverLocal(this.store,p,request,ticket.goal,active,(work,stop)=>{
        // Staging may take minutes. Recheck immediately before invoking the producer.
        beforeStart()
        stop.throwIfAborted()
        clearTimeout(this.expiry)
        return producer.run(work,stop,ticket.goal)
      })
    }finally{
      if(this.ticket===ticket)this.clear()
    }
  }
}
