import test from 'node:test'
import assert from 'node:assert/strict'
import { columnSupport, canTestJamb, columnFolder } from '../server/columns.ts'
import { priorVeto,createAudit } from '../server/autonomy.ts'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import { builtin } from '../server/policy.ts'
import type { MeshElement,Run } from '../../ui/src/modules/scan/production/types.ts'
import type { Observation, Proposal } from '../../ui/src/modules/scan/production/autonomy.ts'

const plane=(key:string,kind:MeshElement['kind'],x:number):MeshElement=>({
  id:key,key,kind,positions:[x,-1,0,x,1,0,x,-1,4,x,1,4],indices:[0,1,2,2,1,3],edges:[],bounds:[x,-1,0,x,1,4],
})
const points=new Float32Array(Array.from({length:240},(_,i)=>[0,(i%10)/20,(i+.5)/60,0]).flat())
const column=plane('C001','column',0),door=plane('D001','door',.01),wall=plane('W001','wall',.02)
const obs:Observation={key:'C001',kind:'column',metrics:{relatedOpening:'D001',jambRisk:true,cornerRisk:true,columnContradiction:true},
  summary:'test',points:240,options:[]}
const support=(more:MeshElement[],tolerance=.03)=>columnSupport(points,[column,...more],'C001',tolerance,'D001','W001')!
test('a second fitted column cannot validate the first, and multiple coincident faces count once',()=>{
  const result=support([door,wall,plane('C002','column',0)])
  assert.equal(result.samples,240)
  assert.equal(result.jamb,240)
  assert.equal(result.shared,240)
  assert.deepEqual(result.sharedWith,[{key:'D001',count:240}])
  assert.equal(result.assembly,240)
  assert.ok(result.levels.every(l=>l.samples===30&&l.shared===30))
  assert.ok(canTestJamb(result,obs,new Set()))
  assert.equal(support([plane('C002','column',0)]).shared,0)
  assert.equal(support([plane('W001','wall',.04)],.15).jamb,0)
  assert.equal(support([plane('W001','wall',.02)],.01).jamb,0)
  assert.equal(support([{...wall,previous:true}]).jamb,0)
  const unrelated=support([plane('unrelated','door',.001),plane('S001','slab',.005)])
  assert.equal(unrelated.shared,240)
  assert.equal(unrelated.jamb,0)
  assert.ok(unrelated.assembly<12)
  assert.ok(!canTestJamb(unrelated,obs,new Set()))
})

test('nomination depends on independent local observations, links, layers and human locks',()=>{
  const valid=support([door,wall])
  for(const key of ['C001','D001','W001'])assert.ok(!canTestJamb(valid,obs,new Set([key])))
  for(const field of ['relatedOpening','cornerRisk','columnContradiction','jambRisk']){
    assert.ok(!canTestJamb(valid,{...obs,metrics:{...obs.metrics,[field]:false}},new Set()))
  }
  for(const patch of [{samples:120},{assembly:234},{jamb:215},{levels:valid.levels.slice(0,5)}]){
    assert.ok(!canTestJamb({...valid,...patch},obs,new Set()))
  }
  for(const index of [-1,0,1.5,7,NaN])assert.throws(()=>columnFolder('local',index))
})

test('a repeated veto is valid only for the same evidence, target, parameters and base',()=>{
  const p:Proposal={label:'raise wall',edits:{W001:{top:3}},id:'W001-1',strength:.91,reason:'test'}
  const o:Observation={key:'W001',kind:'wall',metrics:{depth:.2},points:54,summary:'wall',options:[p]}
  const audit=createAudit('local',4)
  audit.observations=[o]
  audit.trials=[{number:1,parent:0,source:'local',proposals:[p],intent:'',reasons:['veto'],started:1,status:'reverted',comparisons:[]}]
  const parent={project:'example',id:'p',base:1,box:[0,0,0,1,1,1],graph:makeGraph(builtin),audit,
    elements:[{modelId:'1',key:'W001',kind:'wall',issues:['low'],measured:52,p95:.04}]} as unknown as Run
  const child=structuredClone(parent)
  child.audit=createAudit('local',4)
  assert.equal(priorVeto(parent,child,o,p)?.run,'p')
  assert.equal(priorVeto(parent,child,{...o,metrics:{depth:.21}},p),undefined)
  assert.equal(priorVeto(parent,child,o,{...p,edits:{W001:{top:3.01}}}),undefined)
  for(const mutate of [(c:Run)=>c.project='other',(c:Run)=>c.base++,(c:Run)=>c.box[0]++,
    (c:Run)=>c.audit!.scope=['W001'],(c:Run)=>c.graph.nodes.find(n=>n.type==='check')!.params.tolerance=.05,
    (c:Run)=>c.elements[0].modelId='other',(c:Run)=>c.elements[0].measured=61]){
    const c=structuredClone(child)
    mutate(c)
    assert.equal(priorVeto(parent,c,o,p),undefined)
  }
})
