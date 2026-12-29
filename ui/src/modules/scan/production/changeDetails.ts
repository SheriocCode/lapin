import type { Part, Measurement } from './revisionView'

const names:Record<string,string>={name:'名称',height:'高度',width:'宽度',thickness:'厚度',length:'长度',depth:'深度',
  x:'位置',y:'位置',z:'标高',x1:'起点',y1:'起点',x2:'终点',y2:'终点',placement:'位置',transform:'变换',
  angle:'角度',rotation:'旋转',elevation:'标高',baseOffset:'底部偏移',topOffset:'顶部偏移',offset:'偏移',sill:'洞口底部高度',
  start:'起点',end:'终点',along:'沿轴线位置',contour:'轮廓',predefinedType:'类型',class:'构件类别'}

export function fieldNames(fields?:string[]){
  return [...new Set(fields?.map(f=>names[f]??f))].join('、')
}

function measurement({key,before,after}:Measurement,opening:boolean){
  const label=opening&&key==='along'?'中心距墙起点':names[key]??key
  // Compare the original numbers. Increase presentation precision only when needed.
  function range(a:number,b:number){
    const precision=Math.max(2,2-Math.floor(Math.log10(Math.abs(b-a)*1000)))
    for(let digits=precision;digits<=12;digits++){
      const from=Number((a*1000).toFixed(digits)),to=Number((b*1000).toFixed(digits))
      if(from!==to)return from+' → '+to+' mm'
    }
    return a+' → '+b+' m'
  }
  if(typeof before==='number'&&typeof after==='number'){
    const difference=(after-before)*1000
    const delta=Number(difference.toFixed(2))||Number(difference.toPrecision(4))
    return label+' '+range(before,after)+'（'+(delta>0?'+':'')+delta+' mm）'
  }
  if(Array.isArray(before)&&Array.isArray(after)){
    const axes=['X','Y','Z']
    return label+' '+axes.flatMap((axis,i)=>{
      const a=before[i],b=after[i]
      if(a===b)return []
      if(a==null||b==null)return [axis+' '+(a??'无')+' → '+(b??'无')+' m']
      return [axis+' '+range(a,b)]
    }).join('，')
  }
  return label
}

export function changeDetails(part:Part){
  const opening=part.type==='IfcOpeningElement'
  const title=opening?[!part.name||part.name==='Opening'?'洞口':part.name,part.fill||part.host].filter(Boolean).join(' · ')
    :part.name||part.type||part.id
  const lines=(part.values??[]).map(value=>measurement(value,opening))
  for(const value of part.openingValues??[])lines.push(measurement(value,true))
  const remaining=part.fields?.filter(key=>!part.values?.some(item=>item.key===key))
  if(remaining?.length)lines.push(fieldNames(remaining))
  if(part.host&&part.fill)lines.push('所在构件 · '+part.host)
  return {title,lines,focus:part.focusId??part.id}
}
