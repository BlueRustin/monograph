// Run the shipped plugin and bundled SVG renderer without starting Desktop.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../extras/desktop-plugins/bloub-bots/plugin.js', import.meta.url), 'utf8')
  .replace("import { host } from '@hermes/plugin-sdk'", '')
  .replace('export default {', 'globalThis.plugin = {')

function chatFixture() {
  let now = 0, poll, profile = 'writer', busy = false
  const counts = { svg: 0, title: 0 }, pending = new Set()
  class Node {
    children = []; style = {}; offsetParent = {}; isConnected = true
    setAttribute() {} addEventListener() {}
    appendChild(el) { el.parentElement = this; this.children.push(el) }
    append(...els) { els.forEach(el => this.appendChild(el)) }
    querySelector(selector) { return this.children.find(el => `.${el.className}` === selector) }
    set innerHTML(value) { this.markup = value; counts.svg++ }
    set textContent(value) { this.text = value; counts.title++ }
    get textContent() { return this.text || '' }
  }
  const thread = new Node()
  const document = {
    body: thread, createElement: () => new Node(), createElementNS: () => new Node(),
    querySelector: () => null,
    querySelectorAll: sel => sel === '[data-slot="thread"]' ? [thread] : [],
    getElementById: id => thread.children.find(el => el.id === id)
  }
  const host = {
    state: { focusedSessionProfile: { get: () => profile }, busy: { get: () => busy } },
    request: async () => ({ profiles: [{ name: 'artist', ui_meta: { 'hermes-bots': { title: 'Studio', color: '#e8483f', shape: 'triangle' } } }] })
  }
  const env = {
    host, document, window: { addEventListener() {} }, console: { warn: e => assert.fail(e) },
    MutationObserver: class { observe() {} }, performance: { now: () => now },
    setInterval: fn => { poll = fn }, setTimeout: fn => { pending.add(fn); return fn }, clearTimeout: fn => pending.delete(fn)
  }
  runInNewContext(source, env)
  env.plugin.register({ onDispose() {} })
  return {
    counts, pill: thread.children[0], focus: p => { profile = p },
    poll() { now += 1500; busy = !busy; poll() },
    settle() { now += 700; for (const fn of pending) fn(); pending.clear() }
  }
}

test('polling an unchanged bot chat does not replace its settled SVG or title', () => {
  const f = chatFixture()
  f.settle()
  const before = { ...f.counts }
  for (let i = 0; i < 40; i++) f.poll()
  assert.deepEqual({ svg: f.counts.svg - before.svg, title: f.counts.title - before.title }, { svg: 0, title: 0 })
})

test('switching bots still updates the title, colour and settled shape in place', async () => {
  const f = chatFixture()
  const svg = f.pill.querySelector('.bb-pill-ic').children[0], title = f.pill.querySelector('.bb-pill-tx')
  f.settle()
  const bodyPath = () => /<path d="([^"]+)" fill="#fff"/.exec(svg.markup)[1]
  const original = bodyPath()
  assert.equal(title.textContent, 'writer')
  await new Promise(resolve => setImmediate(resolve)) // let the VM consume profiles.list metadata
  f.focus('artist'); f.poll(); f.settle()
  assert.equal(title.textContent, 'Studio')
  assert.match(svg.markup, /fill="#e8483f"/)
  assert.notEqual(bodyPath(), original)
})
