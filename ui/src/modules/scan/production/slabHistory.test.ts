import { expect, it } from 'vitest'
import type { Run } from './types'
import { withSlabHistory } from './slabHistory'
it('only shows the comparison for a verified byte-identical recheck with matching metrics',()=>{
 const base={id:'1',project:'a',draftHash:'a1',slabRevision:[{key:'S001',status:'ready',p95After:.0188,coverageAfter:.45}]} as unknown as Run
 const child={id:'2',project:'a',draftHash:'a1',parent:'1',inherited:{hash:'a1'},audit:{verified:true},changes:{S001:{regularize:true}},
    elements:[{key:'S001',kind:'slab',p95:.0188,coverage:.45}]} as unknown as Run
 const next={...child,id:'3',parent:'2'}
 const runs=[base,child,next]
 expect(withSlabHistory(next,runs)?.slabRevision).toEqual(base.slabRevision)
 expect(next.slabRevision).toBeUndefined()
 for(const invalid of [{draftHash:'b'},{project:'x'},{elements:[]},{parent:'3'},{changes:{}}]){
   expect(withSlabHistory({...next,...invalid},runs)?.slabRevision).toBeUndefined()
 }
})
