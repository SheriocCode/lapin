import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasWorkspace, bindDesktop, managedDocument, managedModel, resumeTarget, setLibrary } from '../../ui/src/app/studioRecent.ts'
import { pendingDrafts, issueCount } from '../../ui/src/modules/scan/production/fieldLineage.ts'

const engineering={id:'p',models:['建筑.lapin']}
test('switching roots keeps the original document managed without resuming a namesake',async()=>{
  const {bindDesktop,activeInLibrary,managedDocument,setLibrary}=await import('../../ui/src/app/studioRecent.ts?isolated')
  bindDesktop('D:/one','North',false)
  const library={folder:'D:/two',names:['North'],opened:'North',openedFolder:'D:/one'}
  setLibrary(library)
  assert.equal(activeInLibrary(library),null)
  assert.equal(activeInLibrary({...library,folder:'D:/one'}),'North')
  assert.ok(managedDocument('D:/one/North/Models/test.lapin'))
  assert.ok(managedDocument('D:/two/North/Models/test.lapin'))
  setLibrary(undefined)
})
const group={id:'g',direct:[{id:'one',status:'ready'},{id:'two',status:'failed'}]}
const state={engineering,projects:[group]}
test('Start preserves native edits and an engineering project even without a model',()=>{
  assert.equal(hasWorkspace({}),false)
  assert.equal(hasWorkspace({},true),true)
  assert.equal(hasWorkspace({dirty:true}),true)
  assert.equal(hasWorkspace({path:'drawing.lapin'}),true)
  bindDesktop('C:/root','group',true)
  assert.equal(hasWorkspace({}),true)
})
test('Only reopen a model from this directory and project',()=>{
  bindDesktop('E:\\工程','北楼',true)
  assert.equal(managedModel('E:\\工程\\北楼\\Models\\建筑.lapin',engineering.models),'建筑.lapin')
  assert.equal(managedModel('E:/工程/南楼/Models/建筑.lapin',engineering.models),undefined)
  const target={kind:'model',file:'建筑.lapin'}
  assert.deepEqual(resumeTarget(state,{id:'p',target}),target)
  assert.notDeepEqual(resumeTarget(state,{id:'other',target}),target)
  assert.deepEqual(resumeTarget({engineering,projects:[]},{}),target)
})
test('A missing or unavailable target never substitutes another draft',()=>{
  for(const target of [{kind:'model',file:'消失.lapin'},{kind:'survey',group:'g',draft:'two'},
    {kind:'survey',group:'g',draft:'gone'},{kind:'survey',group:'missing'}]){
    assert.equal(resumeTarget(state,{id:'p',target}),undefined)
  }
  assert.deepEqual(resumeTarget(state,{}),{kind:'survey',group:'g',draft:'one'})
})
test('A returned or failed delivery does not supersede the working model',()=>{
  const direct=[{status:'failed'}, {id:'returned',status:'ready',review:{decision:'rejected'}}, ...group.direct]
  assert.equal(resumeTarget({engineering,projects:[{...group,direct}]},{}).draft,'one')
})
test('Review counts and issues agree across independent groups and branches',()=>{
  const base={id:'a',started:1,status:'ready'}
  const branch={id:'b',started:2,status:'ready',revision:{id:'a'},marks:[{}, {resolved:true}],stationReview:[{state:'issue'}]}
  const a={direct:[base,branch,{...branch,id:'c',review:{}},{...branch,id:'d',status:'running',revision:{id:'b'}}]}
  const b={direct:[{...base,started:5}]}
  const rows=[a,b].map(group=>pendingDrafts(group).map(item=>[item.id,issueCount(item)]))
  assert.deepEqual(rows,[[['b',2]],[['a',0]]])
})

test('Keep standalone files in native recents and route managed files through their directory',()=>{
  setLibrary({folder:'E:\\工程',names:['北楼']})
  assert.equal(managedDocument('E:\\工程\\北楼\\.lapin\\projects\\a\\direct\\b\\working.lapin'),true)
  assert.equal(managedDocument('e:/工程/北楼/Models/大厅.lapin'),true)
  assert.equal(managedDocument('e:/工程/其他/Models/大厅.lapin'),false)
  assert.equal(managedDocument('E:\\手绘\\working.lapin'),false)
})
