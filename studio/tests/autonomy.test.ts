import test from 'node:test'
import assert from 'node:assert/strict'
import { assess, evaluate, verifyIdentity } from '../server/quality.ts'
import { createAudit, finding, protect } from '../server/autonomy.ts'
import { compareMeshes, explainOpening, pairedScores } from '../server/paired.ts'
import { openingKey } from '../server/explore.ts'
import { builtin, schedule } from '../server/policy.ts'
import { makeGraph } from '../../ui/src/modules/scan/production/flow/defaults.ts'
import type { MeshElement, ReviewItem, Run } from '../../ui/src/modules/scan/production/types.ts'
import type { PairedScore } from '../../ui/src/modules/scan/production/autonomy.ts'

const element=(patch:Partial<ReviewItem>={}):ReviewItem=>({
  key:'W001',id:'scan',modelId:'wall',kind:'wall',confidence:.8,issues:['P95 偏差超限'],
  p95:.045,mean:.02,within:.81,coverage:.62,measured:1000,...patch,
})
const initial=element(), now=element({issues:[],p95:.02,mean:.01,within:.98,coverage:.68})
const pair:PairedScore={count:100,before:{p95:.04,mean:.02,within:.8},after:{p95:.02,mean:.01,within:.98}}
const trial=(e=now,p=pair,locked=new Set<string>())=>assess([initial],[e],new Set(['W001']),new Map([['W001',p]]),locked)

test('preview data cannot lower thresholds or authorize a changed identifier, host or category',()=>{
  assert.ok(trial().accepted)
  for(const after of [[],[now,now],[{...now,kind:'door' as const}],[{...now,modelId:'other'}],[{...now,hostKey:'wall'}]])
    assert.throws(()=>verifyIdentity([initial],after))
  for(const patch of [{p95:.05},{mean:.022},{coverage:.60},{within:.79},{measured:940},{issues:['端点截断']}]){
    assert.equal(trial({...now,...patch}).accepted,false,JSON.stringify(patch))
  }
  assert.equal(trial(now,pair,new Set(['W001'])).accepted,false)
  assert.equal(trial(initial).accepted,false)
  assert.equal(trial(now,{...pair,count:12}).accepted,false)
  assert.equal(trial(now,{...pair,after:{...pair.after,p95:.062}}).accepted,false)
  assert.equal(assess([initial],[now],new Set(['W001']),new Map(),new Set()).accepted,false)
})

test('a passing neighbour cannot silently turn into a failed opening or lose its physical reference',()=>{
  const door=element({key:'D001',kind:'door',modelId:'door',hostKey:'W001',issues:[],evidence:{frameExtension:0}})
  const revised={...door,evidence:{frameExtension:.06},issues:['框体超出宿主墙 60 mm，请核对墙厚与框位']}
  const test=(item:ReviewItem)=>assess([initial,door],[now,item],new Set(['W001']),new Map([['W001',pair]]),new Set())
  assert.ok(test(door).accepted)
  assert.ok(!test(revised).accepted)
  assert.ok(!test({...door,evidence:{}}).accepted)
  const caseData={elements:[initial,door],changes:{},inspections:{D001:{time:1,note:'verified'}}} as unknown as Run
  assert.deepEqual([...protect(caseData)].sort(),['D001','W001'])
  caseData.inspections={}
  caseData.changes={W001:{comment:'keep'}}
  assert.deepEqual([...protect(caseData)].sort(),['D001','W001'])
})

test('accepted dimensions do not convert a one-sided observation into measured thickness',()=>{
  const observed=evaluate({...initial,single:true,thickness:.25},
    {id:'wall',key:'W001',kind:'wall',thickness:.25,deviation:{p95:.012,mean:.009,within:.99,points:124,coverage:.55}},
    {tolerance:.03,minCoverage:.25})
  assert.deepEqual(observed.issues,['单面观测，墙厚待核'])
  assert.equal(observed.assumed,true)
  const a=createAudit('local',5)
  a.original={hash:'initial',elements:[initial]}
  assert.equal(finding(observed,a).category,'missing')
  assert.equal(finding(now,a).state,'resolved')
  a.locked.push('W001')
  assert.equal(finding(now,a).state,'locked')
})

const plane=(key:string,z:number):MeshElement=>({key,id:key,kind:'wall',
  positions:[0,0,z,1,0,z,0,1,z,1,1,z],indices:[0,1,2,2,1,3],edges:[],bounds:[0,0,z,1,1,z]})
const samples=new Float32Array(Array.from({length:120},(_,i)=>[i/121,.4,0,0]).flat())
test('a wall moved out of the search radius still pays the full residual on all fixed points',()=>{
  const old=plane('W001',.01), next=plane('W001',.55)
  const score=pairedScores(samples,old,next,.03)
  assert.equal(score.count,120)
  assert.equal(score.after.within,0)
  assert.ok(score.after.p95>.54)
  assert.ok(score.before.p95<.011)
  const deny=()=>compareMeshes(samples,[old],[next],new Set(),new Set(),.03)
  assert.throws(deny)
  assert.throws(()=>compareMeshes(samples,[{...old,previous:true}],[{...next,previous:true}],new Set(['W001']),new Set(['W001']),.03))
})

test('a fixed adjacent solid can explain disputed points but a newly introduced solid cannot',()=>{
  const old=plane('W001',.01), next=plane('W001',.55), other=plane('S001',0)
  const check=explainOpening(samples,[old,other],[next,other],old.key,.03)
  assert.equal(check.supported,120)
  assert.equal(check.changed,120)
  assert.equal(check.assembly.count,120)
  assert.deepEqual(check.support,[{key:'S001',count:120}])
  assert.equal(explainOpening(samples,[old],[next,other],old.key,.03).supported,0)
  assert.equal(explainOpening(samples,[old,other],[next,plane('S001',.005)],old.key,.03).supported,0)
})

test('workflow settings are bounded and discovery keys never reuse omissions',()=>{
  const reserved=new Set(['O001','O002','W004'])
  assert.equal(openingKey(reserved),'O003')
  assert.equal(openingKey(reserved),'O004')
  const graph=makeGraph(builtin)
  const p=graph.nodes.find(n=>n.type==='check')!.params
  assert.equal(p.autonomy,'local')
  for(const value of [-1,0,17,1.1,Infinity,'8']){
    p.maxTrials=value
    assert.throws(()=>schedule(graph,builtin))
  }
  p.maxTrials=8
  p.autonomy='publish'
  assert.throws(()=>schedule(graph,builtin))
  p.autonomy='off'
  assert.equal(schedule(graph,builtin).queue.length,7)
})
