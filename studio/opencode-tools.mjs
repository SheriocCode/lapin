// Local stdio MCP endpoint for one consultation. No access to model files or publication.
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { existsSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs'

const folder=resolve(process.argv[2])
const request=JSON.parse(readFileSync(join(folder,'request.json'),'utf8'))
const number=(description,min,max)=>({type:'number',description,minimum:min,maximum:max})
const kinds=['wall','slab','door','window','opening','column','beam']
const plan={
  name:'submit_plan',description:'Submit one BIM plan for local validation. Only set parameters explicitly requested. Distances are millimetres except minLengthM. Cannot approve or publish.',
  inputSchema:{type:'object',properties:{
    title:{type:'string',description:'Short Chinese title for this task, no measurements or invented results.'},
    kinds:{type:'array',description:'Requested element types. Leave empty to keep existing types.',items:{type:'string',enum:kinds}},
    densityMm:number('Voxel size',10,100), thicknessMm:number('Assumed single-sided wall thickness',30,1500),
    toleranceMm:number('P95 tolerance',1,300),confidencePct:number('Minimum confidence percent',0,100),
    coveragePct:number('Minimum covered surface percent',0,100),minLengthM:number('Shortest wall, metres',0,20),
    split:{type:'boolean',description:'Separate architectural and structural selection branches.'},
    orthogonal:{type:'boolean',description:'Manhattan orthogonal constraint.'},
    comment:{type:'string',description:'One concise Chinese explanation of the plan. No claims of completion.'},
  },required:['title','kinds'],additionalProperties:false},
}
const elements=request.type==='review'?request.context.elements:[]
const editable=request.context.canPropose===true
const canRegularize=e=>editable&&e.kind==='slab'&&e.canRegularize===true
const openings=['door','window','opening']
const edits={
  key:{type:'string',enum:elements.map(e=>e.key)},
  ...editable&&{omit:{type:'boolean',description:'只在用户明确要求时建议排除此构件。'}},
  ...editable&&elements.some(e=>e.kind==='wall')&&{
    thicknessMm:number('墙厚，毫米',30,1500),
    baseMm:number('墙底标高，毫米',-100000000,100000000),
    topMm:number('墙顶标高，毫米',-100000000,100000000),
  },
  ...editable&&elements.some(e=>openings.includes(e.kind))&&{kind:{type:'string',enum:openings}},
  ...elements.some(canRegularize)&&{regularize:{type:'boolean',enum:[true],
    description:'仅建议在本地试算指定楼板的板边规整。单独提交，不填轮廓坐标。'}},
  comment:{type:'string',minLength:1,maxLength:500,description:'简短的中文修改依据'},
}
const revision={
  name:'submit_revision',description:'读取复测依据后，所有角色都必须用此工具提交答复。'+
    (editable?'可附修改建议，交由人审查。没有修改建议时只填答复。':'只读角色只填答复，不得提出修改。'),
  inputSchema:{type:'object',properties:{
    comment:{type:'string',minLength:1,maxLength:2500,description:'用简洁中文写结论、构件编号、关键数值和建议。避免英文变量名、代码、转义换行。不得宣称已执行。'},
    changes:{type:'array',maxItems:editable?elements.length:0,description:editable?'可选，仅限已读证据的构件。':'省略或留空数组。',
      items:{type:'object',properties:edits,required:['key'],additionalProperties:false}},
  },required:['comment'],additionalProperties:false},
}
const inspect={
  name:'evidence',description:'读取构件复测依据和几何警告，每次最多 24 个。长度单位为米，覆盖率与置信度为比例。接下来必须调用提交工具。',
  inputSchema:{type:'object',properties:{keys:{type:'array',minItems:1,maxItems:24,items:{type:'string',enum:elements.map(e=>e.key)}}},required:['keys'],additionalProperties:false},
}
const seen=new Set()
const tool=request.type==='review' ? revision : plan
const list=[{name:'brief',description:'首先读取本次任务和角色权限。',inputSchema:{type:'object',properties:{},additionalProperties:false}},...(request.type==='review'?[inspect]:[]),tool]
const result=(x,isError=false)=>({content:[{type:'text',text:JSON.stringify(x)}],isError})
let read=false
function respond(method,params={}) {
  if(method==='initialize') return {protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'lapin',version:'1.0'}}
  if(method==='ping') return {}
  if(method==='tools/list') return {tools:list}
  if(method!=='tools/call') return undefined
  const name=params.name
  const schema=list.find(t=>t.name===name)?.inputSchema
  if (!schema) return result('当前任务不提供该工具。',true)
  const args=params.arguments??{}
  if(typeof args!=='object'||Array.isArray(args))return result('请按工具说明填写参数。',true)
  if(Object.keys(args).some(k=>!Object.hasOwn(schema.properties,k)))return result('提交中含有不支持的参数，请仅使用工具列出的字段。',true)
  if (name==='brief') {
    read=true
    if(request.type!=='review')return result(request.context)
    const {elements,...brief}=request.context
    return result({...brief, elements:elements.map(e=>({key:e.key,kind:e.kind,flags:e.issues.length,canRegularize:canRegularize(e)})),
      operation:'先调用 lapin_evidence 读取构件复测结果。随后必须调用 lapin_submit_revision 提交中文答复，即使没有修改建议。'})
  }
  if (!read) return result('请先读取本次任务。', true)
  if(name==='evidence') {
    const keys=args.keys
    if(!Array.isArray(keys)||!keys.length||keys.length>24)return result('每次请选择 1 到 24 个构件。',true)
    const rows=keys.map(key=>request.context.elements.find(e=>e.key===key))
    if(rows.some(row=>!row))return result('仅能查询本次选择的构件。',true)
    for(const key of keys)seen.add(key)
    return result(rows)
  }
  if (existsSync(join(folder,'proposal.json')))return result('已收到本次提交，请勿重复提交。',true)
  if (name==='submit_plan') {
    if(typeof args.title!=='string'||!args.title.trim()||args.title.length>80)return result('任务标题需为 1 到 80 字。',true)
    if (!Array.isArray(args.kinds)||args.kinds.length>7||!args.kinds.every(k=>kinds.includes(k))) return result('请按可选构件类型填写。',true)
    for (const key of ['split','orthogonal','comment'])
      if(args[key]!==undefined&&typeof args[key]!==plan.inputSchema.properties[key].type)return result('规划参数格式有误。',true)
    for (const [key,schema] of Object.entries(plan.inputSchema.properties))
      if (schema.type==='number' && args[key]!==undefined && !(Number.isFinite(args[key]) && args[key]>=schema.minimum && args[key]<=schema.maximum))
        return result('规划参数超出允许范围，请省略用户未指定的数值。',true)
  } else {
    if (!Object.hasOwn(args,'changes')) args.changes=[]
    if(!Array.isArray(args.changes))return result('修改建议应为数组，没有建议时请留空数组。',true)
    if(!seen.size||args.changes.some(c=>!seen.has(c?.key)))
      return result('请先读取所选构件的复测依据再提交答复。',true)
    if(!editable&&args.changes.length)return result('该角色仅可答复，请清空修改建议。',true)
    if(typeof args.comment!=='string'||!args.comment.trim()||args.comment.length>2500)
      return result('请提交简洁中文答复，最长 2500 字。',true)
    if(/实测(?:墙|板)?厚度(?:为|是|约|\s*[:：=]?\s*\d)/.test(args.comment)&&request.context.elements.some(e=>seen.has(e.key)&&e.thicknessSource?.includes('假设')))
      return result('缺少厚度实测依据，请明确说明这是模型假定厚度。',true)
    if(new Set(args.changes.map(c=>c.key)).size!==args.changes.length)return result('同一构件只可提出一组修改。',true)
    for(const c of args.changes) {
      const item=request.context.elements.find(el=>el.key===c.key)
      if(c.regularize!==undefined) {
        if(c.regularize!==true||!canRegularize(item))return result('只能对允许规整的楼板提出板边规整建议。',true)
        if(Object.keys(c).some(k=>!['key','regularize','comment'].includes(k)))
          return result('板边规整仅允许请求本地试算，不接受轮廓坐标或其他修改。',true)
      }
      if([c.thicknessMm,c.baseMm,c.topMm].some(n=>n!==undefined)&&item.kind!=='wall')
        return result('当前工具仅支持调整墙体尺寸。',true)
      if(c.kind&&!openings.includes(item.kind))return result('只可变更洞口类型。',true)
      const bottom=c.baseMm??item.baseM*1000,top=c.topMm??item.topM*1000
      if(item.kind==='wall' && top<=bottom)return result('墙顶标高必须高于墙底。',true)
      for(const [key,value] of Object.entries(c)) {
        const schema=edits[key]
        if(!Object.hasOwn(edits,key)||typeof value!==schema.type||schema.enum&&!schema.enum.includes(value)||
           schema.type==='number'&&!(value>=schema.minimum&&value<=schema.maximum)||
           schema.maxLength&&(!value.trim()||value.length>schema.maxLength))
          return result('构件修改参数或数值不符合工具约定。',true)
      }
    }
  }
  writeFileSync(join(folder,'proposal.json'),JSON.stringify(args),{flag:'wx'})
  return result('已提交，请停止调用并回复 OK。')
}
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
