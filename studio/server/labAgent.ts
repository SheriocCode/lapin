import { runCodex } from './codex.ts'
import { astraSettings } from './astraSettings.ts'
import { insist, record } from './policy.ts'
import type { Lab } from './slabLab.ts'
import type { EngineeringLab } from './engineeringLab.ts'
import type { LabEntry, LabLanguage } from './labReport.ts'

const instructions=`你是负责楼板外轮廓重建的高级 Scan2BIM 工程师。实际编写并运行脚本，自己决定算法，先探索采样、再比较至少两种不同的几何假设，按原生复测反馈迭代修正。保留主要凹口，优先建筑主方向、方正的长边，避免追逐噪声。改善同点误差、面积、边缘与点云的吻合。不可把模型厚度当实测。仅使用 lab_script 和 lab_submit，依次调用。
可自定义计算、搜索和拟合。变量 points 是局部 XYZ 紧排浮点数组，步长3，米，Z=0 是板顶，来自区域采样包含其他物体。input 包含起始数据，另有 input.state（前一次返回的本机 state，首次null），input.trials 数组中有 {step,status,outline}。脚本 return {stats:{英文键:数值或一维数字数组},state:可选本地缓存,outline:可选局部XY顶点数组}。总输出 ≤64 KiB，stats总计 ≤256 数，≤32键。只能返回聚合统计，禁止输出原始样点或编码传输数据。每次返回 outline 自动在原稿独立副本上建模、重开和复测。不要重复闭合首点。不得使用其他工具。
step 0 是待改原稿，若存在 step -1 则是另一版仅供比较的既有轮廓，可利用其主方向或拓扑，但不要照抄。面积相对原稿变化≤4%，对称差≤10%，不可改变邻件。同点集均差增加≤1mm、P95增加≤2mm、容差内比例下降≤1个百分点，原生覆盖率下降≤1.5个百分点。注意边缘的覆盖与越界。至少尝试2个不同方案，比较真实反馈后再作修正，目标力争同点均值优于参考并且尽量不超过原稿。如果失败，定位原因并换方法。预算最多12次脚本，建议4到7次，尽快获得可审查方案。只有 status=ready 的新方案能用 lab_submit 提交，仅提交一个。说明选择依据、退化和待审部位，不得虚构结果。提交后结束。`
export function feedback(e:LabEntry){
  const {step,status,area,min,mean,p95,within,coverage,paired,reason}=e
  const why=status==='rejected'?
    /^脚本 (?:Syntax|Type|Reference|Range)Error，第 \d+ 行。$/.test(reason)?reason:
    /超时/.test(reason)?'脚本超时':/轮廓自交|面积变化超过/.test(reason)?'轮廓自交、边长、面积或对称差不合格':
    /其他实体|方案外/.test(reason)?'改变了邻件网格':/相同点集/.test(reason)?'同点拟合退化':
    /统计|指标名称/.test(reason)?'统计格式不符合要求':/新增问题|支持点|覆盖|偏差|阈值|容差/.test(reason)?'原生复测退化':
    '脚本或原生几何校验失败，请调整方案':undefined
  return {step,status,area,min,mean,p95,within,coverage,paired,why,edges:e.outline?.length}
}
const runtime={
  javascript:'JavaScript 函数体，QuickJS 严格模式。input 普通对象，points 为 Float32Array。return {stats:{...}, ...}。',
  python:'Python 3 函数体。input 是 dict，points 是 XYZ 扁平 float 序列。使用 return {"stats":{"n":len(points)//3}, ...}。不得安装包。',
  csharp:'C# 函数体。input 为 JsonElement，用 GetProperty，points 为 float[]。可用 System、LINQ、Collections.Generic、System.Text.Json。return new { stats=new { n=points.Length/3 } }; 坐标用 double[][]，动作列表用 new object[]{new {op="wall",shift=0.02}}。'
}
const general=`你是 Lapin 工程建模师，按用户目标实际编写并运行脚本。先研究局部点云，再提出建模动作、查看复测、改写方案，用 lab_submit 提交可审查的候选。仅允许 lab_script 和 lab_submit，按顺序调用。最多12次脚本，不允许读取宿主文件、网络或输出原始测点。变量 points 是局部 XYZ 紧排浮点数，单位米，步长3。input.target 是原构件局部几何，input.host 为可选宿主，input.state 是上一步缓存，input.trials 为之前的试算。脚本 return {stats:{英文键:数值或一维数字数组},state:可选本地缓存,actions:可选单个动作的数组}。stats 仅聚合数字，合计≤256个数字，≤32键。每次动作从原稿开始。动作 op 必须与 input.kind 相同。wall 可用 shift（沿 start→end 左法向的有符号位移，米）、base、top、thickness。column 可用 base、top。door 或 window 可用 frameDepth、frameOffset。标高为局部绝对高程。不改变无关参数。若证据支持现状，避免无谓修改。只有 ready 能提交，说明退化、不确定性、待核事项。不得虚构结果。`
const script={type:'function',name:'lab_script',description:'本机执行自编 JS 脚本，输出分布统计或提交一个新轮廓实建复测。',deferLoading:false,
  inputSchema:{type:'object',additionalProperties:false,properties:{title:{type:'string'},code:{type:'string'}},required:['title','code']}}
const submit={type:'function',name:'lab_submit',description:'交付已通过验证的独立候选，保留原稿。',deferLoading:false,
  inputSchema:{type:'object',additionalProperties:false,properties:{step:{type:'integer'},conclusion:{type:'string'}},required:['step','conclusion']}}

export async function exploreLab(lab:Lab|EngineeringLab,signal:AbortSignal,log:(msg:string,event?:{step?:string;result?:{status:string;p95?:number;coverage?:number}})=>void,language:LabLanguage='javascript'){
  const slab=!lab.data.kind||lab.data.kind==='slab'
  const edge=lab.data.edge!==undefined
  const task=edge?'正在修改指定的一段板边，input.outline 是所选方案。input.edge 包含零起点 index、局部端点 a、b。必须用 replacement 取代 outline 输出，只返回这段边的新路径，2 到 32 个局部 XY 坐标，包含新起点和终点，方向 a 到 b，允许移动端点或加减折点。距原段不得超过 1 米。宿主拼接相邻边，其余顶点固定。比较至少两种针对性修法。':''
  const previous=lab.data.entries.filter(e=>e.step>0&&e.outline)
    .map(e=>({...feedback(e),outline:e.outline,conflicts:lab.conflicts(e)}))
  let busy=false,count=0
  const codexModel=astraSettings().model
  const result=await runCodex({key:lab.root,tools:[{...script,description:'执行 '+language+' 脚本，返回统计或建模并复测'} ,submit],ephemeral:true,lab:true,instructions:[slab?instructions:general,runtime[language],task,'只写所指定语言的函数体。隔离运行，不能访问宿主环境。结果用中文。'].join('\n'),signal,
    prompt:'用户意图：'+(lab.data.instruction||'比较多方案并择优交审')+'\n'+(previous.length?'续做。已经在原稿回放所有 previous 方案，见下方输入及 input.trials。conflicts 为受影响邻件的位置和覆盖率。定位造成退化的局部，保留该处的原边界或已通过方案的边界，避免过拟合柱脚。优先继续优化正交方案的同点均差、面积和越界。不得为了均差牺牲建筑语义。请新做至少两个几何不同的候选，择优提交。':'')+(slab?'开始独立实验。轮廓和邻墙端点均为局部米制坐标，walls 行为 [x1,y1,x2,y2,厚度]。':'当前选择与局部几何如下。')+
      JSON.stringify({...lab.input,samples:lab.points.length/3,previous,baseline:lab.data.entries.filter(e=>e.step<=0).map(feedback)}),
    async call(name,args){
      insist(!busy&&!lab.data.selected&&record(args),'请串行执行，提交后不能继续。')
      busy=true
      try{
        if(name==='lab_submit'){
          if(slab)insist(new Set(lab.data.entries.filter(e=>e.step>0&&e.outline&&e.paired).map(e=>JSON.stringify(e.outline))).size>=2,'请先对比至少两个候选轮廓')
          insist(typeof args.conclusion==='string'&&args.conclusion.length<=2500&&typeof args.step==='number','提交参数无效')
          lab.select(args.step,args.conclusion)
          log('提交候选 '+args.step)
          return '候选已保存，等待人工审查。'
        }
        insist(++count<=12&&typeof args.code==='string'&&args.code.length<=65536&&typeof args.title==='string','脚本无效或预算已用完。')
        const step='执行 '+count+' · '+language+' · '+args.title.slice(0,80)
        log(step,{step})
        const {entry,stats}=await lab.execute(args.title.slice(0,100),args.code,signal,language)
        const msg=JSON.stringify({...feedback(entry),conflicts:lab.conflicts(entry),stats})
        log(msg.slice(0,650),{result:{status:entry.status,p95:entry.p95,coverage:entry.coverage}})
        return msg
      }finally{busy=false}
    }})
  log(codexModel+' · '+result.answer.slice(-600))
  insist(lab.data.selected,'模型没有选出可审查的候选，请检查本机实验记录')
}
