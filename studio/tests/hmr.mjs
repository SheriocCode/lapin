// Run against a live pnpm dev. Only write to a unique, temporary UI fixture.
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { launchBrowser } from './browser.mjs'

const origin = 'http://127.0.0.1:' + (process.env.STUDIO_PORT || 5190)
const health = await (await fetch(origin + '/api/health')).json()
assert.equal(health.dev, true, 'Start pnpm dev first')
const editor = async () => (await (await fetch(origin+'/api/engine',{headers:{'X-Lapin-Studio':'1'}})).json()).url
const url = await editor()
assert.match(url, /^ws:\/\/127\.0\.0\.1:\d+\/ws$/)
assert.equal((await fetch(origin + '/api/engine')).status, 403)
assert.equal((await fetch(origin + '/api/missing')).status, 404)
assert.equal((await fetch(origin + '/api/state', {headers:{Origin:'https://example.org'}})).status, 403)
const dir = mkdtempSync(resolve(import.meta.dirname, '../../ui/src/dev-test-'))
const write = (name, value) => writeFileSync(join(dir, name), value)
const update = label => write('Button.tsx', `import {useState} from 'react'
import './probe.css'
export default function Probe(){
  const [n,set] = useState(0)
  return <button id="probe" onClick={()=>set(n+1)}>${label} {n}</button>
}`)
let browser
try {
  update('before')
  write('probe.css', '#probe { --check: before }')
  write('entry.tsx', `import {createRoot} from 'react-dom/client'
import Probe from './Button'
createRoot(document.body.appendChild(document.createElement('div'))).render(<Probe/>)
if (import.meta.hot) import.meta.hot.accept()`)
  browser = await launchBrowser()
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => { console.error(error); errors.push(error.message) })
  page.on('console', m => { if (m.type()==='error') console.error(m.text().slice(0,300)) })
  page.on('response', r => { if (r.status()>=400) console.error(r.status(),r.url().slice(0,200)) })
  let loads = 0
  page.on('load', () => loads++)
  await page.goto(origin + '/?view=task', {timeout:90000})
  // Run this before any interaction or hot update. In React 18 development
  // mode an effect cleanup used to unregister every mounted dock on startup.
  await page.getByTestId('overlay-docks').getByTestId('view-fit').first().waitFor({timeout:90000})
  await page.evaluate(path => import(path), '/src/'+basename(dir)+'/entry.tsx')
  await page.waitForFunction(()=>document.querySelector('#probe')?.textContent==='before 0')
  await page.locator('#probe').evaluate(el=>el.click())
  update('after')
  await page.waitForFunction(()=>document.querySelector('#probe')?.textContent==='after 1')
  write('probe.css', '#probe { --check: after }')
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('#probe')).getPropertyValue('--check').trim()==='after')
  assert.equal(loads,1)
  assert.equal(await editor(),url)
  assert.equal((await (await fetch(origin+'/api/health')).json()).pid, health.pid)
  assert.deepEqual(errors,[])
  console.log('PASS · React state and CSS updated without reloading Lapin, replacing the editor or restarting the API.')
} finally {
  await browser?.close()
  rmSync(dir,{recursive:true,force:true,maxRetries:3})
}
