import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const moduleSrc = fs.readFileSync(path.join(root, 'src', 'modules', '60-highlights.js'), 'utf8')
const cssSrc = fs.readFileSync(path.join(root, 'src', 'css', '37-highlights.css'), 'utf8')

function loadHelpers() {
  const ctx = {
    MODULES: [],
    storage: { get: () => ({}), set: () => {} },
    Element: class {},
    Node: class {}
  }

  // Evaluate only the pure helper definitions above MODULES.push(...)
  const helpersOnly = moduleSrc.split('MODULES.push(')[0]

  vm.runInNewContext(
    `${helpersOnly}\nthis.__hl = { hlHash, hlCleanStore, hlResolveOffsets, hlSameAnchor, HL_COLORS };`,
    ctx
  )
  return ctx.__hl
}

test('37-highlights.css defines all four ::highlight buckets and glass pill', () => {
  for (const color of ['amber', 'cyan', 'mint', 'rose']) {
    assert.match(cssSrc, new RegExp(`::highlight\\(mg-hl-${color}\\)`))
  }
  assert.match(cssSrc, /#mg-hl-bar\b/)
  assert.match(cssSrc, /:root\[data-mg-motion='off'\] #mg-hl-bar/)
})

test('hlCleanStore filters invalid entries and preserves valid highlights', () => {
  const { hlCleanStore } = loadHelpers()
  const cleaned = hlCleanStore({
    msg1: [
      { id: 'a', color: 'amber', start: 0, end: 5, exact: 'hello', prefix: '', suffix: ' world' },
      { id: 'bad1', color: 'purple', start: 0, end: 2, exact: 'hi' },
      { id: 'bad2', color: 'cyan', start: 5, end: 2, exact: 'bad' },
      null
    ],
    empty: []
  })

  assert.deepEqual(Object.keys(cleaned), ['msg1'])
  assert.equal(cleaned.msg1.length, 1)
  assert.equal(cleaned.msg1[0].id, 'a')
})

test('hlResolveOffsets uses exact offset first, then disambiguates repeated phrases by prefix/suffix', () => {
  const { hlResolveOffsets } = loadHelpers()
  const text = 'Alpha beta target one. Later, another target two appears here.'

  assert.deepEqual(
    { ...hlResolveOffsets(text, { exact: 'target', start: 11, end: 17, prefix: 'Alpha beta ', suffix: ' one.' }) },
    { start: 11, end: 17 }
  )

  // Stale offset pointing near index 0 should still pick the second "target" via prefix/suffix
  assert.deepEqual(
    { ...hlResolveOffsets(text, { exact: 'target', start: 2, end: 8, prefix: 'Later, another ', suffix: ' two appears' }) },
    { start: 38, end: 44 }
  )
})

test('hlSameAnchor detects overlapping spans cleanly', () => {
  const { hlSameAnchor } = loadHelpers()

  assert.equal(hlSameAnchor({ start: 5, end: 10 }, { start: 9, end: 14 }), true)
  assert.equal(hlSameAnchor({ start: 5, end: 10 }, { start: 10, end: 14 }), false)
})

test('60-highlights never reads shadowed bare CSS.highlights (plugin.js declares const CSS = "...")', () => {
  const code = moduleSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

  assert.equal(/(?<![.\w])CSS\.highlights\b/.test(code), false)
  assert.match(code, /window\.CSS[\s\S]*highlights/)
})

