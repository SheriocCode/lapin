import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

// Construct a reproducible misaligned, single-wall model from the room created
// by withStudio. This helper cannot accept an existing project or survey file.
export async function offsetRoom({store,project,home,source},inward=false) {
  if(project.file!=='room.xyz'||source!==join(home,'scans','room.xyz')||store.data.projects.length!==1)
    throw Error('A generated test room is required')
  const {Native}=await import('../server/native.ts')
  const {writeJson,digestFile}=await import('../server/store.ts')
  const {makeGraph}=await import('../../ui/src/modules/scan/production/flow/defaults.ts')
  const {evaluate}=await import('../server/quality.ts')
  const graph=makeGraph(store.data.agents)
  const check=graph.nodes.find(n=>n.type==='check')
  graph.nodes.find(n=>n.type==='detect').params.kinds=['wall']
  check.params.autonomy='off'
  // Leave room outside the scan for the full 200 mm wall and both offset directions.
  const box=[-.4,-.4,-.4,4.4,5.4,3.4]
  const run={id:randomUUID(),project:project.id,planner:'合成房间',title:'受控墙体偏移',prompt:'核验合成墙的错位',
    status:'review',agents:store.data.agents,created:Date.now(),base:0,graph,box,changes:{},skipped:[],log:[],
    steps:Object.fromEntries(graph.nodes.map(n=>[n.id,{state:'done'}])),elements:[]}
  const dir=store.runDir(run),initial=join(dir,'start')
  mkdirSync(initial,{recursive:true})
  const engine=new Native(new AbortController().signal)
  let keyMap
  try{
    await engine.call({op:'open',source,dir:initial,sample:false})
    const data=await engine.call({op:'detect',box,kinds:['wall'],density:.035,manhattan:false})
    writeJson(join(dir,'detection.json'),data)
    const built=await engine.call({op:'build',keys:['W001'],thickness:.2})
    keyMap={[built.elements[0].id]:'W001'}
    await engine.call({op:'check',tolerance:.03})
    await engine.call({op:'save'})
  }finally{engine.close()}
  const moved=new Native(new AbortController().signal)
  try{
    await moved.call({op:'open',source,dir,editable:join(initial,'draft.lapin'),priorKeys:keyMap,refine:true,sample:false})
    const {points,samples}=await moved.call({op:'sample',box})
    Object.assign(run,{points,samples})
    const result=await moved.call({op:'repair',edits:{W001:{shift:inward ? .045 : -.045}}})
    const checked=await moved.call({op:'check',tolerance:.03})
    writeJson(join(dir,'deviation.json'),checked)
    writeJson(join(dir,'build.json'),result)
    await moved.call({op:'save'})
    run.elements=[evaluate(result.candidates[0],checked.elements[0],check.params)]
    run.draftHash=digestFile(join(dir,'draft.lapin'))
  }finally{moved.close()}
  store.data.runs.unshift(run)
  store.persist()
  return run
}
export async function settled(runner,run) {
  for(let tries=0;tries<3200 && runner.control.has(run.id);tries++)
    await new Promise(done=>setTimeout(done,100))
  if(run.status!=='review')throw Error(run.error??run.status)
  return run
}
