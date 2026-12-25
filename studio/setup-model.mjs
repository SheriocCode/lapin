// Optional. No project data enters this request. Use the official Qwen model release.
import { existsSync, mkdirSync, createReadStream, createWriteStream, statSync, renameSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { execFileSync } from 'node:child_process'

const dir = resolve(import.meta.dirname, '../.artifacts/studio/inference')
const name = 'Qwen3-4B-Q4_K_M.gguf'
const url = 'https://modelscope.cn/models/Qwen/Qwen3-4B-GGUF/resolve/master/' + name
const digest = '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5'
const size = 2497280256
const target = join(dir,name), part = target + '.part'
mkdirSync(dir,{recursive:true})
if (!process.argv.includes('--weights-only')) {
  const cmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  execFileSync(cmd,['install','--ignore-scripts','--no-audit','--no-fund','--save-exact','node-llama-cpp@3.22.4'],
    {cwd:dir,stdio:'inherit',shell:process.platform === 'win32'})
}
if (!existsSync(target)) {
  const offset = existsSync(part) ? statSync(part).size : 0
  if (offset < size) {
    const response = await fetch(url, { headers: offset ? { Range: 'bytes=' + offset + '-' } : {} })
    if (!response.ok || (offset && (response.status !== 206 || !response.headers.get('content-range')?.startsWith('bytes ' + offset + '-')))) {
      throw Error('Model download failed: HTTP ' + response.status)
    }
    console.log('Downloading ' + name + ' to ' + dir)
    await pipeline(response.body,createWriteStream(part,{flags:offset?'a':'w'}))
  }
}
const hash=createHash('sha256')
for await (const chunk of createReadStream(existsSync(target)?target:part)) hash.update(chunk)
if (hash.digest('hex') !== digest) throw Error('Unexpected model checksum. Do not load this file.')
if (!existsSync(target)) renameSync(part,target)
console.log('Qwen3-4B Q4_K_M verified. Restart Studio to enable it.')
