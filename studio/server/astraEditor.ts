import { activeEditorUrl } from '../editor/bridge.ts'
import { nativeFailure,editorFailure,batchDetail,batchProblem,classifyAstraFailure } from './astraFailure.ts'
import { Problem, insist } from './policy.ts'

// One socket per turn. The native step is owned by this connection. On loss
// of the connection Lapin rolls back and broadcasts the inverse changes.
type CommitBase={survey:string;draft:string;base:number;digest:string}
export async function connectAstra(path:string,version:number,signal:AbortSignal,base?:CommitBase){
  const reviewed=new Set<number>()
  let compared=false
  signal.throwIfAborted()
  const ws=new WebSocket(await activeEditorUrl())
  ws.binaryType='arraybuffer'
  let id=0,open=false,committing=false
  let rejectPending:((e:Error)=>void)|undefined
  function close(){if(!committing)ws.close()}
  signal.addEventListener('abort',close,{once:true})
  ws.onclose=ws.onerror=()=>rejectPending?.(editorFailure('编辑器已断开，请核对当前模型。',409,'editor_connection'))
  async function call<T=unknown>(method:string,params:object={}){
    insist(!rejectPending,'上一条原生命令尚未完成。')
    let timer:NodeJS.Timeout|undefined
    try{
      return await new Promise<T>((resolve,reject)=>{
        rejectPending=reject
        timer=setTimeout(()=>{reject(editorFailure('原生编辑器响应超时。',504,'editor_timeout'));ws.close()},90000)
        const key=++id
        const send=()=>ws.send(JSON.stringify({id:key,method,params}))
        ws.onmessage=({data})=>{
          try{
            const b=Buffer.from(data)
            const msg=JSON.parse(b.toString('ascii',0,4)==='LPF1'?b.toString('utf8',8,8+b.readUInt32LE(4)):b.toString('utf8'))
            if(msg.event||msg.id!==key)return
            if(msg.error)reject(nativeFailure(msg.error,{method,params,code:msg.code,
              batchFailure:msg.result==null?msg.batchFailure:undefined}))
            else resolve(msg.result)
          }catch{reject(new Problem('编辑器返回数据异常。'))}
        }
        if(ws.readyState===WebSocket.CONNECTING)ws.onopen=send
        else if(ws.readyState===WebSocket.OPEN)send()
        else reject(editorFailure('编辑器已断开。',409,'editor_connection'))
      })
    }finally{clearTimeout(timer);rejectPending=undefined}
  }
  const op=<T=unknown>(op:string,extra:object={})=>call<T>('project.astra',{path,version,op,...extra})
  try{signal.throwIfAborted();await op('check')}catch(e){close();signal.removeEventListener('abort',close);throw e}
  return {
    nodes:()=>op<{nodes:{id:string;name:string;type:string}[];relations:{relating:string;related:string[]}[]}>('nodes'),
    catalogue:()=>call('session.catalogue'),
    async query(name:string,args:Record<string,unknown>){
      if(name==='history.recent'){
        const result=await op<{steps:{seq:number;canRevert:boolean}[]}>('recent',{args})
        if(JSON.stringify(result).length>=55000)return {error:'历史步骤过大，请指定构件 id 或在编辑器中核对。'}
        for(const step of result.steps)if(step.canRevert)reviewed.add(step.seq)
        return result
      }
      if(name==='version.changes'){
        insist(base,'当前模型还没有可用的提交基准。',409)
        const result=await op<Record<string,unknown>>('changes',base)
        const review={base:base.base,...result}
        if(JSON.stringify(review).length>=55000)return {error:'更改过多，请在版本控制中核对还原范围。'}
        compared=true
        return review
      }
      return op('query',{call:{name,args}})
    },
    async execute(label:string,command:string,args:Record<string,unknown>){
      const revert=command==='history.revert', restore=command==='version.restore'
      if(revert||restore)insist(!open,'还原必须是本轮第一项编辑。',409)
      if(revert)insist(typeof args.seq==='number'&&reviewed.has(args.seq),'请先核对可还原的历史步骤。',409)
      if(restore)insist(base&&compared&&args.base===base.base,'请先核对最近一次提交及更改。',409)
      signal.throwIfAborted()
      if(!open){
        try{await op('begin',{label:'Astra · '+label});open=true}
        catch(e){
          if(command!=='edit.batch')throw e
          throw batchProblem({stage:'begin'},classifyAstraFailure(e),e instanceof Problem?e.status:409)
        }
      }
      signal.throwIfAborted()
      if(revert)return op('revert',{args})
      if(restore)return op('restore',{...base,args})
      try{return await op('execute',{call:{command,args}})}
      catch(e){
        if(command!=='edit.batch'||batchDetail(e))throw e
        throw batchProblem({stage:'unknown'},classifyAstraFailure(e),e instanceof Problem?e.status:409)
      }
    },
    async finish(){
      signal.throwIfAborted()
      if(!open){await op('check');return}
      committing=true
      try{await call('doc.commit');open=false}finally{committing=false}
    },
    async dispose(){
      signal.removeEventListener('abort',close)
      try{if(open&&ws.readyState===WebSocket.OPEN)await call('doc.rollback')}
      finally{ws.close()}
    }
  }
}
