// One stdio MCP endpoint. Its only connection is to the private pipe created
// for this run. None of the endpoint, request IDs or tool names come from args.
import { randomUUID } from 'node:crypto'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { isAbsolute } from 'node:path'

const endpoint = process.argv[2]
if (!endpoint || !(process.platform === 'win32'
  ? /^\\\\\.\\pipe\\lapin-pilot-[a-f0-9-]{36}$/.test(endpoint)
  : isAbsolute(endpoint) && /\/lapin-pilot-[\w-]+\/session\.sock$/.test(endpoint))) process.exit(1)

const ids = maxItems => ({
  type:'array', items:{type:'string',pattern:'^[A-Za-z0-9-]{1,90}$'}, minItems:1, maxItems, uniqueItems:true,
})
const tool = (name, description, properties = {}) => ({
  name, description, inputSchema:{type:'object', properties, required:Object.keys(properties), additionalProperties:false},
})
const tools = [
  tool('brief', 'Read this QA assignment and the list of target keys. Always call first.'),
  tool('probe', 'Read point-cloud evidence and available trial options for 1–8 target keys. Batch distinct targets.', {keys:ids(8)}),
  tool('trial', 'Test 1–6 compatible option IDs from probe on a local copy. Cite the observable reason in Chinese. Next call compare.',
    {optionIds:ids(6), reason:{type:'string',minLength:1,maxLength:180}}),
  tool('compare', 'Get measured changes and the local acceptance decision for the latest trial. Use before another trial or finish.'),
  tool('finish', 'Hand off observed facts, uncertainties and outstanding checks in concise Chinese. No internal reasoning or publication claims.',
    {summary:{type:'string',minLength:1,maxLength:480}}),
]

const pipe = createConnection(endpoint)
const replies = createInterface({input:pipe})[Symbol.asyncIterator]()
pipe.on('error', () => process.exit(1))
pipe.on('close', () => process.exit(0))
const result = (value, isError = false) => ({content:[{type:'text',text:JSON.stringify(value)}],isError})

async function dispatch(method, params) {
  if (method === 'initialize') return {protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'lapin',version:'1.0'}}
  if (method === 'ping') return {}
  if (method === 'tools/list') return {tools}
  if (method !== 'tools/call') return undefined
  const name = params.name
  if (!tools.some(tool => tool.name === name)) return result('Unknown tool.',true)
  const id = randomUUID()
  const request = JSON.stringify({id,name,input:params.arguments ?? {}})
  if (Buffer.byteLength(request) > 4096) return result('Tool arguments too large.',true)
  pipe.write(request + '\n')
  const reply = JSON.parse((await replies.next()).value)
  if (reply.id !== id) throw new Error('Mismatched reply')
  return reply.error ? result(reply.error,true) : result(reply.value)
}

// Process calls sequentially even when the client sends several in one turn.
for await (const line of createInterface({input:process.stdin})) {
  let call
  try {
    call = JSON.parse(line)
    if (call.id == null) continue
    const answer = await dispatch(call.method,call.params ?? {})
    console.log(JSON.stringify({jsonrpc:'2.0',id:call.id,...(answer === undefined
      ? {error:{code:-32601,message:'Method not found'}} : {result:answer})}))
  } catch {
    if (call?.id != null) console.log(JSON.stringify({jsonrpc:'2.0',id:call.id,error:{code:-32603,message:'Tool request failed.'}}))
  }
}
pipe.end()
