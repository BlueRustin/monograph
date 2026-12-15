import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const sidebarCss = fs.readFileSync(path.join(root, 'src', 'css', '20-sidebar.css'), 'utf8')
const motionCss = fs.readFileSync(path.join(root, 'src', 'css', '55-motion.css'), 'utf8')
const pluginSrc = fs.readFileSync(path.join(root, 'src', 'plugin.js'), 'utf8')
const appearanceSrc = fs.readFileSync(path.join(root, 'src', 'modules', '10-appearance.js'), 'utf8')

test('20-sidebar.css keeps lead dot hidden only when time slot exists', () => {
  assert.match(sidebarCss, /\.row-hover:has\(time\)\s+span\.grid\.shrink-0\[class\*="size-3\.5"\]/)
})

test('20-sidebar.css defines mutually-exclusive Working, Running, Needs you, and Unread tag styles', () => {
  assert.match(sidebarCss, /:root:not\(\[data-mg-tags="dots"\]\)[\s\S]*?\.row-hover\[data-working="true"\]:not\(:has\(\[aria-label="Needs your input"/)
  assert.match(sidebarCss, /content:\s*"Working";/)
  assert.match(sidebarCss, /content:\s*"Running";/)
  assert.match(sidebarCss, /content:\s*"Needs you";/)
  assert.match(sidebarCss, /#fbbf24/)
  assert.match(sidebarCss, /#34d399/)
  assert.match(sidebarCss, /:root\[data-mg-tags="dots"\]/)
})

test('55-motion.css does not dim or pulse urgent needs-input session titles', () => {
  assert.match(motionCss, /\.row-hover\[data-working="true"\]:not\(:has\(\[aria-label="Needs your input"/)
})

test('plugin.js and 10-appearance.js wire data-mg-tags toggle and palette action', () => {
  assert.match(pluginSrc, /root\.dataset\.mgTags\s*=\s*sessionTagsMode\(current\)/)
  assert.match(appearanceSrc, /id:\s*'monograph-session-tags'/)
  assert.match(appearanceSrc, /id:\s*'monograph-toggle-session-tags'/)
  assert.match(appearanceSrc, /sessionTags:\s*DEFAULTS\.sessionTags/)
})
