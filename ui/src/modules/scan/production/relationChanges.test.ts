import { expect, test } from 'vitest'
import { relationField, relationType, relationValue } from './relationChanges'

test('relation labels distinguish membership, types and connections',()=>{
  expect(relationType('IfcRelContainedInSpatialStructure')).toBe('空间归属')
  expect(relationType('IfcRelDefinesByType')).toBe('类型关联')
  expect(relationType('IfcRelConnectsPathElements')).toBe('路径连接')
  expect(relationField('relatedConnection')).toBe('相接构件位置')
  expect(relationValue('relatedConnection','"ATSTART"')).toBe('起点')
  expect(relationValue('style','"butt"')).toBe('平接')
  expect(relationValue('kind','"T"')).toBe('T 形')
})

test('preserve exact attribute values, unknown names and absent fields',()=>{
  expect(relationValue('offset','0.000000000000000001')).toBe('0.000000000000000001')
  expect(relationValue('offset','100000000000000001')).toBe('100000000000000001')
  expect(relationValue('offset',null)).toBe('未设置')
  expect(relationValue('offset','null')).toBe('null')
  expect(relationField('priority')).toBe('priority')
  expect(relationType('Other')).toBe('Other')
})
