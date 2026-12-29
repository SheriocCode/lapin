export type Participant={id:string;name?:string|null;type?:string|null}
export type RelationSide={
  id:string;type:string;relating:Participant;count:number
  // Membership edits carry only the removed / added participants, except for a reorder.
  related:Participant[]
}
export type RelationDetail={
  kind:'added'|'removed'|'changed'|'rekeyed'
  before?:RelationSide|null;after?:RelationSide|null
  membersChanged:boolean;reordered:boolean
  fields:{key:string;before?:string|null;after?:string|null}[]
}

const types:Record<string,string>={
  IfcRelContainedInSpatialStructure:'空间归属',IfcRelDefinesByType:'类型关联',
  IfcRelConnectsPathElements:'路径连接',IfcRelAssociatesMaterial:'材料关联',
  IfcRelVoidsElement:'宿主与洞口',IfcRelFillsElement:'洞口与填充构件',
  IfcRelAggregates:'组成关系',IfcRelInterferesElements:'构件干涉',IfcRelConnectsElements:'构件连接',
}
const fields:Record<string,string>={
  relatingConnection:'主体连接位置',relatedConnection:'相接构件位置',
  kind:'接头形状',style:'接法',stopsOn:'止于主体',asBodies:'按实体连接',
}
const values:Record<string,string>={
  ATPATH:'沿线',ATSTART:'起点',ATEND:'终点',butt:'平接',mitre:'斜接',true:'是',false:'否',
}
export const relationType=(key:string)=>Object.hasOwn(types,key)?types[key]:key
export const relationField=(key:string)=>Object.hasOwn(fields,key)?fields[key]:key
export function relationValue(key:string,raw?:string|null){
  if(raw==null)return '未设置'
  // Keep exact numeric JSON text, even beyond JavaScript's safe integer range.
  const value:string=raw.startsWith('"')?JSON.parse(raw):raw
  if(key==='kind'&&['T','L','X'].includes(value))return value+' 形'
  return Object.hasOwn(fields,key)&&Object.hasOwn(values,value)?values[value]:value||'空字符串'
}
