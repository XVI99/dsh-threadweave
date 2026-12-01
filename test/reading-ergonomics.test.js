import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../app.js', import.meta.url), 'utf8')
const css = await readFile(new URL('../styles.css', import.meta.url), 'utf8')
const preferencesKey = 'dsh-synapse:preferences:v1'
const widthProperty = '--card-inspector-preferred-width'
const scaleProperty = '--reading-scale'

function snippet(from, to) {
  const start = source.indexOf(from)
  const end = source.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start, `missing source boundary: ${from}`)
  return source.slice(start, end)
}

class Target {
  listeners = new Map()
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(handler)
  }
  removeEventListener(type, handler) { this.listeners.get(type)?.delete(handler) }
  fire(type, data = {}) {
    const event = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...data }
    for (const handler of [...this.listeners.get(type) ?? []]) handler(event)
    return event
  }
}

class Element extends Target {
  matches = new Map()
  classes = new Set()
  properties = new Map()
  style = {
    setProperty: (key, value) => this.properties.set(key, value),
    removeProperty: key => this.properties.delete(key),
  }
  classList = { toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name) }
  captured = new Set()
  isConnected = true
  closest(selector) { return this.matches.get(selector) ?? null }
  setPointerCapture(id) { this.captured.add(id) }
  hasPointerCapture(id) { return this.captured.has(id) }
  releasePointerCapture(id) { this.captured.delete(id) }
}
class HTMLElement extends Element {}
class HTMLDialogElement extends HTMLElement {}

function harness(readingSize = 'standard') {
  const document = new Target()
  const window = new Target()
  const app = new Target()
  const root = Object.assign(new HTMLElement(), { dataset: {} })
  const view = Object.assign(new HTMLElement(), { clientWidth: 1000 })
  const viewport = Object.assign(new HTMLElement(), {
    clientHeight: 720, getBoundingClientRect: () => ({ left: 10, top: 20 }),
  })
  const inspector = Object.assign(new HTMLElement(), { clientHeight: 500, getBoundingClientRect: () => ({ width: 460 }) })
  const divider = Object.assign(new HTMLElement(), { nextElementSibling: inspector, display: 'block' })
  const detail = Object.assign(new HTMLElement(), { clientHeight: 600 })
  const composer = new HTMLElement()
  const sidebar = new HTMLElement()
  const card = new HTMLElement()
  const scrollPosition = 167
  inspector.scrollTop = scrollPosition
  detail.scrollTop = scrollPosition
  for (const [element, selector, result] of [
    [inspector, '.card-inspector, .detail-view', inspector], [detail, '.card-inspector, .detail-view', detail],
    [composer, '.card-inspector, .detail-view', detail], [composer, 'input, textarea, select', composer],
    [divider, '.card-inspector-divider', divider], [divider, '.canvas-view', view],
    [card, '.canvas-viewport', viewport], [card, '.thread-card', card],
  ]) element.matches.set(selector, result)
  const state = { zoom: 1, canvasCamera: { x: -75, y: 39 }, inspectorCardId: 'card', mode: 'canvas', mapVisible: true }
  const storage = new Map([[preferencesKey, JSON.stringify({ readingSize })]])
  document.documentElement = root
  document.activeElement = composer
  document.querySelector = selector => ({ '.canvas-view': view, '.canvas-viewport': viewport })[selector] ?? null
  app.querySelectorAll = () => []
  const frames = new Map()
  let frameId = 0
  let canvasWrites = 0
  window.requestAnimationFrame = callback => (frames.set(++frameId, callback), frameId)
  window.cancelAnimationFrame = id => frames.delete(id)
  window.matchMedia = () => ({ matches: true })
  window.getComputedStyle = element => ({ display: element.display, visibility: element.visibility,
    getPropertyValue: name => /--card-inspector-(?:min-width|canvas-space)/.test(name) ? '320px' : '',
  })
  const context = vm.createContext({ app, document, window, Element, HTMLElement, HTMLDialogElement, state,
    DEFAULT_QUICK_PHRASES: [], localStorage: { getItem: name => storage.get(name), setItem: (name, value) => storage.set(name, value) },
    persistQuickPhrases() {}, closeCanvasMenu() {}, deferCanvasRefresh() {}, syncCanvasViewport() {},
    applyCanvasTransform() { canvasWrites++ },
  })
  vm.runInContext([
    snippet('const PREFERENCES_KEY =', 'const DEFAULT_QUICK_PHRASES ='),
    snippet('const DRAG_THRESHOLD =', 'function setCanvasFocus('),
    snippet("app.addEventListener('pointerdown', event => {\n  const viewport = canvasViewport", '// Track pointer-down'),
    snippet('function isEditableTarget(', '// Sending reuses the form submit path'),
    source.slice(source.lastIndexOf("window.addEventListener('resize', () => {")),
  ].join('\n'), context)
  const sample = (target, fields) => ({ target, pointerId: 1, button: 0, clientX: 400, clientY: 40, ...fields })
  return { context, state, storage, root, view, viewport, divider, inspector, detail, composer, sidebar, card, frames, document, window,
    get scale() { return Number(root.properties.get(scaleProperty) ?? 1) },
    get width() { return view.properties.get(widthProperty) },
    get canvasWrites() { return canvasWrites },
    wheel(target, fields = {}) { return app.fire('wheel', { target, deltaMode: 0, deltaY: -100, clientX: 10, clientY: 20, ...fields }) },
    down(target, fields) { return app.fire('pointerdown', sample(target, fields)) },
    pointer(type, fields) { return document.fire(type, sample(divider, fields)) },
    step() { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback()) },
  }
}

test('Ctrl+wheel shares reading typography without moving or resizing the canvas', () => {
  const h = harness()
  const camera = { ...h.state.canvasCamera }
  assert.equal(h.wheel(h.inspector, { ctrlKey: true }).defaultPrevented, true)
  const scale = h.scale
  assert.ok(scale > 1)
  h.state.mode = 'thread'
  assert.equal(h.wheel(h.detail, { ctrlKey: true, deltaY: 100 }).defaultPrevented, true)
  assert.ok(h.scale < scale)
  assert.ok(Math.abs(h.scale - 1) < 1e-12)
  assert.equal(h.state.zoom, 1)
  assert.deepEqual(h.state.canvasCamera, camera)
  assert.equal(h.canvasWrites, 0)
  assert.equal(h.inspector.scrollTop, 167)
  assert.equal(h.detail.scrollTop, 167)
  assert.equal(h.document.activeElement, h.composer)
})

test('reading wheel preserves ordinary scroll, editable input, unrelated surfaces and canvas modifier wheel', () => {
  const h = harness()
  for (const [target, fields] of [
    [h.inspector, {}], [h.detail, { metaKey: true }], [h.composer, { ctrlKey: true }], [h.sidebar, { ctrlKey: true }],
    [h.detail, { ctrlKey: true, deltaY: 0 }], [h.detail, { ctrlKey: true, deltaY: NaN }],
  ]) assert.equal(h.wheel(target, fields).defaultPrevented, false)
  assert.equal(h.wheel(h.card, { ctrlKey: true }).defaultPrevented, true)
  assert.ok(h.state.zoom > 1)
  assert.equal(h.canvasWrites, 1)
  assert.equal(h.scale, 1)
})

test('reading wheel clamps, consumes input at either limit and does not overwrite Settings', () => {
  const h = harness('large')
  assert.equal(h.root.dataset.readingSize, 'large')
  const saved = h.storage.get(preferencesKey)
  for (const [deltaY, limit] of [[-10_000, 1.75], [10_000, .8]]) {
    assert.equal(h.wheel(h.detail, { ctrlKey: true, deltaY }).defaultPrevented, true)
    assert.equal(h.wheel(h.detail, { ctrlKey: true, deltaY }).defaultPrevented, true)
    assert.equal(h.scale, limit)
  }
  assert.equal(h.storage.get(preferencesKey), saved)
  h.context.setPreference('theme', 'dark')
  assert.equal(h.scale, .8)
  h.context.setPreference('readingSize', 'standard')
  assert.equal(h.scale, 1)
  assert.equal(h.root.dataset.readingSize, 'standard')
  h.wheel(h.detail, { ctrlKey: true })
  h.context.restoreDefaultPreferences()
  assert.equal(h.scale, 1)
  assert.equal(h.root.dataset.readingSize, 'standard')
})

test('primary divider drag resizes from the visible width and clamps while keeping the map intact', () => {
  const h = harness()
  const camera = { ...h.state.canvasCamera }
  for (const fields of [{ button: 1 }, { button: 2 }, { isPrimary: false }]) {
    assert.equal(h.down(h.divider, fields).defaultPrevented, false)
    assert.equal(h.divider.hasPointerCapture(1), false)
  }
  assert.equal(h.down(h.divider).defaultPrevented, true)
  assert.equal(h.divider.hasPointerCapture(1), true)
  assert.equal(h.view.classes.has('is-resizing-inspector'), true)
  h.pointer('pointermove', { pointerId: 2, clientX: 340 })
  assert.equal(h.frames.size, 0)
  h.pointer('pointermove', { clientX: 340 })
  h.step()
  assert.equal(h.width, '520px')
  h.pointer('pointermove', { clientX: 0 })
  h.step()
  assert.equal(h.width, '680px')
  // Include a pointer-up sample even if its animation frame did not run.
  h.pointer('pointerup', { clientX: 800 })
  assert.equal(h.width, '320px')
  assert.equal(h.frames.size, 0)
  assert.equal(h.divider.hasPointerCapture(1), false)
  assert.equal(h.view.classes.has('is-resizing-inspector'), false)
  assert.equal(h.document.listeners.get('pointermove').size, 0)
  assert.deepEqual(h.state.canvasCamera, camera)
  assert.equal(h.state.zoom, 1)
  assert.equal(h.canvasWrites, 0)
  assert.equal(h.document.activeElement, h.composer)
})

test('width survives refresh; Escape cancels and the narrow sheet cannot start a drag', () => {
  const h = harness()
  h.down(h.divider)
  h.pointer('pointerup', { clientX: 280 })
  assert.equal(h.width, '580px')
  h.view.style.removeProperty(widthProperty) // A canvas morph reapplies the updated HTML attributes.
  h.context.syncCardInspectorLayout()
  assert.equal(h.width, '580px')
  h.inspector.getBoundingClientRect = () => ({ width: 480 }) // CSS-constrained by a smaller stage.
  h.view.clientWidth = 800
  h.down(h.divider)
  h.pointer('pointermove', { clientX: 430 })
  h.step()
  assert.equal(h.width, '450px')
  assert.equal(h.document.fire('keydown', { key: 'Escape' }).defaultPrevented, true)
  assert.equal(h.width, '580px')
  assert.equal(h.divider.hasPointerCapture(1), false)
  assert.equal(h.state.inspectorCardId, 'card')

  h.down(h.divider)
  h.pointer('pointermove', { clientX: 430 })
  h.view.clientWidth = 735
  h.divider.display = 'none'
  h.window.fire('resize')
  assert.equal(h.width, '580px')
  assert.equal(h.divider.hasPointerCapture(1), false)
  assert.equal(h.frames.size, 0)
  assert.equal(h.down(h.divider).defaultPrevented, false)
})

test('blur and capture loss finish only the owned pointer; detaching a divider stops pending work', () => {
  const h = harness()
  h.down(h.divider)
  h.pointer('pointermove', { clientX: 300 })
  h.divider.fire('lostpointercapture', { pointerId: 2 })
  assert.equal(h.divider.hasPointerCapture(1), true)
  h.window.fire('blur')
  assert.equal(h.width, '560px')
  assert.equal(h.divider.hasPointerCapture(1), false)
  h.down(h.divider)
  h.pointer('pointermove', { clientX: 260 })
  h.divider.isConnected = false
  h.context.syncCardInspectorLayout()
  assert.equal(h.width, '560px')
  assert.equal(h.frames.size, 0)
  assert.equal(h.document.listeners.get('pointermove').size, 0)
})

test('both reading presets feed scalable type and the narrow layout stays a bottom sheet', () => {
  assert.match(css, /--reading-base-font:\s*13px;[^\n]*--reading-font:\s*calc\(var\(--reading-base-font\) \* var\(--reading-scale, 1\)\)/)
  assert.match(css, /:root\[data-reading-size="large"\]\s*{[^}]*--reading-base-font:\s*16px/)
  assert.match(css, /\.card-inspector-answer\s*{[^}]*font-size:\s*var\(--reading-font\)/)
  assert.match(css, /\.message-body\s*{[^}]*font-size:\s*var\(--reading-font\)/)
  assert.doesNotMatch(css, /\.thread-answer\s*{[^}]*--reading-font/)
  assert.match(css, /\.card-inspector\s*{[^}]*width:\s*var\(--card-inspector-width\)/)
  assert.match(css, /@container\s*\(max-width:\s*760px\)\s*{\s*\.card-inspector\s*{[^}]*width:\s*100%[^}]*}[^@]*\.card-inspector-divider\s*{\s*display:\s*none/)
})
