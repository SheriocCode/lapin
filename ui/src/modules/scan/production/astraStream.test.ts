import { expect,it } from 'vitest'
import { readAstraStream } from './astraStream'

function stream(text:string){
  return new Response(new ReadableStream({
    start(controller){
      for(const byte of new TextEncoder().encode(text))controller.enqueue(Uint8Array.of(byte))
      controller.close()
    }
  }),{headers:{'Content-Type':'application/x-ndjson; charset=utf-8'}})
}
it('decodes split UTF-8, updates and replacement text before success',async()=>{
  const frames=[{traceId:'turn',ready:true},{step:{index:0,kind:'message',text:'正在检查'}},{activity:'读取模型',actions:0},{delta:'入口'},{delta:'柱'},{text:'入口圆柱'}]
  const seen:unknown[]=[]
  await readAstraStream(stream([...frames,{done:true}].map(x=>JSON.stringify(x)+'\n').join('')),e=>seen.push(e))
  expect(seen).toEqual(frames)
})
it('distinguishes an incomplete response from a completed turn',async()=>{
  await expect(readAstraStream(stream('{"delta":"核对"}\n'),()=>{})).rejects.toThrow('连接已中断')
  await expect(readAstraStream(stream('{"error":"模型已变化"}\n'),()=>{})).rejects.toThrow('模型已变化')
  await expect(readAstraStream(new Response('{"error":"已切换"}',{status:409}),()=>{})).rejects.toThrow('已切换')
})
