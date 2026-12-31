import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { FolderOpen, LogIn, RotateCcw } from 'lucide-react'
import type { AstraConnectionInfo } from './AstraConnection'

type Preferences={
  cli:'manual'|'auto'|'startup'
  startupBinary:boolean
  startupModel:boolean
  model:string|null
  effort:string|null
  models:string[]
}

export function AstraPreferences({info,disabled,refresh,onPending}:{
  info?:AstraConnectionInfo|null; disabled:boolean; refresh:()=>void; onPending:(pending:boolean)=>void
}){
  const [prefs,set]=useState<Preferences>()
  const [model,chooseModel]=useState('')
  const [effort,chooseEffort]=useState('')
  const [pending,wait]=useState('')
  const [notice,notify]=useState('')
  const [error,fail]=useState('')
  useEffect(()=>{
    let live=true
    void invoke<Preferences>('studio_astra_settings',{action:'read'}).then(result=>{
      if(!live)return
      set(result)
      chooseModel(result.model||'')
      chooseEffort(result.effort||'')
    }).catch(()=>{if(live)fail('无法读取 Astra 设置，请恢复默认设置。')})
    return ()=>{live=false}
  },[])
  async function action(kind:string){
    if(pending||disabled)return
    wait(kind)
    fail('')
    notify('')
    onPending(true)
    try{
      if(kind==='login'){
        await invoke('studio_astra_connect',{login:true})
        refresh()
        return
      }
      const result=await invoke<Preferences|null>('studio_astra_settings',{action:kind,model:model||null,effort:effort||null})
      if(!result)return
      set(result)
      if(kind==='save'||kind==='reset'){
        chooseModel(result.model||'')
        chooseEffort(result.effort||'')
      }
      notify(kind==='save'?'已保存，下次任务生效。':kind==='reset'?'已恢复默认设置。':'已切换 Codex CLI。')
      refresh()
    }catch(e){fail(typeof e==='string'?e:'操作失败，请重试。')}
    finally{wait('');onPending(false)}
  }
  const locked=disabled||!!pending
  const changed=prefs&&(model!==(prefs.model||'')||effort!==(prefs.effort||''))
  return <div className="lp-astra-prefs">
    {prefs&&<>
      <div className="lp-astra-tools">
        <button type="button" disabled={locked||info?.cli!=='found'} onClick={()=>void action('login')}>
          <LogIn size={14}/>{info?.auth==='signed-in'?'重新登录 Codex':'登录 Codex'}</button>
        <button type="button" disabled={locked} onClick={()=>void action('pick')}><FolderOpen size={14}/>选用 codex.exe</button>
        {(prefs.cli==='manual'||prefs.cli==='startup'&&prefs.startupBinary)&&
          <button type="button" disabled={locked} onClick={()=>void action('auto')}>自动查找</button>}
        {prefs.startupBinary&&prefs.cli!=='startup'&&
          <button type="button" disabled={locked} onClick={()=>void action('startup')}>使用启动配置</button>}
      </div>
      <p>{pending==='login'?'请在浏览器完成授权，最多等待 3 分钟。':
        info?.cli==='missing'||info?.cli==='invalid'?'请先安装官方 Codex CLI，再选择可信的 codex.exe 或重新检查。':
        '登录会打开浏览器并更新本机 Codex 账号。'}</p>
      <div className="lp-astra-fields">
        <label>模型<select aria-label="模型" value={model} disabled={locked} onChange={e=>{chooseModel(e.target.value);notify('')}}>
          <option value="">{prefs.startupModel?'沿用启动配置':'默认 · gpt-6.3-astra'}</option>
          {prefs.models.map(id=><option key={id}>{id}</option>)}
        </select></label>
        <label>推理强度<select aria-label="推理强度" value={effort} disabled={locked} onChange={e=>{chooseEffort(e.target.value);notify('')}}>
          <option value="">默认 · 高</option>
          <option value="low">低</option><option value="medium">中</option>
          <option value="high">高</option><option value="xhigh">极高</option>
        </select></label>
      </div>
      <p>设置适用于本机各工程，模型和推理强度需账号支持。</p>
    </>}
    <div className="lp-astra-tools">
      {prefs&&<button className="lp-astra-save" type="button" disabled={locked||!changed} onClick={()=>void action('save')}>保存并检查</button>}
      <button type="button" disabled={locked} onClick={()=>void action('reset')}><RotateCcw size={13}/>恢复默认设置</button>
    </div>
    {error?<p role="alert">{error}</p>:notice&&<p role="status">{notice}</p>}
  </div>
}
