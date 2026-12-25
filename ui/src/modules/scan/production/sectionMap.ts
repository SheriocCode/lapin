import type { ColumnSection as Section } from './autonomy'

export function sectionPaths(s:Section, floor:boolean) {
  const cells=floor?s.floorDensity:s.density
  if(!Number.isInteger(s.size)||s.size<4||s.size>96||!(s.step>0&&s.radius>0)||!cells||
    cells.length!==s.size*s.size||/[^0-9]/.test(cells))return []
  // A compact SVG path per density level keeps panel scrolling responsive.
  // Native data is ordered from low Y to high Y. Screen coordinates run down.
  const paths=Array<string>(10).fill('')
  for(let i=0;i<cells.length;i++){
    const k=Number(cells[i])
    if(k)paths[k]+='M'+(i%s.size)+' '+(s.size-1-Math.floor(i/s.size))+'h1v1h-1Z'
  }
  return paths
}
