import { describe, expect, it } from 'vitest'
import type { DirectDraft, Project, Run } from './types'
import { draftNumber, searchTasks, taskHistory } from './taskHistory'

const original:DirectDraft={id:'a',started:1,ended:2,commands:5,goal:'先检查楼梯',status:'ready'}
const revision:DirectDraft={...original,id:'b',started:5,ended:6,goal:'修正通行',
  revision:{id:'a',view:'3d',selection:[],hash:'base'},
  review:{decision:'rejected',time:7,hash:'new',note:'保留原门洞'}}
const p:Project={id:'P',name:'test',file:'scan.laz',bytes:1,versions:[],available:true,direct:[revision,original]}
const run={id:'w',project:'P',created:3,title:'复测',status:'review',prompt:'核实过梁'} as Run
const history=taskHistory(p,[run,{...run,project:'elsewhere',id:'z'}])

describe('project task history',()=>{
  it('interleaves workflow jobs without reordering the native revision list',()=>{
    expect(history.map(r=>r.id)).toEqual(['b','w','a'])
    expect(history[0].source).toBe('稿 1')
    expect(history[0].title).toContain('稿 2')
    expect(history.filter(r=>r.status==='review').map(r=>r.id)).toEqual(['w','a'])
    expect(draftNumber(p,'a')).toBe('稿 1')
    expect(draftNumber(p,'missing')).toBe('')
    expect(taskHistory(undefined,[run])).toEqual([])
  })
  it('uses compact and spaced draft labels, review notes and workflow prompts',()=>{
    expect(searchTasks(history,'稿1').map(r=>r.id)).toEqual(['a'])
    for(const query of ['稿2','稿 2','原门洞','ASTRA 修订'])expect(searchTasks(history,query).map(r=>r.id)).toEqual(['b'])
    expect(searchTasks(history,'过梁').map(r=>r.id)).toEqual(['w'])
    expect(searchTasks(history,'   ')).toEqual(history)
  })
})
