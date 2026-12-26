import assert from 'node:assert/strict'
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

// Exercise a real Lapin host with a private user directory and a synthetic
// document. No real scan, external service, or existing workspace is involved.
async function command(url: string, method: string, params: Record<string, unknown>) {
  const socket = new WebSocket(url)
  socket.binaryType = 'arraybuffer'
  let timeout: NodeJS.Timeout | undefined
  try {
    await new Promise<void>((done, fail) => {
      timeout = setTimeout(() => fail(new Error(method + ' timed out')), 30000)
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }))
      socket.onerror = socket.onclose = () => fail(new Error(method + ' disconnected'))
      socket.onmessage = ({data}) => {
        const bytes = Buffer.from(data)
        const reply = JSON.parse(bytes.toString('ascii', 0, 4) === 'LPF1'
          ? bytes.toString('utf8', 8, 8 + bytes.readUInt32LE(4)) : bytes.toString('utf8'))
        if (reply.event || reply.id !== 1) return
        if (reply.error) fail(new Error(reply.error))
        else done()
      }
    })
  } finally {
    clearTimeout(timeout)
    socket.close()
  }
}

test('only the clean, local Lapin document in the current session can enter project review', async t => {
  const scratch = mkdtempSync(join(tmpdir(), 'lapin-saved-'))
  const env = { LAPIN_STUDIO_HOME: scratch, LAPIN_USER_DIR: join(scratch,'user'), LAPIN_POINTCLOUD_CACHE: join(scratch,'cache') }
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  Object.assign(process.env, env)
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    if (dirname(resolve(scratch)) === resolve(tmpdir()) && /^lapin-saved-[\w-]+$/.test(basename(scratch)))
      rmSync(scratch, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
  })
  const { home } = await import('../server/native.ts')
  assert.equal(home, scratch, 'Run this test in an isolated process')
  const { digestFile, Store } = await import('../server/store.ts')
  const { DirectService, directCopy } = await import('../server/direct.ts')
  const { Problem } = await import('../server/policy.ts')
  const { closeEditors, editorAvailable, engineAddress, savedProjectSnapshot } = await import('../editor/bridge.ts')
  const rejected = (message: RegExp) => assert.rejects(savedProjectSnapshot(), err =>
    err instanceof Problem && err.status === 409 && message.test(err.message))
  await rejected(/打开/)
  if (!editorAvailable()) return t.skip('Lapin.Host not built')
  try {
    await t.test('stopping Studio discards unsaved edits without overwriting the saved file', async () => {
      const {createStudio}=await import('../server/main.ts')
      const app=createStudio(0)
      const {url}=await engineAddress()
      const path=join(scratch,'stop-test.lapin')
      await command(url,'project.new',{plain:true})
      await command(url,'project.save',{path})
      const before=readFileSync(path)
      await command(url,'doc.execute',{command:'project.setInfo',args:{name:'未保存'}})
      await rejected(/未保存/)
      await app.prepareStop()
      await rejected(/打开/)
      assert.deepEqual(readFileSync(path),before)
    })
    const { url } = await engineAddress()
    await command(url, 'project.new', {plain:true})
    await rejected(/保存/)
    await command(url,'doc.execute',{command:'architecture.addWall',args:{x1:1,y1:0,x2:1,y2:6,height:3}})
    const file = '临时工程.lapin', path = join(scratch, file)
    await command(url, 'project.save', {path})
    const original = readFileSync(path)
    assert.deepEqual(await savedProjectSnapshot(), {path:realpathSync.native(path), file, digest:digestFile(path)})
    const service=new DirectService()
    const store=new Store(scratch)
    const scan=join(scratch,'synthetic.laz')
    writeFileSync(scan,'synthetic scan for hashing only')
    const p=store.addSource(scan)
    const attach=(options:Record<string,unknown>={})=>service.attach(store,p,{file,confirm:true,...options})
    await assert.rejects(attach({confirm:false}),/扫描坐标/)
    await assert.rejects(attach({file:path}),/文件名/)
    await assert.rejects(attach({path}),/文件名/)
    await assert.rejects(attach(),/索引/)
    p.scan={bounds:[0,0,0,2,6,3],core:[0,0,0,2,6,3],box:[0,0,0,2,6,3],points:1,samples:1,hasColor:false,format:'LAZ'}
    await assert.rejects(attach({file:'other.lapin'}),/已切换/)
    assert.equal(p.direct,undefined)
    const attached=await attach()
    const imported=store.project(p.id).direct![0]
    assert.equal(imported.id,attached)
    assert.equal(imported.imported,true)
    assert.equal(imported.hash,digestFile(path))
    assert.equal(imported.sourceHash,digestFile(scan))
    assert.equal(imported.status,'ready')
    assert.ok(imported.elements!>0)
    assert.equal(imported.commands,0)
    assert.ok(!JSON.stringify(imported).includes(file))
    assert.deepEqual(readFileSync(directCopy(store,p,attached)!),original)
    assert.deepEqual(p.versions,[])
    assert.equal(readFileSync(scan,'utf8'),'synthetic scan for hashing only')
    await command(url, 'doc.execute', {command:'project.setInfo',args:{name:'修改未保存'}})
    await rejected(/未保存/)
    await assert.rejects(attach(),/未保存/)
    assert.equal(store.project(p.id).direct!.length,1)
    assert.deepEqual(readFileSync(path), original)
    const project = join(scratch, 'projects', 'test')
    for (const [target, reason] of [
      [join(scratch,'Working.lapin'), /工作副本/],
      [join(project,'runs','one','draft.lapin'), /任务文件/],
      [join(project,'versions','v1.lapin'), /正式版本/],
    ] as const) {
      mkdirSync(dirname(target), {recursive:true})
      copyFileSync(path, target)
      await command(url, 'project.open', {path:target})
      await rejected(reason)
    }
    // A user's own version directory is unrelated to the task store.
    const archive = join(scratch,'versions','local.lapin')
    mkdirSync(dirname(archive), {recursive:true})
    copyFileSync(path, archive)
    await command(url, 'project.open', {path:archive})
    assert.equal((await savedProjectSnapshot()).file,'local.lapin')
    await command(url, 'project.open', {path})
    assert.equal((await savedProjectSnapshot()).digest, digestFile(path))
    linkSync(path, join(scratch, 'linked.lapin'))
    await rejected(/独立本地文件/)
    renameSync(path, join(scratch, 'moved.lapin'))
    await rejected(/不存在/)
    const target = join(scratch, 'other.lapin')
    copyFileSync(join(scratch, 'moved.lapin'), target)
    try {
      symlinkSync(target, path, 'file')
    } catch (error) {
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error
      t.diagnostic('This Windows account cannot create file symlinks')
      return
    }
    await rejected(/独立本地文件/)
  } finally {
    await closeEditors()
  }
})
