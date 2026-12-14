// ── Persistent chat highlights ─────────────────────────────────────────────
// Paints saved text highlights inside chat replies via Chromium's CSS Custom
// Highlight API (`CSS.highlights`), adding zero DOM wrappers or layout reflow.
//
// Storage: `storage.get('highlights', {})` keyed by message id (`data-message-id`
// or deterministic room fallback). Non-highlighted and actively streaming rows
// skip text scanning entirely so streaming stays untouched at 60+ fps.

const HL_KEY = 'highlights'
const HL_COLORS = ['amber', 'cyan', 'mint', 'rose']
const HL_PREFIX_LEN = 32
const HL_MAX_ITEMS_PER_MSG = 80
const HL_SCOPE = '[data-slot="aui_thread-viewport"], [data-room-transcript]'
const HL_MSG = '[data-message-id], [data-slot="aui_assistant-message-root"], [data-room-message]'
const HL_BODY = '[data-slot="aui_assistant-message-content"], [data-slot="aui_user-message-text"]'
const HL_IGNORE = 'button, [data-slot="aui_message-streaming-marker"], [data-room-message-actions], [data-room-message-meta], #mg-hl-bar'

function hlHash(text) {
  let hash = 2166136261

  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }

  return (hash >>> 0).toString(36)
}

function hlCleanStore(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {}
  }

  const out = {}

  for (const [msgKey, list] of Object.entries(raw)) {
    if (!msgKey || !Array.isArray(list) || !list.length) {
      continue
    }

    const valid = list.filter(
      item =>
        item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.exact === 'string' &&
        item.exact.length > 0 &&
        HL_COLORS.includes(item.color) &&
        Number.isInteger(item.start) &&
        Number.isInteger(item.end) &&
        item.end > item.start
    )

    if (valid.length) {
      out[msgKey] = valid.slice(0, HL_MAX_ITEMS_PER_MSG)
    }
  }

  return out
}

function hlMsgRoot(node) {
  const el = node instanceof Element ? node : node?.parentElement

  return el ? el.closest(HL_MSG) : null
}

function hlBodyOf(msgEl) {
  if (!msgEl) {
    return null
  }

  return msgEl.querySelector(HL_BODY) || msgEl
}

function hlIsStreaming(msgEl) {
  if (!msgEl) {
    return false
  }

  return msgEl.hasAttribute('data-message-streaming') || Boolean(msgEl.querySelector('[data-message-streaming="true"]'))
}

function hlCollectRuns(bodyEl) {
  const doc = bodyEl?.ownerDocument
  const showText = typeof NodeFilter === 'function' ? NodeFilter.SHOW_TEXT : 4

  if (!doc || !bodyEl) {
    return { text: '', runs: [] }
  }

  const walker = doc.createTreeWalker(bodyEl, showText, {
    acceptNode(node) {
      const parent = node.parentElement

      if (!parent || parent.tagName === 'SCRIPT' || parent.tagName === 'STYLE' || parent.closest(HL_IGNORE)) {
        return 2 // NodeFilter.FILTER_REJECT
      }

      return node.nodeValue ? 1 : 3 // FILTER_ACCEPT : FILTER_SKIP
    }
  })

  const runs = []
  let text = ''
  let offset = 0
  let cur

  while ((cur = walker.nextNode())) {
    const chunk = cur.nodeValue

    if (!chunk) {
      continue
    }

    runs.push({ node: cur, start: offset, end: offset + chunk.length })
    text += chunk
    offset += chunk.length
  }

  return { text, runs }
}

function hlOffsetAt(bodyEl, runs, targetNode, targetOffset) {
  for (const run of runs) {
    if (run.node === targetNode) {
      return run.start + Math.max(0, Math.min(targetOffset, run.end - run.start))
    }
  }

  if (!bodyEl || !runs.length || !(targetNode instanceof Node)) {
    return -1
  }

  // Triple-click or keyboard line selection may place range boundaries on Element nodes.
  const doc = bodyEl.ownerDocument
  const r = doc.createRange()

  try {
    r.setStart(runs[0].node, 0)
    r.setEnd(targetNode, targetOffset)
  } catch {
    return -1
  }

  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i]
    const cmpEnd = r.comparePoint(run.node, run.end - run.start)

    if (cmpEnd <= 0) {
      return run.end
    }

    const cmpStart = r.comparePoint(run.node, 0)

    if (cmpStart <= 0) {
      return run.start
    }
  }

  return 0
}

function hlRangeFromOffsets(doc, runs, start, end) {
  if (!doc || end <= start || !runs.length) {
    return null
  }

  let startNode = null
  let startOffset = 0
  let endNode = null
  let endOffset = 0

  for (const run of runs) {
    if (!startNode && start >= run.start && start < run.end) {
      startNode = run.node
      startOffset = start - run.start
    }

    if (end > run.start && end <= run.end) {
      endNode = run.node
      endOffset = end - run.start
      break
    }
  }

  if (!startNode || !endNode) {
    return null
  }

  try {
    const range = doc.createRange()

    range.setStart(startNode, startOffset)
    range.setEnd(endNode, endOffset)
    return range
  } catch {
    return null
  }
}

function hlResolveOffsets(fullText, item) {
  const { exact, start, end, prefix = '', suffix = '' } = item

  if (!exact || !fullText) {
    return null
  }

  if (start >= 0 && end <= fullText.length && fullText.slice(start, end) === exact) {
    return { start, end }
  }

  let bestScore = -1
  let bestStart = -1
  let idx = fullText.indexOf(exact)

  while (idx >= 0) {
    let score = 0

    if (prefix) {
      const actualPrefix = fullText.slice(Math.max(0, idx - prefix.length), idx)

      if (actualPrefix === prefix) {
        score += 4
      } else if (actualPrefix.endsWith(prefix.slice(-10))) {
        score += 2
      }
    }

    if (suffix) {
      const afterIdx = idx + exact.length
      const actualSuffix = fullText.slice(afterIdx, afterIdx + suffix.length)

      if (actualSuffix === suffix) {
        score += 4
      } else if (actualSuffix.startsWith(suffix.slice(0, 10))) {
        score += 2
      }
    }

    const distPenalty = Math.abs(idx - start) / Math.max(1, fullText.length)
    const total = score - distPenalty

    if (total > bestScore) {
      bestScore = total
      bestStart = idx
    }

    idx = fullText.indexOf(exact, idx + 1)
  }

  return bestStart >= 0 ? { start: bestStart, end: bestStart + exact.length } : null
}

function hlMsgKey(msgEl) {
  if (!msgEl) {
    return ''
  }

  const direct = msgEl.dataset?.messageId

  if (direct) {
    return direct
  }

  if (msgEl.dataset?.mgHlKey) {
    return msgEl.dataset.mgHlKey
  }

  const role = msgEl.getAttribute('data-room-message') || msgEl.getAttribute('data-role') || 'msg'
  const norm = (hlBodyOf(msgEl)?.textContent || '').replace(/\s+/g, ' ').trim()

  if (!norm) {
    return ''
  }

  const key = `${role}:${hlHash(norm.slice(0, 140))}:${norm.length}`

  msgEl.dataset.mgHlKey = key
  return key
}

function hlSameAnchor(a, b) {
  return Math.max(a.start, b.start) < Math.min(a.end, b.end)
}

function hlCreateBar(onPickColor, onErase) {
  const bar = document.createElement('div')

  bar.id = 'mg-hl-bar'
  bar.hidden = true
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', 'Highlight text')

  bar.addEventListener('pointerdown', e => {
    // Keep text selection alive until click fires on desktop.
    e.preventDefault()
    e.stopPropagation()
  })

  for (const color of HL_COLORS) {
    const dot = document.createElement('button')

    dot.type = 'button'
    dot.className = 'mg-hl-dot'
    dot.dataset.mgHlColor = color
    dot.title = `Highlight (${color})`
    dot.setAttribute('aria-label', `Highlight ${color}`)
    dot.addEventListener('click', e => {
      e.stopPropagation()
      onPickColor(color)
    })
    bar.appendChild(dot)
  }

  const sep = document.createElement('span')

  sep.className = 'mg-hl-sep'
  sep.setAttribute('aria-hidden', 'true')
  bar.appendChild(sep)

  const erase = document.createElement('button')

  erase.type = 'button'
  erase.className = 'mg-hl-erase'
  erase.title = 'Remove highlight'
  erase.setAttribute('aria-label', 'Remove highlight')
  erase.innerHTML =
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 13.5h11"/><path d="M9.7 2.8 13.2 6.3 6.8 12.7H3.3V9.2z"/></svg>'
  erase.addEventListener('click', e => {
    e.stopPropagation()
    onErase()
  })
  bar.appendChild(erase)

  return { bar, sep, erase }
}

MODULES.push({
  id: 'highlights',
  start() {
    let store = hlCleanStore(storage?.get?.(HL_KEY, {}))
    let enabled = getConfig?.().highlights !== 'off'
    let storeRev = 1
    let paintFrame = 0
    let selTimer = 0
    let pendingTarget = null
    let hideFrame = 0

    // `monograph` defines top-level `const CSS = "..."`, so read the browser API off window.
    const hlRegistry = (typeof window !== 'undefined' ? window.CSS : globalThis.CSS)?.highlights
    const HighlightCtor = typeof Highlight === 'function' ? Highlight : window?.Highlight

    if (!hlRegistry || typeof HighlightCtor !== 'function') {
      return () => undefined
    }

    const registry = new Map()
    const renderedByMsg = new WeakMap()

    for (const color of HL_COLORS) {
      const hl = new HighlightCtor()

      hl.priority = 1
      registry.set(color, hl)
      hlRegistry.set(`mg-hl-${color}`, hl)
    }

    const { bar, sep, erase } = hlCreateBar(pickColor, eraseTarget)

    document.body.appendChild(bar)

    const saveStore = () => {
      storeRev += 1
      storage?.set?.(HL_KEY, store)
    }

    const hideBar = () => {
      cancelAnimationFrame(hideFrame)
      pendingTarget = null

      if (bar.hidden) {
        return
      }

      delete bar.dataset.mgHlOpen
      hideFrame = requestAnimationFrame(() => {
        if (!bar.dataset.mgHlOpen) {
          bar.hidden = true
        }
      })
    }

    const showBar = (rect, target) => {
      cancelAnimationFrame(hideFrame)
      pendingTarget = target

      const activeColors = new Set(target.overlaps.map(item => item.color))

      for (const dot of bar.querySelectorAll('.mg-hl-dot')) {
        dot.toggleAttribute('data-mg-hl-active', activeColors.has(dot.dataset.mgHlColor))
      }

      const canErase = target.overlaps.length > 0

      sep.hidden = !canErase
      erase.hidden = !canErase
      bar.hidden = false

      const barW = canErase ? 132 : 102
      const barH = 30
      const cx = rect.left + rect.width / 2
      const clampedX = Math.max(barW / 2 + 10, Math.min(window.innerWidth - barW / 2 - 10, cx))
      const placeBelow = rect.top < 58

      bar.dataset.mgHlSide = placeBelow ? 'below' : 'above'
      bar.style.left = `${Math.round(clampedX)}px`
      bar.style.top = `${Math.round(placeBelow ? Math.min(window.innerHeight - barH - 8, rect.bottom + 38) : Math.max(8, rect.top - barH - 12))}px`

      requestAnimationFrame(() => {
        if (!bar.hidden) {
          bar.dataset.mgHlOpen = ''
        }
      })
    }

    const paintNow = () => {
      paintFrame = 0

      const buckets = new Map(HL_COLORS.map(color => [color, []]))
      const hasAny = enabled && Object.keys(store).length > 0

      if (hasAny) {
        for (const scope of document.querySelectorAll(HL_SCOPE)) {
          for (const msgEl of scope.querySelectorAll(HL_MSG)) {
            const msgKey = hlMsgKey(msgEl)
            const items = msgKey ? store[msgKey] : null

            if (!items?.length || hlIsStreaming(msgEl)) {
              renderedByMsg.delete(msgEl)
              continue
            }

            const bodyEl = hlBodyOf(msgEl)

            if (!bodyEl) {
              continue
            }

            const cached = renderedByMsg.get(msgEl)
            const fastSig = `${storeRev}:${bodyEl.textContent?.length ?? 0}`

            if (cached && cached.fastSig === fastSig && cached.bodyEl === bodyEl) {
              for (const entry of cached.entries) {
                buckets.get(entry.item.color)?.push(entry.range)
              }

              continue
            }

            const { text, runs } = hlCollectRuns(bodyEl)
            const entries = []

            for (const item of items) {
              const resolved = hlResolveOffsets(text, item)

              if (!resolved) {
                continue
              }

              const range = hlRangeFromOffsets(bodyEl.ownerDocument, runs, resolved.start, resolved.end)

              if (!range) {
                continue
              }

              entries.push({ item, range, start: resolved.start, end: resolved.end })
              buckets.get(item.color)?.push(range)
            }

            renderedByMsg.set(msgEl, { fastSig, bodyEl, entries })
          }
        }
      }

      for (const [color, hl] of registry) {
        hl.clear()

        for (const range of buckets.get(color) || []) {
          hl.add(range)
        }
      }
    }

    const schedulePaint = () => {
      if (!paintFrame) {
        paintFrame = requestAnimationFrame(paintNow)
      }
    }

    function pickColor(color) {
      const target = pendingTarget

      if (!target) {
        return
      }

      const { msgKey, start, end, exact, prefix, suffix, overlaps } = target
      const existing = Array.isArray(store[msgKey]) ? [...store[msgKey]] : []

      if (target.mode === 'existing' && overlaps.length) {
        const ids = new Set(overlaps.map(item => item.id))

        store[msgKey] = existing.map(item => (ids.has(item.id) ? { ...item, color } : item))
      } else {
        const filtered = overlaps.length ? existing.filter(item => !hlSameAnchor(item, { start, end })) : existing

        filtered.push({
          id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
          color,
          start,
          end,
          exact,
          prefix,
          suffix
        })
        store[msgKey] = filtered.slice(-HL_MAX_ITEMS_PER_MSG)
      }

      saveStore()
      schedulePaint()
      window.getSelection()?.removeAllRanges?.()
      hideBar()
    }

    function eraseTarget() {
      const target = pendingTarget

      if (!target || !target.overlaps.length) {
        hideBar()
        return
      }

      const ids = new Set(target.overlaps.map(item => item.id))
      const remaining = (store[target.msgKey] || []).filter(item => !ids.has(item.id))

      if (remaining.length) {
        store[target.msgKey] = remaining
      } else {
        delete store[target.msgKey]
      }

      saveStore()
      schedulePaint()
      window.getSelection()?.removeAllRanges?.()
      hideBar()
    }

    const inspectSelection = () => {
      selTimer = 0

      if (!enabled) {
        return
      }

      const sel = window.getSelection()

      if (!sel || sel.isCollapsed || sel.rangeCount < 1) {
        return
      }

      const range = sel.getRangeAt(0)

      if (!range || range.collapsed) {
        return
      }

      const startMsg = hlMsgRoot(range.startContainer)
      const endMsg = hlMsgRoot(range.endContainer)

      if (!startMsg || startMsg !== endMsg || hlIsStreaming(startMsg)) {
        hideBar()
        return
      }

      const bodyEl = hlBodyOf(startMsg)

      if (!bodyEl || !startMsg.contains(range.commonAncestorContainer)) {
        hideBar()
        return
      }

      const { text, runs } = hlCollectRuns(bodyEl)

      if (!runs.length || !text) {
        return
      }

      let start = hlOffsetAt(bodyEl, runs, range.startContainer, range.startOffset)
      let end = hlOffsetAt(bodyEl, runs, range.endContainer, range.endOffset)

      if (start < 0 || end <= start) {
        hideBar()
        return
      }

      start = Math.max(0, Math.min(start, text.length))
      end = Math.max(0, Math.min(end, text.length))

      const exact = text.slice(start, end)

      if (!exact.trim()) {
        hideBar()
        return
      }

      const msgKey = hlMsgKey(startMsg)

      if (!msgKey) {
        return
      }

      const rect = range.getBoundingClientRect()

      if (!rect || (!rect.width && !rect.height)) {
        return
      }

      const overlaps = (store[msgKey] || []).filter(item => hlSameAnchor(item, { start, end }))

      showBar(rect, {
        mode: 'selection',
        msgKey,
        start,
        end,
        exact,
        prefix: text.slice(Math.max(0, start - HL_PREFIX_LEN), start),
        suffix: text.slice(end, end + HL_PREFIX_LEN),
        overlaps
      })
    }

    const scheduleInspect = () => {
      clearTimeout(selTimer)
      selTimer = setTimeout(inspectSelection, 90)
    }

    const onPointerDown = e => {
      if (e.target instanceof Element && e.target.closest('#mg-hl-bar')) {
        return
      }

      // Allow right-clicking selected text (e.g. Copy) without dismissing the bar first.
      if (e.button === 2 && !bar.hidden) {
        return
      }

      hideBar()
    }

    const onPointerUp = e => {
      if (!enabled || e.button !== 0 || (e.target instanceof Element && e.target.closest('#mg-hl-bar'))) {
        return
      }

      scheduleInspect()
    }

    const onClick = e => {
      if (!enabled || (e.target instanceof Element && e.target.closest('#mg-hl-bar, a, button, input, textarea, select, summary, [role="button"]'))) {
        return
      }

      const sel = window.getSelection()

      if (sel && !sel.isCollapsed) {
        return
      }

      const msgEl = hlMsgRoot(e.target)
      const cached = msgEl ? renderedByMsg.get(msgEl) : null

      if (!msgEl || !cached?.entries?.length) {
        return
      }

      const msgKey = hlMsgKey(msgEl)
      const x = e.clientX
      const y = e.clientY

      for (const entry of cached.entries) {
        for (const r of entry.range.getClientRects()) {
          if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
            showBar(r, {
              mode: 'existing',
              msgKey,
              start: entry.start,
              end: entry.end,
              exact: entry.item.exact,
              overlaps: [entry.item]
            })
            return
          }
        }
      }
    }

    const onKeyUp = e => {
      if (e.key === 'Escape') {
        hideBar()
        return
      }

      if (enabled && e.shiftKey) {
        scheduleInspect()
      }
    }

    const onScroll = () => {
      if (!bar.hidden) {
        hideBar()
      }
    }

    const mo = new MutationObserver(recs => {
      if (!enabled || !Object.keys(store).length) {
        return
      }

      for (const rec of recs) {
        if (rec.type === 'attributes') {
          if (rec.target instanceof Element && rec.target.closest(HL_SCOPE)) {
            schedulePaint()
            return
          }

          continue
        }

        if ((rec.addedNodes.length || rec.removedNodes.length) && rec.target instanceof Element && rec.target.closest(HL_SCOPE)) {
          schedulePaint()
          return
        }
      }
    })

    mo.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-message-streaming', 'data-message-id']
    })

    const unsubConfig = typeof subscribe === 'function'
      ? subscribe(() => {
          const next = getConfig?.().highlights !== 'off'

          if (next === enabled) {
            return
          }

          enabled = next

          if (!enabled) {
            clearTimeout(selTimer)
            hideBar()
          }

          schedulePaint()
        })
      : () => undefined

    const onSelectionChange = () => {
      if (!enabled) {
        return
      }

      const sel = window.getSelection()

      if (!sel || sel.isCollapsed) {
        if (pendingTarget?.mode === 'selection') {
          hideBar()
        }

        return
      }

      clearTimeout(selTimer)
      selTimer = setTimeout(inspectSelection, 130)
    }

    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('pointerup', onPointerUp, true)
    document.addEventListener('selectionchange', onSelectionChange)
    document.addEventListener('click', onClick, true)
    document.addEventListener('keyup', onKeyUp, true)
    document.addEventListener('scroll', onScroll, true)

    schedulePaint()

    return () => {
      clearTimeout(selTimer)
      cancelAnimationFrame(paintFrame)
      cancelAnimationFrame(hideFrame)
      unsubConfig()
      mo.disconnect()
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('pointerup', onPointerUp, true)
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('keyup', onKeyUp, true)
      document.removeEventListener('scroll', onScroll, true)
      bar.remove()

      for (const color of HL_COLORS) {
        hlRegistry.delete(`mg-hl-${color}`)
      }
    }
  }
})
