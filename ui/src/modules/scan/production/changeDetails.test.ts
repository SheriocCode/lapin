import { expect, it } from 'vitest'
import { changeDetails } from './changeDetails'

const opening={type:'IfcOpeningElement',id:'o',name:'Opening',fields:['along'],host:'入口墙',
  values:[{key:'along',before:2,after:2.3}]}
it('keeps the relative dimension separate from world movement and locates the filling',()=>{
  expect(changeDetails({...opening,focusId:'door',fill:'门 1'})).toEqual({
    title:'洞口 · 门 1',focus:'door',lines:['中心距墙起点 2000 → 2300 mm（+300 mm）','所在构件 · 入口墙']})
  expect(changeDetails(opening)).toEqual({
    title:'洞口 · 入口墙',focus:'o',lines:['中心距墙起点 2000 → 2300 mm（+300 mm）']})
})
it('describes the visible door when comparing meshes in reverse',()=>{
  expect(changeDetails({id:'door',type:'IfcDoor',name:'门 1',geometryOnly:true,
    openingValues:[{key:'along',before:2.3,after:2}]}).lines).toEqual(['中心距墙起点 2300 → 2000 mm（-300 mm）'])
})
it('labels changed coordinates, other fields and small measurements',()=>{
  expect(changeDetails({id:'w',name:'东墙',type:'IfcWall',fields:['start','end','name'],
    values:[{key:'start',before:[1,2],after:[1.12,2]}]}).lines).toEqual(['起点 X 1000 → 1120 mm','终点、名称'])
  expect(changeDetails({id:'s',name:'地坪',type:'IfcSlab',fields:['offset'],
    values:[{key:'offset',before:0,after:-.0105}]}).lines).toEqual(['偏移 0 → -10.5 mm（-10.5 mm）'])
})

it('retains both endpoint differences even below a micrometre',()=>{
  expect(changeDetails({id:'w',name:'墙',type:'IfcWall',fields:['end'],
    values:[{key:'end',before:[4,2],after:[4.00000008,2.000003]}]}).lines).toEqual(['终点 X 4000 → 4000.00008 mm，Y 2000 → 2000.003 mm'])
})

it('keeps a difference down to the next representable coordinate without fabricating a zero delta',()=>{
  const x=1+Number.EPSILON
  expect(changeDetails({id:'w',name:'东墙',type:'IfcWall',fields:['end'],
    values:[{key:'end',before:[1,3],after:[x,3]}]}).lines).toEqual(['终点 X 1 → '+x+' m'])
  const [line]=changeDetails({id:'s',name:'板',type:'IfcSlab',fields:['offset'],
    values:[{key:'offset',before:1,after:x}]}).lines
  expect(line).toContain('1 → '+x+' m（+')
  expect(line).not.toContain('（+0 mm）')
})
