import type { Box } from './types'

export const planes={XY:[0,1,2],XZ:[0,2,1],YZ:[1,2,0],WALL:[0,2,1],CROSS:[1,2,0]} as const
export type Slice={plane:keyof typeof planes;positionPct:number;thicknessMm:number}
export const planeLabel={XY:'XY',XZ:'XZ',YZ:'YZ',WALL:'沿墙',CROSS:'横切墙'}
export type Part={positions:ArrayLike<number>;indices:ArrayLike<number>}
export type Source={
  kind:'工程近面点'|'草稿区域采样'|'项目预览采样'
  xyz:Float32Array; stride:3|4; origin:number[]; box:Box; clip?:Box; parts:Part[]
  wall?:boolean;distances?:Float32Array;tolerance?:number;radius?:number;total:number
}

export function bounds(parts:Part[]):Box {
  const b:Box=[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity]
  for(const {positions:p} of parts)for(let k=0;k<p.length;k+=3)for(let i=0;i<3;i++){
    b[i]=Math.min(b[i],p[k+i])
    b[i+3]=Math.max(b[i+3],p[k+i])
  }
  if(!b.every(Number.isFinite))throw Error('没有可用的构件几何。')
  return b
}

// Infer the wall direction from vertical face normals, weighted by triangle
// area. Opposite sides vote for the same axis. Never use the scan to orient
// the reference geometry, which would bias a comparison toward the samples.
function wallFrame(source:Source){
  if(!source.wall)throw Error('沿墙剖面需要先选择一面直墙。')
  let xx=0,xy=0,yy=0
  for(const {positions:p,indices} of source.parts){
    const count=indices.length||p.length/3
    for(let i=0;i+2<count;i+=3){
      const a=3*(indices.length?indices[i]:i),b=3*(indices.length?indices[i+1]:i+1),c=3*(indices.length?indices[i+2]:i+2)
      const x1=p[b]-p[a],y1=p[b+1]-p[a+1],z1=p[b+2]-p[a+2]
      const x2=p[c]-p[a],y2=p[c+1]-p[a+1],z2=p[c+2]-p[a+2]
      const nx=y1*z2-z1*y2,ny=z1*x2-x1*z2,nz=x1*y2-y1*x2
      const area=Math.hypot(nx,ny)
      if(area<1e-10||Math.abs(nz)>area*.02)continue
      xx+=nx*nx/area;xy+=nx*ny/area;yy+=ny*ny/area
    }
  }
  if(xx+yy===0||Math.hypot(xx-yy,2*xy)<.6*(xx+yy))throw Error('该构件的墙面方向不唯一，请使用世界坐标剖面。')
  const angle=.5*Math.atan2(-2*xy,yy-xx)
  let dx=Math.cos(angle),dy=Math.sin(angle)
  if(Math.abs(dy)>Math.abs(dx)&&dy<0){dx=-dx;dy=-dy}
  const ox=(source.box[0]+source.box[3])/2,oy=(source.box[1]+source.box[4])/2
  const parts=source.parts.map(({positions:p,indices})=>{
    const positions=Float64Array.from(p)
    for(let k=0;k<positions.length;k+=3){
      positions[k]=(p[k]-ox)*dx+(p[k+1]-oy)*dy
      positions[k+1]=-(p[k]-ox)*dy+(p[k+1]-oy)*dx
    }
    return {positions,indices}
  })
  const box=bounds(parts)
  if(box[3]-box[0]<2*(box[4]-box[1]))throw Error('墙轴方向不可靠，请切换到 XY 剖面。')
  return {dx,dy,ox,oy,parts,box}
}

// Actual triangle/plane intersections, including openings. A coplanar triangle is
// skipped rather than drawing the tessellation of a face as a series of joints.
function contours(parts:Part[],plane:Slice['plane'],level:number) {
  const [u,v,w]=planes[plane]
  const lines:number[]=[]
  for(const {positions:p,indices} of parts){
    const count=indices.length||p.length/3
    for(let i=0;i+2<count;i+=3){
      const cross:number[]=[]
      const point=(a:number)=>3*(indices.length?indices[i+a]:i+a)
      for(let k=0;k<3;k++){
        const a=point(k),b=point((k+1)%3)
        const da=p[a+w]-level,db=p[b+w]-level
        if((da>0)===(db>0))continue
        const t=da/(da-db)
        cross.push(p[a+u]+t*(p[b+u]-p[a+u]),p[a+v]+t*(p[b+v]-p[a+v]))
      }
      if(cross.length===4)lines.push(...cross)
    }
  }
  return lines
}

const rounded=(n:number)=>Math.round(n*10000)/10000
// Only count points beside an actual cut edge at their height. Do not
// extend the wall through a door, or infer its thickness from a single side.
function wallSupport(lines:number[],box:Box,tolerance=.03){
  const sides=new Map<number,[number,number][]>()
  for(let i=0;i<lines.length;i+=4){
    const n=rounded(lines[i])
    if(Math.abs(n-lines[i+2])>.0002||Math.abs(lines[i+1]-lines[i+3])<.0001)continue
    const spans=sides.get(n)??[]
    spans.push([Math.min(lines[i+1],lines[i+3]),Math.max(lines[i+1],lines[i+3])])
    sides.set(n,spans)
  }
  if(sides.size!==2)return
  const [low,high]=[...sides.keys()].sort((a,b)=>a-b)
  const radius=Math.min(.03,tolerance,(high-low)*.4)
  const height=box[5]-box[2]
  const bottom=box[2]+height*.1,top=box[5]-height*.1
  const minPointsPerBand=3
  const faces=[low,high].map(n=>({modelN:n,points:Array<number>(8).fill(0)}))
  return {
    sample(n:number,z:number){
      if(z<bottom||z>=top)return
      for(const face of faces){
        if(Math.abs(n-face.modelN)<=radius&&sides.get(face.modelN)!.some(([a,b])=>a<=z&&z<=b))
          face.points[Math.floor(8*(z-bottom)/(top-bottom))]++
      }
    },
    result:()=>({
      zRangeM:[rounded(bottom),rounded(top)],radiusMm:rounded(radius*1000),minPointsPerBand,
      pairedBands:faces[0].points.filter((p,i)=>p>=minPointsPerBand&&faces[1].points[i]>=minPointsPerBand).length,
      faces:faces.map(f=>({...f,supportedBands:f.points.filter(p=>p>=minPointsPerBand).length})),
      note:'按 N 从小到大列出模型两侧。中间 80% 高度自下而上等分八段，统计靠近实际截线的采样。零段也可能是洞口、偏移、遮挡或漏扫。不可据此推断实测墙厚。',
    }),
  }
}

export function sliceEvidence(source:Source,slice:Slice){
  const frame=slice.plane==='WALL'||slice.plane==='CROSS'?wallFrame(source):undefined
  const {clip,origin,xyz,stride,distances}=source
  const {box:b,parts}=frame??source
  const axes=frame?'LNZ':'XYZ'
  if(!Object.hasOwn(planes,slice.plane)||!Number.isFinite(slice.positionPct)||slice.positionPct<0||slice.positionPct>100||
    !Number.isFinite(slice.thicknessMm)||slice.thicknessMm<10||slice.thicknessMm>1000)throw Error('无效的剖面参数。')
  const [u,v,w]=planes[slice.plane]
  if(!b.every(Number.isFinite)||[0,1,2].some(i=>b[i]>b[i+3])||!origin.slice(0,3).every(Number.isFinite)||
    xyz.length%stride||distances&&distances.length!==xyz.length/stride)throw Error('剖面数据不完整。')
  const depth=b[w+3]-b[w]
  const level=b[w]+depth*slice.positionPct/100
  const half=slice.thicknessMm/2000
  const margin=parts.length?Math.min(.4,source.radius??.25):0
  const left=b[u]-margin,right=b[u+3]+margin,bottom=b[v]-margin,top=b[v+3]+margin
  const width=640,height=384
  const scale=Math.min((width-44)/Math.max(.01,right-left),(height-68)/Math.max(.01,top-bottom))
  const x=(n:number)=>width/2+(n-(left+right)/2)*scale
  const y=(n:number)=>height/2-(n-(top+bottom)/2)*scale
  const density=new Uint32Array(width*height)
  const profile=Array<number>(20).fill(0)
  const grid=Array.from({length:6},()=>Array<number>(10).fill(0))
  const abs:number[]=[]
  const lines=contours(parts,slice.plane,level)
  const support=slice.plane==='CROSS'?wallSupport(lines,b,source.tolerance):undefined
  let count=0,positive=0,negative=0,within=0
  for(let i=0;i<xyz.length;i+=stride){
    const c=xyz[i+v]+origin[v]
    let a=xyz[i+u]+origin[u],d=xyz[i+w]+origin[w]
    if(clip&&(a<clip[u]||a>clip[u+3]||c<clip[v]||c>clip[v+3]||d<clip[w]||d>clip[w+3]))continue
    if(frame){
      const rx=xyz[i]+origin[0]-frame.ox,ry=xyz[i+1]+origin[1]-frame.oy
      const l=rx*frame.dx+ry*frame.dy,n=-rx*frame.dy+ry*frame.dx
      a=u===0?l:n;d=w===0?l:n
    }
    if(!Number.isFinite(a+c+d)||a<left||a>right||c<bottom||c>top)continue
    if(d>=b[w]&&d<=b[w+3])profile[Math.min(19,Math.floor(20*(d-b[w])/(depth||1)))]++
    if(Math.abs(d-level)>half+1e-7)continue
    const px=Math.round(x(a)),py=Math.round(y(c))
    density[py*width+px]++
    grid[Math.min(5,Math.floor(6*(top-c)/(top-bottom||1)))][Math.min(9,Math.floor(10*(a-left)/(right-left||1)))]++
    count++
    support?.sample(a,c)
    if(distances&&source.tolerance){
      const dist=distances[i/stride]
      if(!Number.isFinite(dist))throw Error('无效的偏差值。')
      abs.push(Math.abs(dist))
      if(Math.abs(dist)<=source.tolerance)within++
      else if(dist>0)positive++
      else negative++
    }
  }
  abs.sort((a,b)=>a-b)
  const summary={
    wallSupport:support?.result(),
    source:source.kind,...slice,horizontal:axes[u],vertical:axes[v],normal:axes[w],centerM:rounded(level),normalRangeM:[rounded(b[w]),rounded(b[w+3])],
    horizontalRangeM:[rounded(left),rounded(right)],verticalRangeM:[rounded(bottom),rounded(top)],
    frame:frame?{originXY:[rounded(frame.ox),rounded(frame.oy)],alongL:[rounded(frame.dx),rounded(frame.dy)],normalN:[rounded(-frame.dy),rounded(frame.dx)]}:undefined,
    samples:count,availableSamples:xyz.length/stride,sourcePoints:source.total,searchRadiusM:source.radius,
    deviation:abs.length?{absP95Mm:rounded(abs[Math.ceil(.95*abs.length)-1]*1000),toleranceMm:rounded(source.tolerance!*1000),
      within,aboveOutside:positive,belowInside:negative}:undefined,
    normalBinsLowToHigh:profile,pointGridTopToBottom:grid,
    legend:'横轴向右、纵轴向上。青色为采样点密度，橙色为所选构件与中心平面相交线。空白不表示洞口。样本偏差不作整体验收。',
  }
  return {summary,width,height,density,lines,x,y,scale}
}

export type SectionEvidence={summary:ReturnType<typeof sliceEvidence>['summary'];image:string;sent?:boolean}

export function drawSection(source:Source,query:Slice):SectionEvidence{
  const {width,height,density,lines,x,y,scale,summary}=sliceEvidence(source,query)
  const canvas=document.createElement('canvas')
  canvas.width=width;canvas.height=height
  const ctx=canvas.getContext('2d')
  if(!ctx)throw Error('无法绘制剖面。')
  ctx.fillStyle='#12191e';ctx.fillRect(0,0,width,height)
  const step=Math.pow(10,Math.floor(Math.log10(160/scale)))
  const unit=step*scale<36?step*5:step*scale<72?step*2:step
  ctx.strokeStyle='#223039';ctx.lineWidth=1
  ctx.beginPath()
  for(let i=0;i<width;i+=unit*scale){ctx.moveTo(i,30);ctx.lineTo(i,height-30)}
  for(let i=height-30;i>=30;i-=unit*scale){ctx.moveTo(0,i);ctx.lineTo(width,i)}
  ctx.stroke()
  for(let i=0;i<density.length;i++){
    if(!density[i])continue
    ctx.fillStyle=density[i]===1?'#389b9a':density[i]<5?'#57ddd3':'#d0fff7'
    ctx.fillRect(i%width-1,Math.floor(i/width)-1,2,2)
  }
  ctx.strokeStyle='#ff9960';ctx.lineWidth=1.8
  ctx.beginPath()
  for(let i=0;i<lines.length;i+=4){
    ctx.moveTo(x(lines[i]),y(lines[i+1]))
    ctx.lineTo(x(lines[i+2]),y(lines[i+3]))
  }
  ctx.stroke()
  ctx.fillStyle='#d9e3e7';ctx.font='16px monospace'
  ctx.fillText(query.plane+'   '+summary.normal+' = '+summary.centerM+' m   ± '+query.thicknessMm/2+' mm',15,21)
  ctx.fillText('→ '+summary.horizontal+'   ↑ '+summary.vertical,15,height-10)
  ctx.fillRect(width-18-unit*scale,height-16,unit*scale,2)
  ctx.textAlign='right'
  ctx.fillText(rounded(unit)+' m',width-26-unit*scale,height-10)
  if(!summary.samples){ctx.textAlign='center';ctx.fillText('NO SAMPLES',width/2,height/2)}
  return {summary,image:canvas.toDataURL('image/png')}
}
