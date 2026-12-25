import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

type DistanceSummary={mean:number;p95:number;within:number}
export type LabLanguage='javascript'|'python'|'csharp'
export type LabEntry={
  language?:LabLanguage; actions?:unknown; hash?:string
  step:number; title:string; code?:string; outline?:number[][]; area?:number; min?:number
  p95?:number; coverage?:number; mean?:number; within?:number
  paired?:{count:number;before:DistanceSummary;after:DistanceSummary}
  status:'baseline'|'reference'|'analysis'|'rejected'|'ready'; reason:string
}
export type LabReport={
  kind?:string; instruction?:string; edge?:number; parent?:{id:string;step:number}
  key:string; box:number[]; top:number; thickness:number; assumed:boolean; tolerance:number
  selected?:number; conclusion?:string; entries:LabEntry[]
}

// Keep only a coarse XY histogram in the report. Z is relative to the slab top.
function rasterize(box:number[],points:Float32Array){
  const [x0,y0,,x1,y1]=box
  if(box.length!==6||!box.every(Number.isFinite)||!(x1>x0&&y1>y0)||points.length%3)
    throw Error('楼板审查范围或样点格式无效。')
  const size=Math.max(.025,(x1-x0)/1200,(y1-y0)/1200)
  const cols=Math.ceil((x1-x0)/size),rows=Math.ceil((y1-y0)/size)
  const cells=Buffer.alloc(cols*rows)
  let count=0
  for(let i=0;i<points.length;i+=3){
    const x=points[i],y=points[i+1],z=points[i+2]
    if(!(Math.abs(z)<=.03&&x>=x0&&x<=x1&&y>=y0&&y<=y1))continue
    const j=Math.min(cols-1,Math.floor((x-x0)/size))+cols*Math.min(rows-1,Math.floor((y1-y)/size))
    if(cells[j]<255)cells[j]++
    count++
  }
  return {size,cols,rows,count,bins:cells.toString('base64')}
}

// Self-contained browser function. Node strips types at load time. Experiment
// output is parsed as JSON, never interpolated into the executable script.
function review(){
  const el=(id:string)=>document.getElementById(id)!
  const put=(id:string,text:string)=>{el(id).textContent=text}
  const {data,grid}:{data:LabReport;grid:ReturnType<typeof rasterize>}=JSON.parse(el('payload').textContent!)
  const {entries,box}=data
  const original=entries.find(e=>e.status==='baseline')!
  const reference=entries.find(e=>e.status==='reference')
  const chosen=entries.find(e=>e.step===data.selected&&e.status==='ready'&&e.outline?.length)
  const format=(n:number|undefined,d=1,f=1)=>n==null?'—':(n*f).toFixed(d)
  const label=(e:LabEntry)=>e===chosen?'提交审查':({baseline:'原稿',reference:'参考稿',analysis:'探索',rejected:'未采用',ready:'备选'})[e.status]
  const title=(e:LabEntry)=>(e.step>0?'#'+e.step+'  ':'')+label(e)+' · '+e.title
  const sel=el('sel') as HTMLSelectElement
  let active=chosen??original
  put('key',data.key)
  document.title=data.key+' · 楼板审查 | Lapin'
  put('flag',chosen?'待人工审查':'尚未选定候选稿')
  el('files').hidden=!chosen
  if(chosen)put('download','候选 #'+chosen.step)
  put('top',format(data.top,4)+' m')
  put('thick',format(data.thickness,1,1000)+' mm')
  put('assumption',data.assumed?'板厚沿用类型值，需核对板底或图纸。':'请核对上下表面测量与板厚。')
  put('summary',data.conclusion||'请核对板边、凹口和墙体交接，再决定是否采纳。')
  put('count',grid.count.toLocaleString('zh-CN')+' 点 · '+format(grid.size,1,1000)+' mm 网格')
  put('tolerance','容差 '+format(data.tolerance,1,1000)+' mm')
  for(const entry of entries)sel.add(new Option(title(entry),String(entry.step)))
  const [x0,y0,,x1,y1]=box
  const pixels=atob(grid.bins)
  const raster=document.createElement('canvas')
  raster.width=grid.cols;raster.height=grid.rows
  const image=raster.getContext('2d')!
  const ink=image.createImageData(grid.cols,grid.rows)
  for(let i=0;i<pixels.length;i++)if(pixels.charCodeAt(i)){
    const density=Math.min(1,Math.log2(1+pixels.charCodeAt(i))/4)
    ink.data.set([48+74*density,148+88*density,155+63*density,90+154*density],i*4)
  }
  image.putImageData(ink,0,0)
  const canvas=el('plot') as HTMLCanvasElement,ctx=canvas.getContext('2d')!
  const enabled=(id:string)=>(el(id) as HTMLInputElement).checked
  const ref=el('ref') as HTMLInputElement
  ref.parentElement!.hidden=!reference?.outline
  const compareRef=el('compareRef') as HTMLInputElement
  compareRef.parentElement!.hidden=!reference?.outline
  let cx=0,cy=0,zoom=1,fit=1,width=1,height=1
  const x=(v:number)=>width/2+(v-cx)*zoom,y=(v:number)=>height/2-(v-cy)*zoom
  const outside=([a,b]:number[])=>Math.max(0,x0-a,a-x1,y0-b,b-y1)
  function draw(){
    ctx.clearRect(0,0,width,height)
    const unit=10**Math.floor(Math.log10(120/zoom))
    const stride=unit*zoom<22?5*unit:unit*zoom<55?2*unit:unit
    ctx.strokeStyle='#293238';ctx.lineWidth=1;ctx.beginPath()
    for(let u=x(0)%(stride*zoom);u<width;u+=stride*zoom){ctx.moveTo(u,0);ctx.lineTo(u,height)}
    for(let v=y(0)%(stride*zoom);v<height;v+=stride*zoom){ctx.moveTo(0,v);ctx.lineTo(width,v)}
    ctx.stroke()
    if(enabled('cloud')){
      ctx.imageSmoothingEnabled=false
      ctx.drawImage(raster,x(x0),y(y1),grid.size*grid.cols*zoom,grid.size*grid.rows*zoom)
    }
    ctx.strokeStyle='#879499';ctx.setLineDash([3,5])
    ctx.strokeRect(x(x0),y(y1),(x1-x0)*zoom,(y1-y0)*zoom)
    const ring=(e:LabEntry|undefined,color:string,dash:number[])=>{
      if(!e?.outline?.length)return
      ctx.beginPath()
      for(const [a,b] of e.outline)ctx.lineTo(x(a),y(b))
      ctx.closePath();ctx.lineWidth=dash.length?1.75:2.5
      ctx.setLineDash(dash);ctx.strokeStyle=color;ctx.lineJoin='round';ctx.stroke()
    }
    if(enabled('base'))ring(original,'#fff4da',[6,4])
    if(ref.checked)ring(reference,'#cbabff',[9,4])
    if(enabled('current')){
      ring(active,'#ff9359',[])
      ctx.fillStyle='#ff6776'
      for(const p of active.outline??[])if(outside(p)>.001){
        ctx.beginPath();ctx.arc(x(p[0]),y(p[1]),4,0,2*Math.PI);ctx.fill()
      }
    }
    put('scale',format(zoom/fit,1)+'×')
    ctx.setLineDash([]);ctx.fillStyle='#11181de8'
    ctx.fillRect(10,height-40,30+stride*zoom,32)
    ctx.fillStyle='#f5f4ed';ctx.font='12px monospace'
    ctx.fillText(stride>=1?Number(stride.toFixed(2))+' m':Math.round(stride*1000)+' mm',20,height-24)
    ctx.fillRect(20,height-18,stride*zoom,2)
  }
  function reset(){
    let l=x0,b=y0,r=x1,t=y1
    for(const e of [original,reference,active])for(const [a,c] of e?.outline??[]){
      if(!Number.isFinite(a+c))continue
      l=Math.min(l,a);b=Math.min(b,c);r=Math.max(r,a);t=Math.max(t,c)
    }
    cx=(l+r)/2;cy=(b+t)/2
    fit=zoom=Math.min(Math.max(1,width-70)/(r-l),Math.max(1,height-72)/(t-b))
    draw()
  }
  function scale(factor:number,a=0,b=0){
    const next=Math.min(64*fit,Math.max(.5*fit,zoom*factor))
    cx+=a*(1/zoom-1/next);cy-=b*(1/zoom-1/next);zoom=next;draw()
  }
  new ResizeObserver(()=>{
    const ratio=Math.min(2,devicePixelRatio||1)
    width=canvas.clientWidth;height=canvas.clientHeight
    canvas.width=width*ratio;canvas.height=height*ratio
    ctx.setTransform(ratio,0,0,ratio,0,0);reset()
  }).observe(canvas)
  canvas.onwheel=e=>{
    e.preventDefault()
    scale(Math.exp(-Math.sign(e.deltaY)*.25),e.offsetX-width/2,e.offsetY-height/2)
  }
  canvas.onpointerdown=e=>canvas.setPointerCapture(e.pointerId)
  canvas.onpointermove=e=>{
    if(canvas.hasPointerCapture(e.pointerId)){cx-=e.movementX/zoom;cy+=e.movementY/zoom;draw()}
    put('cursor','X '+format(cx+(e.offsetX-width/2)/zoom,3)+'  Y '+format(cy-(e.offsetY-height/2)/zoom,3)+' m')
  }
  canvas.onpointerleave=()=>put('cursor','局部坐标 · X →   Y ↑')
  canvas.ondblclick=reset
  el('plus').onclick=()=>scale(1.5)
  el('minus').onclick=()=>scale(1/1.5)
  el('fit').onclick=reset
  for(const layer of document.querySelectorAll<HTMLInputElement>('.layers input'))layer.onchange=draw
  compareRef.onchange=()=>{
    if(compareRef.checked)ref.checked=true
    render()
  }

  function render(){
    sel.value=String(active.step)
    const index=entries.indexOf(active)
    ;(el('prev') as HTMLButtonElement).disabled=index===0
    ;(el('next') as HTMLButtonElement).disabled=index===entries.length-1
    put('name',title(active))
    put('why',active.reason)
    put('currentLabel',active.outline?.length?'当前轮廓':'当前无轮廓')
    put('code',active.code??'')
    el('script').hidden=!active.code
    const dist=Math.max(0,...(active.outline??[]).map(outside))
    put('bounds',dist>.001?'红点超出取样范围，沿坐标轴最远 '+format(dist,1,1000)+' mm。请补查外缘。':
      active.outline?.length?'检查灰色虚线附近的轮廓，框外缺少本轮取样。':'此步骤无可绘制的候选轮廓，请查看脚本与记录。')
    const add=(id:string,values:string[])=>{
      const row=document.createElement('tr')
      for(const v of values){
        const cell=document.createElement('td');cell.textContent=v;row.append(cell)
      }
      el(id).append(row)
    }
    el('metrics').replaceChildren()
    const comparison=reference&&compareRef.checked?reference:original
    put('compareName',comparison===original?'原稿':'参考稿')
    const line=(key:string,get:(e:LabEntry)=>number|undefined,d:number,f=1)=>{
      const a=get(comparison),b=get(active)
      const delta=a==null||b==null?undefined:b-a
      add('metrics',[key,format(a,d,f),format(b,d,f),delta==null?'—':(delta>0?'+':'')+format(delta,d,f)])
    }
    line('轮廓边数',e=>e.outline?.length,0)
    line('最短边 m',e=>e.min,3)
    line('面积 m²',e=>e.area,3)
    line('P95 mm',e=>e.p95,2,1000)
    line('平均偏差 mm',e=>e.mean,2,1000)
    line('覆盖率 %',e=>e.coverage,2,100)
    line('容差内 %',e=>e.within,2,100)
    const pair=active.paired
    el('pair').hidden=!pair
    if(pair){
      put('pairCount',pair.count.toLocaleString('zh-CN')+' 个相同样点')
      el('paired').replaceChildren()
      for(const [key,unit,k] of [['p95','P95 mm',1000],['mean','平均偏差 mm',1000],['within','容差内 %',100]] as const){
        const a=pair.before[key],b=pair.after[key]
        add('paired',[unit,format(a,3,k),format(b,3,k),(b>a?'+':'')+format(b-a,3,k)])
      }
    }
    draw()
  }
  sel.onchange=()=>{active=entries[sel.selectedIndex];render()}
  el('prev').onclick=()=>{active=entries[entries.indexOf(active)-1];render()}
  el('next').onclick=()=>{active=entries[entries.indexOf(active)+1];render()}
  render()
}

export function writeLabReport(dir:string,data:LabReport,points:Float32Array):void{
  if(!data.entries.some(e=>e.status==='baseline'))throw Error('缺少楼板原稿。')
  // Ignore private runtime fields even if a caller passes a wider object.
  const fields=['data','grid','size','cols','rows','count','bins','key','box','top','thickness','assumed',
    'tolerance','selected','conclusion','entries','step','title','code','outline','area','min','p95',
    'coverage','mean','within','paired','before','after','status','reason']
  const payload=JSON.stringify({data,grid:rasterize(data.box,points)},fields).replaceAll('<','\\u003c')
  const script='('+review.toString()+')()'
  const hash=createHash('sha256').update(script.replace(/\r\n?/g,'\n')).digest('base64')
  const head=(paired=false)=>'<thead><tr><th>指标</th><th'+(paired?'':' id="compareName"')+'>原稿</th><th>当前</th><th>变化</th></tr></thead>'
  writeFileSync(join(dir,'review.html'),`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Lapin · 楼板审查</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#171818;color:#edece7;font:14px/1.6 "Segoe UI","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
[hidden]{display:none!important}header,nav,.row,.tools,footer,.layers{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header{padding:14px 24px;background:#232220;border-bottom:1px solid #423e39}header strong{font-size:20px;color:#ff925d}
h1{font-size:17px;margin:0 5px}h2{font-size:15px;margin:0 0 8px;overflow-wrap:anywhere}p{margin:6px 0;word-break:break-word;white-space:pre-wrap}
#flag{background:#493625;color:#fdbe83;padding:2px 9px;border-radius:3px}
nav,#cursor,#tolerance,#pairCount{margin-left:auto}nav,small,footer,.muted{color:#b7b3ab;font-size:12px}
a,button,select{font:inherit;color:inherit;background:#302e2b;border:1px solid #514d46;border-radius:4px;cursor:pointer;padding:6px 10px;text-decoration:none}
button:hover,a:hover,select:hover{border-color:#ec8d56}button:disabled{opacity:.4;cursor:default}a{color:#f0eee7}a:first-of-type{background:#dd8052;color:#191611;font-weight:bold}
main{display:grid;grid-template-columns:minmax(0,1fr) clamp(370px,31vw,485px);max-width:2000px;margin:auto}
article{min-width:0;align-self:start;padding:18px 22px;position:sticky;top:0}
.tools{gap:6px}.tools select{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis}.tools button{min-width:34px}
.layers{margin:12px 0;font-size:13px;gap:16px}label{cursor:pointer}input{vertical-align:middle;accent-color:currentColor}
.cyan{color:#62d7d9}.gold{color:#fff4da}.purple{color:#cbabff}.orange,summary{color:#ff995f}
canvas{display:block;width:100%;height:clamp(370px,calc(100vh - 322px),920px);cursor:grab;touch-action:none;background:#141b20;border:1px solid #394046;border-radius:5px}
canvas:active{cursor:grabbing}footer{margin:9px 0}footer button{font-size:14px;padding:2px 11px}#cursor{white-space:pre}
aside{background:#212120;border-left:1px solid #383837;min-width:0}section,details{padding:15px 20px;border-bottom:1px solid #3b3935}
section p{font-size:13px;color:#d1cdc4}#bounds{color:#f0b784}#why{max-height:185px;overflow:auto}
table{border-collapse:collapse;width:100%;font-size:13px;white-space:nowrap;text-align:right}
th,td{padding:5px 2px;border-bottom:1px solid #353534}th{font-size:12px;font-weight:400;color:#aca9a1}td:first-child,th:first-child{text-align:left}td:nth-child(3){color:#ffad7c}tr:last-child td{border:none}
summary{cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:440px;overflow:auto;background:#121516;padding:12px;font-size:12px}
@media(max-width:920px){main{display:block}article{position:static;padding:12px}header{padding:12px}nav{margin-left:0}canvas{height:55vh;min-height:310px}}
@media print{body{print-color-adjust:exact}article{position:static}header nav,button,details{display:none}main{display:block}canvas{height:45vh}section{break-inside:avoid}}
</style></head><body>
<header><strong>Lapin</strong><h1><span id="key"></span> · 楼板轮廓审查</h1><span id="flag"></span>
<nav hidden id="files"><span id="download"></span><a href="./candidate.lapin" download>下载 Lapin</a><a href="./candidate.ifc" download>下载 IFC</a></nav></header>
<main><article>
<div class="tools"><button id="prev" aria-label="上一步">‹</button><select id="sel" aria-label="选择试验步骤"></select><button id="next" aria-label="下一步">›</button></div>
<div class="layers"><label class="cyan"><input id="cloud" type="checkbox" checked>板面附近样点</label>
<label class="gold"><input id="base" type="checkbox" checked>原稿</label>
<label class="purple"><input id="ref" type="checkbox">参考稿</label>
<label class="orange"><input id="current" type="checkbox" checked><span id="currentLabel"></span></label></div>
<canvas id="plot" aria-label="楼板轮廓与点云密度俯视图"></canvas>
<footer><button id="minus" aria-label="缩小">−</button><span id="scale"></span><button id="plus" aria-label="放大">+</button>
<button id="fit">全图</button><span>滚轮缩放 · 拖动平移</span><span id="cursor">局部坐标 · X →   Y ↑</span></footer>
<p class="muted">板顶 ±30 mm · <span id="count"></span>。青色越亮表示样点越密，空白处可能缺测。灰色虚线为取样边界。</p>
<p id="bounds"></p><details id="script"><summary>查看当前步骤的脚本</summary><pre id="code"></pre></details>
</article><aside>
<section><h2 class="orange" id="name"></h2><p id="why"></p><div class="row"><span>板顶 <b id="top"></b></span><span>板厚 <b id="thick"></b></span></div><p id="assumption"></p></section>
<section><div class="row"><h2>几何与原生复测</h2><small id="tolerance"></small></div>
<label class="purple"><input type="checkbox" id="compareRef">与参考稿比较</label>
<table>${head()}<tbody id="metrics"></tbody></table><small>变化为当前减对照值，百分比之差以百分点计。</small></section>
<section id="pair"><div class="row"><h2>固定点集对照</h2><small id="pairCount"></small></div>
<table>${head(true)}<tbody id="paired"></tbody></table><small>固定以原稿为基准，比较同一批样点到两版有限模型表面的距离。</small></section>
<section><h2>本次试验结论</h2><p id="summary"></p></section></aside></main>
<script id="payload" type="application/json">${payload}</script><script>${script}</script></body></html>`,'utf8')
}
