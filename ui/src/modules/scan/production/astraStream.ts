import type { AstraStep } from './types'
import { studioFetch } from '../../../engine/studio'

export type Update={cloudView:import('./types').CloudViewRequest}|{traceId:string;ready:boolean}|{step:AstraStep}|{activity:string;actions:number}|{text:string}|{delta:string}
export async function readAstraStream(response:Response,onUpdate:(frame:Update)=>void){
  if(!response.ok)throw Error((await response.json()).error||'Astra 请求失败。')
  if(!response.body||!response.headers.get('Content-Type')?.startsWith('application/x-ndjson'))
    throw Error('工程服务尚未支持实时输出，请重新打开开发版。')
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer=''
  try{
    while(true){
      const {done,value}=await reader.read()
      if(done)throw Error('Astra 连接已中断，请核对本轮结果。')
      buffer+=value
      let end
      while((end=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,end)
        buffer=buffer.slice(end+1)
        if(!line.trim())continue
        const frame=JSON.parse(line)
        if(frame.error)throw Error(frame.error)
        if(frame.done===true)return
        if(frame.cloudView||typeof frame.traceId==='string'||Number.isInteger(frame.step?.index)||typeof frame.activity==='string'||typeof frame.text==='string'||typeof frame.delta==='string')onUpdate(frame)
      }
    }
  }finally{await reader.cancel().catch(()=>{})}
}

export async function sendAstra(live:boolean,data:object,signal:AbortSignal,onUpdate:(frame:Update)=>void){
  const response=await studioFetch(live?'/api/direct/turn':'/api/direct/chat',{signal,method:'POST',
    headers:{'X-Lapin-Studio':'1','Content-Type':'application/json','Accept':'application/x-ndjson'},
    body:JSON.stringify(data)})
  await readAstraStream(response,onUpdate)
}
