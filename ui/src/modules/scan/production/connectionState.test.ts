import { describe, expect, it } from 'vitest'
import { blocked, completed, taskFailure, type Info } from './connectionState'

const info:Info={checkedAt:1,cli:'found',source:'auto',service:'ready',auth:'signed-in',
  model:'gpt-test',modelSource:'override',effort:'high',engine:'found'}

describe('Astra connection in the desktop panel',()=>{
  it.each(['text','analysis','edit','rebuild'] as const)('limits %s only with positive evidence',mode=>{
    expect(blocked(undefined,mode)).toBe(false)
    expect(blocked({...info,cli:'missing'},mode)).toBe(true)
    expect(blocked({...info,cli:'invalid'},mode)).toBe(true)
    expect(blocked({...info,auth:'signed-out'},mode)).toBe(true)
    expect(blocked({...info,auth:'unknown',engine:'unknown'},mode)).toBe(false)
    expect(blocked({...info,engine:'missing'},mode)).toBe(mode==='rebuild')
    expect(blocked({...info,service:'timeout',auth:'signed-out'},mode)).toBe(false)
  })

  it('keeps success after failure and stop without forwarding raw errors',()=>{
    const ok=completed({},{result:'success',at:1})
    const failed=completed(ok,{result:'failed',at:2,reason:taskFailure(Error('C:/private/secret 额度不足'))})
    expect(failed.lastTask?.reason).toBe('Codex 可用额度不足。')
    expect(taskFailure(Error('sk-private'))).not.toContain('private')
    expect(completed(failed,{result:'stopped',at:3})).toEqual({lastTask:{result:'stopped',at:3},lastSuccessAt:1})
  })
})
