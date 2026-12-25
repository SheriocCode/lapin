import { parentPort, workerData } from 'node:worker_threads'
import { getQuickJS } from 'quickjs-emscripten'

// No host functions, module loader, or pending promise jobs. Only strings and
// an owned buffer enter the WASM heap. Never dump a guest object into Node.
const program = `
(() => {
  const serialize = JSON.stringify
  const finite = Number.isFinite
  const maxLength = limit
  const slice = Function.call.bind(String.prototype.slice)
  try {
    const run = Function("input", "points", '"use strict";\\n' + source)
    const result = run(JSON.parse(metadata), new Float32Array(buffer))
    if (!result || typeof result !== "object" || typeof result.then === "function") return "!return"
    const json = serialize(result, (_, v) => {
      if ((typeof v === "number" && !finite(v)) || typeof v === "undefined" ||
          typeof v === "function" || typeof v === "symbol")
        throw new TypeError()
      return v
    })
    return json.length > maxLength ? "!size" : "=" + json
  } catch (e) {
    return "!" + slice(e?.name || "", 0, 20) + "|" + slice(e?.stack || "", 0, 512)
  }
})()
`

// Do not relay a message, stack, file path or other guest-controlled text.
// QuickJS adds two Function wrapper lines plus our own strict-mode directive.
function diagnostic(text) {
  if (text === '!return') return '请用 return 同步返回一个 JSON 对象或数组。'
  if (text === '!size') return '脚本结果超过 64 KiB，请返回统计摘要。'
  const kind = /^!(SyntaxError|ReferenceError|TypeError|RangeError|InternalError)\|/.exec(text)?.[1] ?? 'Error'
  const row = Number(/<input>:(\d{1,6}):/.exec(text)?.[1]) - 3
  return '脚本 ' + kind + (row > 0 ? '，第 ' + row + ' 行' : '') + '。'
}

async function evaluate() {
  const { code, metadata, data, timeout, maxBytes } = workerData
  const engine = await getQuickJS()
  const vm = engine.newContext()
  const deadline = performance.now() + timeout
  vm.runtime.setMemoryLimit(128 * 1024 * 1024)
  vm.runtime.setMaxStackSize(512 * 1024)
  vm.runtime.setInterruptHandler(() => performance.now() >= deadline)
  const put = (name, handle) => {
    try { vm.setProp(vm.global, name, handle) }
    finally { handle.dispose() }
  }
  try {
    put('source', vm.newString(code))
    put('metadata', vm.newString(metadata))
    put('buffer', vm.newArrayBuffer(data))
    put('limit', vm.newNumber(maxBytes))
    const result = vm.evalCode(program, 'experiment.js', { type: 'global' })
    if (result.error) {
      result.error.dispose()
      return { error: performance.now() >= deadline ? '脚本超时，请减少计算量。' : '脚本中断，请检查内存或递归深度。' }
    }
    try {
      const text = vm.getString(result.value)
      if (!text.startsWith('=')) return { error: diagnostic(text) }
      const json = text.slice(1)
      if (Buffer.byteLength(json) > maxBytes) return { error: diagnostic('!size') }
      return { json }
    } finally {
      result.value.dispose()
    }
  } finally {
    vm.dispose()
  }
}

try { parentPort.postMessage(await evaluate()) }
catch { parentPort.postMessage({ error: '脚本解释器失败，请检查内存或递归深度。' }) }
