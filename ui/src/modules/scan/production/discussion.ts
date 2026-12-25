import type { Run } from './types'

export function isSlabRequest(text:string,key?:string){
  if(!key||!text.trim()||/(?:不要|禁止|无需|不必|别|不想)(?:再|把|将)?(?:规整|方正|调整|修改|更改|拉直|执行)|只(?:解释|分析|说明)|[?？]/.test(text))return false
  const targets=text.toUpperCase().match(/\b[A-Z]\d{3,}\b/g)
  if(targets?.some(k=>k!==key))return false
  return /方正|正交|规整|直角化|拉直|去除锯齿|去锯齿|规矩|orthogonali[sz]e|straighten/i.test(text)
}
export function displayReply(answer:string){
  return answer.replace(/\\r\\n|\\n/g,'\n').replace(/(^|\n)(\d+)\)/g,'$1$2. ')
}
export function groupedDiscussion(history:Run['discussion']){
  const groups:{question:string;selected:string[];replies:NonNullable<Run['discussion']>}[]=[]
  for(const d of history??[]){
    const last=groups.at(-1)
    if(last&&last.question===d.question&&last.selected.join('/')===(d.selected??[]).join('/')&&
      d.time-last.replies[0].time<300000&&!last.replies.some(v=>v.agent===d.agent))last.replies.push(d)
    else groups.push({question:d.question,selected:d.selected??[],replies:[d]})
  }
  return groups
}
export type ReviewFailure={agent:string;error:string;prompt:string;key?:string}
