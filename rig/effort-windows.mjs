// MG_RIG_HERMES_REPO=/path/to/hermes-agent node rig/effort-windows.mjs
// A real Radix menu with Desktop's own options component and compiled CSS;
// no gateway, Electron install or persisted option writes.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const desktop = path.resolve(process.env.MG_RIG_HERMES_REPO, 'apps/desktop')
const require = createRequire(path.join(desktop, 'package.json'))
const { chromium, expect } = require('@playwright/test')
const read = p => readFileSync(p, 'utf8')
const src = read(new URL('../src/plugin.js', import.meta.url))
const drag = src.match(/^function effortDrag\(\) \{[\s\S]*?^\}/m)[0]
const selectors = src.match(/^const EFFORT_(?:GROUP|OPEN) = [^\r\n]+/gm).join('\n')
const { outputFiles } = await require('esbuild').build({
  absWorkingDir: desktop, bundle: true, write: false, jsx: 'automatic', loader: {'.css':'empty'},
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'english', setup(build) {
    build.onResolve({ filter: /^@\/i18n$/ }, () => ({ path: 'english', namespace: 'fixture' }))
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ resolveDir: desktop,
      contents: `import {en} from './src/i18n/en'; export const useI18n=()=>({t:en})` }))
  } }],
  stdin: { resolveDir: desktop, loader: 'tsx', contents: `
    import {createRoot} from 'react-dom/client'
    import {useState} from 'react'
    import {DropdownMenu, DropdownMenuContent, DropdownMenuTrigger} from './src/components/ui/dropdown-menu'
    import {ModelOptionsContent} from './src/app/shell/model-edit-submenu'
    ${selectors}\n${drag}\neffortDrag()
    window.writes = []
    function Fixture() {
      const [effort, setEffort] = useState('ultra')
      return <DropdownMenu><DropdownMenuTrigger data-testid="reasoning-pill">Effort</DropdownMenuTrigger>
        <DropdownMenuContent className="w-52 p-0" data-model-picker-surface="true">
          <ModelOptionsContent effort={effort} effortWire={effort === 'ultra' ? 'max' : effort} defaultEffort="medium" reasoning
            fastControl={{kind:'param',on:false,canEnable:!window.standardOnly}} ultrafastSupported daybreak={{on:false,set:on=>window.writes.push({daybreak:on})}}
            contextControl={{baseId:'base',contextId:'extended',on:false}} onSelectModel={model=>window.writes.push({model})}
            onSetOptions={p=>{window.writes.push(p);if(p.effort)setEffort(p.effort)}} />
        </DropdownMenuContent></DropdownMenu>
    }
    createRoot(document.querySelector('#root')).render(<Fixture/>)` }
})
const index = read(path.join(desktop, 'dist/index.html'))
const sheet = index.match(/<link rel="stylesheet"[^>]* href="([^"]+)"/)[1]
const browser = await chromium.launch({ channel: process.env.MG_CHROME_CHANNEL || 'chrome' })
try {
  const page = await browser.newPage({ viewport: {width: 360, height: 720} })
  page.on('pageerror', e => console.error(e.message))
  await page.setContent('<html data-shell="portal"><body><div id="root"></div></body></html>')
  await page.evaluate(() => Object.defineProperty(navigator, 'platform', { value: 'Win32' }))
  const theme = ['00-tokens', '35-controls', '41-effort', '50-menus', '55-motion'].map(name => read(new URL(`../src/css/${name}.css`, import.meta.url)))
  for (const css of [read(path.join(desktop, 'dist', sheet)), ...theme]) {
    await page.addStyleTag({content: css})
  }
  await page.addScriptTag({content: outputFiles[0].text})
  await page.getByTestId('reasoning-pill').press('ArrowDown')
  const levels = page.getByRole('menuitemradio')
  const ultra = levels.filter({ hasText: 'Ultra (sends Max on this route)' })
  await expect(ultra).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('menu').evaluate(n => Promise.all(n.getAnimations().map(a => a.finished)))
  const geometry = await ultra.evaluate(row => {
    const range = document.createRange(); range.selectNodeContents(row.firstChild)
    const text = range.getBoundingClientRect()
    const switches = [...document.querySelectorAll('[role="switch"]')]
    const overlaps = switches.filter(s => {
      const r = s.getBoundingClientRect()
      return r.left < text.right && r.right > text.left && r.top < text.bottom && r.bottom > text.top
    }).map(s => s.parentNode.textContent.trim())
    return { overlaps, switches: switches.length, fits: text.left >= row.getBoundingClientRect().left && text.right <= row.getBoundingClientRect().right,
      animations: ['::before','::after'].map(p => getComputedStyle(row, p).animationName) }
  })
  assert.deepEqual(geometry.overlaps, [], 'Ultra label collides with: ' + geometry.overlaps.join(', '))
  assert.equal(geometry.switches, 5)
  assert.ok(geometry.fits, 'clamped label fits its row')
  assert.deepEqual(geometry.animations, ['none','none'])
  const rows = await levels.evaluateAll(items => items.map(n => ({ y:n.offsetTop, h:n.offsetHeight, font:parseFloat(getComputedStyle(n).fontSize) })))
  assert.equal(rows.length, 7)
  assert.ok(rows.every((r,i) => r.font > 0 && r.h > 0 && (!i || rows[i-1].y + rows[i-1].h <= r.y)), 'seven visible separate rows')
  const low = levels.filter({hasText: /^Low$/})
  await low.click({position: {x:4,y:5}})
  assert.deepEqual(await page.evaluate(() => window.writes), [{effort:'low'}], 'a row click must not also select by x coordinate')
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter')
  await expect(levels.filter({hasText:/^Medium$/})).toHaveAttribute('aria-checked','true')
  for (const toggle of await page.getByRole('switch').all()) await toggle.click()
  assert.deepEqual(await page.evaluate(() => window.writes.slice(-5)), [
    {effort:'none'}, {fast:true}, {serviceTier:'ultrafast'}, {daybreak:true}, {model:'extended'}
  ])
  // Changing effort rerenders the fixture with the no-fast-path route.
  await page.evaluate(() => { window.standardOnly = true })
  await low.click(); await page.getByRole('menuitem', {name:'Use standard speed'}).click()
  assert.deepEqual(await page.evaluate(() => window.writes.at(-1)), {serviceTier:'normal'})
  await page.keyboard.press('Escape'); await expect(page.getByRole('menu')).toHaveCount(0)
  console.log('PASS: 7 effort rows, 5 switch actions, Use standard speed; no label collisions or slider animations; pointer, arrows, Enter and Escape.')
} finally { await browser.close() }
