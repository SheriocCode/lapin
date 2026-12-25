import { insist } from './policy.ts'
import { runScript } from './labScript.ts'
import type { LabEntry,LabLanguage } from './labReport.ts'

export type LabFocus={
  instruction:string
  parent?:{id:string;step:number}
  seed?:LabEntry
  edge?:number
}

export async function executeCode(language:LabLanguage,code:string,input:Record<string,unknown>,points:Float32Array,signal:AbortSignal){
  if(language==='javascript')return runScript(code,input,points,signal)
  insist(false,'局部实验仅支持 JavaScript，未启用其他脚本执行环境。')
}

// Only the two endpoints of the selected edge can be replaced. Even at the
// closing edge, all other vertices come from the server's immutable seed.
export function replaceEdge(points:number[][],edge:number,replacement:unknown){
  insist(Number.isInteger(edge)&&edge>=0&&edge<points.length,'板边编号不合法')
  insist(Array.isArray(replacement)&&replacement.length>=2&&replacement.length<=32&&
    replacement.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)),'请返回 2–32 个局部坐标点作为 replacement')
  const first=points[edge],last=points[(edge+1)%points.length]
  const dx=last[0]-first[0],dy=last[1]-first[1],length2=dx*dx+dy*dy
  insist(length2>1e-12,'板边过短')
  for(const [x,y] of replacement){
    const t=Math.max(0,Math.min(1,((x-first[0])*dx+(y-first[1])*dy)/length2))
    insist(Math.hypot(x-first[0]-dx*t,y-first[1]-dy*t)<=1,'超出选定板边 1 m 局部范围')
  }
  insist(replacement.length!==2||[first,last].some((p,i)=>Math.hypot(p[0]-replacement[i][0],p[1]-replacement[i][1])>=.0001),'所选边没有变化')
  return edge===points.length-1?
    [replacement.at(-1),...points.slice(1,-1),...replacement.slice(0,-1)]:
    [...points.slice(0,edge),...replacement,...points.slice(edge+2)]
}
