import { pendingFromParent, projectSummary } from './fieldLineage'
import { describe, expect, it } from 'vitest'
import type { DirectDraft, Project } from './types'
import { draftNumber, searchTasks, graphLayout, taskHistory } from './taskHistory'

const original:DirectDraft={id:'a',started:1,ended:2,commands:5,goal:'先检查楼梯',status:'ready'}
const revision:DirectDraft={...original,id:'b',started:5,ended:6,goal:'修正通行',
  revision:{id:'a',view:'3d',selection:[],hash:'base'},
  review:{decision:'rejected',time:7,hash:'new',note:'保留原门洞'}}
const p:Project={id:'P',name:'test',file:'scan.laz',bytes:1,versions:[],available:true,direct:[revision,original]}
const history=taskHistory(p)

describe('project task history',()=>{
  it('keeps the native revision order',()=>{
    expect(history.map(r=>r.id)).toEqual(['b','a'])
    expect(history[0].source).toBe('稿 1')
    expect(history[0].title).toContain('稿 2')
    expect(history[1].status).toBe('superseded')
    expect(history.filter(r=>r.status==='review')).toHaveLength(projectSummary(p).pending)
    expect(draftNumber(p,'a')).toBe('稿 1')
    expect(draftNumber(p,'missing')).toBe('')
    expect(taskHistory(undefined)).toEqual([])
  })
  it('counts open tips once, ignores unrelated drafts and finds a field note',()=>{
    const parent={...original,hash:'base',sourceHash:'scan',marks:[{id:'one',note:'窗沿过低'}]} as DirectDraft
    const child={...revision,sourceHash:'scan',review:undefined}
    const project={...p,direct:[child,parent]}
    expect(pendingFromParent(project,child)).toHaveLength(1)
    expect(pendingFromParent(project,{...child,sourceHash:'other'})).toHaveLength(0)
    expect(pendingFromParent(project,{...child,revision:undefined})).toHaveLength(0)
    const delivered={...child,marks:pendingFromParent(project,child)}
    const next={...p,direct:[delivered,parent]}
    expect(projectSummary(next)).toEqual({issues:1,pending:1,latest:delivered})
    expect(pendingFromParent(next,delivered)).toHaveLength(0)
    expect(searchTasks(taskHistory(next),'窗沿').map(r=>r.id)).toEqual(['b','a'])
  })
  it('includes flagged station notes in both the directory and the graph',()=>{
    const d:DirectDraft={...original,stationReview:[{source:'s',state:'issue',note:'东侧错位',time:1,revision:'1'}]}
    const project={...p,direct:[d]}
    const [row]=searchTasks(taskHistory(project),'东侧')
    expect(row.issues).toBe(1)
    expect(projectSummary(project).issues).toBe(row.issues)
  })
  it('joins sibling revisions, leaves imports separate and never invents an edge on search',()=>{
    const fork={...history[0],id:'fork'}
    const root={...history[1],id:'independent'}
    const [last,other,branch,first]=graphLayout([fork,root,...history])
    expect(last.to).toBe(0)
    expect(other.to).toBeUndefined()
    expect(other.passing).toEqual([0])
    expect(branch.lane).toBe(1)
    expect(branch.to).toBe(0)
    expect(first.incoming).toBe(true)
    expect(graphLayout([fork,root])[0].to).toBeUndefined()
  })
  it('links recovery to the original attempt and supports independent imports',()=>{
    const recovered={...original,id:'c',recoveredFrom:'b'}
    const rows=taskHistory({...p,direct:[recovered,revision,original]})
    expect(rows[0].parent).toBe('b')
    expect(graphLayout(rows).map(r=>r.to)).toEqual([0,0,undefined])
  })
  it('uses compact and spaced draft labels, review notes',()=>{
    expect(searchTasks(history,'稿1').map(r=>r.id)).toEqual(['a'])
    for(const query of ['稿2','稿 2','原门洞','ASTRA 修订'])expect(searchTasks(history,query).map(r=>r.id)).toEqual(['b'])
    expect(searchTasks(history,'过梁').map(r=>r.id)).toEqual([])
    expect(searchTasks(history,'   ')).toEqual(history)
  })
})
