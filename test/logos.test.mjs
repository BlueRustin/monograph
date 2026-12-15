import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const index = JSON.parse(fs.readFileSync(path.join(root, 'src', 'logos', 'index.json'), 'utf8'))

test('subq transparent SVG exists and avoids <style> / unsafe tags', () => {
  const svg = fs.readFileSync(path.join(root, 'src', 'logos', 'subq.svg'), 'utf8')
  assert.match(svg, /^<svg\b/)
  assert.match(svg, /fill="#FEE235"/)
  assert.match(svg, /fill="#EA5324"/)
  assert.doesNotMatch(svg, /<style|<script|foreignObject/i)
})

test('subq/savant entry resolves cleanly before router fallbacks', () => {
  const idx = index.logos.findIndex(([name]) => name === 'subq')
  const openrouterIdx = index.logos.findIndex(([name]) => name === 'openrouter')
  assert.ok(idx >= 0, 'subq logo entry missing')
  assert.ok(idx < openrouterIdx, 'subq must precede openrouter fallback')
  const [, needles, color] = index.logos[idx]
  assert.ok(needles.includes('subq'))
  assert.ok(needles.includes('savant'))
  assert.match(color, /^#[0-9A-Fa-f]{6}$/)
})
