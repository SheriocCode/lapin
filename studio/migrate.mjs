import { migrate, preflight } from './server/projectMigration.ts'

try {
  const [action,input,...args]=process.argv.slice(2)
  if(!input||!['check','copy'].includes(action))throw Error('用法：check 旧工作区 [扫描组编号...] 或 copy 旧工作区 新工程 扫描组编号...')
  const target=action==='copy'?args.shift():undefined
  const choices=args.map(id=>({id}))
  if(action==='copy'&&(!target||!choices.length))throw Error('必须选择新工程和扫描组。')
  const report=target?await migrate(input,target,choices):await preflight(input,choices.length?choices:undefined)
  console.log(JSON.stringify(report,null,2))
  if(!report.ready)process.exitCode=2
} catch(e) {
  console.error(e.code?'无法读取或创建文件，请检查工作区与目标位置。':e.message)
  process.exitCode=1
}
