import { useState } from 'react'
import type { Diff } from './revisionView'
import { relationType, relationField, relationValue, type Participant, type RelationDetail } from './relationChanges'

const action={added:'新增',removed:'移除',changed:'修改',rekeyed:'编号变更'}

function Member({item}:{item:Participant}){
  return <span title={[item.type,item.id].filter(Boolean).join(' · ')}>{item.name||item.type||item.id}</span>
}

function Members({label,items}:{label:string;items:Participant[]}){
  if(!items.length)return null
  return <div>{label}　{items.map((item,i)=><span key={i}>{i>0?'、':''}<Member item={item}/></span>)}</div>
}

function Detail({row}:{row:RelationDetail}){
  const {before:a,after:b,kind,fields,membersChanged,reordered}=row
  const side=b??a!
  const rekey=kind==='rekeyed'
  const type=side.type
  const role=type==='IfcRelDefinesByType'?'类型':type==='IfcRelContainedInSpatialStructure'?'所属空间':'主体'
  const members=type==='IfcRelDefinesByType'?'实例':'关联对象'
  return <article>
    <strong>{action[kind]} · {a&&b&&a.type!==b.type&&relationType(a.type)+' → '}{relationType(type)}</strong>
    <div>{role}　{a&&b&&a.relating.id!==b.relating.id&&<><Member item={a.relating}/> → </>}<Member item={side.relating}/></div>
    {membersChanged&&a&&b?<>{reordered?<div>关联对象顺序变化</div>:<div>关联对象　{a.count} → {b.count}</div>}
      <Members label={reordered?'改前':'移出'} items={a.related}/>
      <Members label={reordered?'改后':'加入'} items={b.related}/>
    </>:<Members label={members} items={side.related}/>}
    {fields.map(f=><div key={f.key} title={f.key}>
      {relationField(f.key)}　{kind==='changed'?relationValue(f.key,f.before)+' → '+relationValue(f.key,f.after):relationValue(f.key,f.after??f.before)}
    </div>)}
    {rekey&&a&&b&&<><div>原编号　<code>{a.id}</code></div><div>新编号　<code>{b.id}</code></div></>}
    <details>
      <summary>{rekey?'查看构件编号':'查看关系和对象编号'}</summary>
      <div>{type}</div>
      {!rekey&&<code>{side.id}</code>}
      {Array.from(new Map([a,b].flatMap(s=>s?[s.relating,...s.related]:[]).map(m=>[m.id,m])).values()).map(m=>
        <div key={m.id}>{m.name} · {m.type} <code>{m.id}</code></div>)}
    </details>
  </article>
}

function Group({label,rows,rekey=false}:{label:string;rows:RelationDetail[];rekey?:boolean}){
  const [open,setOpen]=useState(false)
  if(!rows.length)return <small>{label}</small>
  return <details className="relation-changes" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{label}</summary>
    {open&&<div className="relation-list">
      {rekey&&<p>连接对象、方向和接法相同。连接断开后重新建立会生成新的关系编号，构件编号不变。</p>}
      {rows.map(row=><Detail key={row.kind+(row.after??row.before!).id} row={row}/>)}
    </div>}
  </details>
}

export function RelationChanges({diff}:{diff:Diff}){
  const {relations:r,relationDetails:rows=[]}=diff
  return <>
    {r.added+r.changed+r.removed>0&&<Group label={`关系变化　新增 ${r.added}　修改 ${r.changed}　移除 ${r.removed}`}
      rows={rows.filter(row=>row.kind!=='rekeyed')}/>}
    {!!r.rekeyed&&<Group rekey label={`连接编号变更 ${r.rekeyed} · 接法未变`} rows={rows.filter(row=>row.kind==='rekeyed')}/>}
  </>
}
