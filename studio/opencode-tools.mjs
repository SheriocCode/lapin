// Local stdio MCP endpoint for one consultation. No access to model files or publication.
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { existsSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs'
import { consultationTools } from './server/consultationTools.mjs'

const folder=resolve(process.argv[2])
const request=JSON.parse(readFileSync(join(folder,'request.json'),'utf8'))
const {list,respond}=consultationTools(request,
  ()=>existsSync(join(folder,'proposal.json')),
  args=>writeFileSync(join(folder,'proposal.json'),JSON.stringify(args),{flag:'wx'}))
for await (const line of createInterface({input:process.stdin})) {
  let call
  try {
    call=JSON.parse(line)
    if (call.id==null) continue
    const answer=respond(call.method,call.params)
    if(call.method==='tools/call'&&list.some(t=>t.name===call.params?.name)) {
      const event={name:call.params.name,time:Date.now(),ok:!answer.isError}
      // Only known tool names and fixed diagnostics, never arguments or evidence.
      if(answer.isError)event.reason=JSON.parse(answer.content[0].text)
      appendFileSync(join(folder,'events.jsonl'),JSON.stringify(event)+'\n')
    }
    console.log(JSON.stringify({jsonrpc:'2.0',id:call.id,...(answer===undefined?{error:{code:-32601,message:'Method not found'}}:{result:answer})}))
  } catch {
    if (call?.id!=null) console.log(JSON.stringify({jsonrpc:'2.0',id:call.id,error:{code:-32603,message:'Could not process this request.'}}))
  }
}
