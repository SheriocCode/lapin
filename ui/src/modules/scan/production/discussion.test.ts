import { describe, it, expect } from 'vitest'
import { displayReply, groupedDiscussion, isSlabRequest } from './discussion'
describe('scan review messages',()=>{
 it('routes a positive slab instruction to local preview only',()=>{
   expect(isSlabRequest('现在的楼板是不规则的，建模的楼板边缘不应该被点云所干扰，应该是方正的','S001')).toBe(true)
   expect(isSlabRequest('请把 S001 板边拉直','S001')).toBe(true)
   for(const s of ['不要规整','请规整 S002','为什么这个边不方正？','只分析直角化的风险'])expect(isSlabRequest(s,'S001')).toBe(false)
   expect(isSlabRequest('规整楼板')).toBe(false)
 })
 it('keeps one copy of the request for concurrent roles but separates selections and retries',()=>{
   const reply=(agent:string,key:string)=>({question:'核对',selected:[key],agent,time:3,trace:[],answer:'已核实',changes:{}})
   const g=groupedDiscussion([reply('quality','S001'),reply('architect','S001'),reply('quality','S001'),reply('quality','S002')])
   expect(g.map(a=>a.replies.length)).toEqual([2,1,1])
   expect(displayReply('说明\\n1) 板边\\r\\n2) 板厚')).toEqual('说明\n1.  板边\n2.  板厚')
 })
})
