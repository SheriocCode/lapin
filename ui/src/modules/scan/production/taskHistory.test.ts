import { pendingFromParent } from './fieldLineage'
import { describe, expect, it } from 'vitest'
import type { DirectDraft, Project } from './types'
import { draftNumber, draftKind } from './taskHistory'

const original:DirectDraft={id:'a',started:1,ended:2,commands:5,goal:'先检查楼梯',status:'ready'}
const revision:DirectDraft={...original,id:'b',started:5,ended:6,goal:'修正通行',
  revision:{id:'a',view:'3d',selection:[],hash:'base'},
  review:{decision:'rejected',time:7,hash:'new',note:'保留原门洞'}}
const p:Project={id:'P',name:'test',file:'scan.laz',bytes:1,versions:[],available:true,direct:[revision,original]}
describe('task details',()=>{
  it('preserves the source of an inherited note',()=>{
    const parent={...original,hash:'base',sourceHash:'scan',marks:[{id:'one',note:'窗沿过低'}]} as DirectDraft
    const child={...revision,sourceHash:'scan',review:undefined}
    expect(pendingFromParent({...p,direct:[child,parent]},child)[0]?.origin).toEqual({draft:'a',mark:'one'})
    expect(pendingFromParent({...p,direct:[child,parent]},{...child,sourceHash:'other'})).toEqual([])
  })
  it('labels the source and the operation in task details',()=>{
    expect(draftNumber(p,'a')).toBe('稿 1')
    expect(draftKind(revision)).toBe('Astra 修订')
    expect(draftKind({...revision,checkpoint:true})).toBe('人工修订')
  })
})
