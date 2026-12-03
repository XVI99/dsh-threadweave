import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../app.js', import.meta.url), 'utf8')
const snippet = (from, to) => {
  const start = source.indexOf(from)
  const end = source.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start, `missing boundary: ${from}`)
  return source.slice(start, end)
}
const plain = value => JSON.parse(JSON.stringify(value))

class EventTarget {
  listeners = new Map()
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(listener)
  }
  removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener) }
  dispatch(type, fields = {}) {
    const event = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...fields }
    for (const listener of [...this.listeners.get(type) ?? []]) listener(event)
    return event
  }
}
class Element extends EventTarget {
  dataset = {}
  matches = new Map()
  attributes = new Map()
  style = {}
  isConnected = true
  parentElement = null
  textContent = ''
  captured = new Set()
  classes = new Set()
  classList = {
    add: (...names) => names.forEach(name => this.classes.add(name)),
    remove: (...names) => names.forEach(name => this.classes.delete(name)),
    toggle: (name, force) => force ? this.classes.add(name) : this.classes.delete(name),
  }
  closest(selector) { return this.matches.get(selector) ?? null }
  contains(element) {
    for (; element; element = element.parentElement) if (element === this) return true
    return false
  }
  setAttribute(name, value) { this.attributes.set(name, value) }
  removeAttribute(name) { this.attributes.delete(name) }
  setPointerCapture(id) { this.captured.add(id) }
  hasPointerCapture(id) { return this.captured.has(id) }
  releasePointerCapture(id) { this.captured.delete(id) }
}
class HTMLElement extends Element {}
class HTMLTextAreaElement extends HTMLElement {}
class HTMLFormElement extends HTMLElement {}
class HTMLDialogElement extends HTMLElement {}

function harness() {
  const document = new EventTarget()
  const window = new EventTarget()
  const app = new EventTarget()
  const view = new HTMLElement()
  const status = new HTMLElement()
  const viewport = new HTMLElement()
  const card = new HTMLElement()
  const title = new HTMLElement()
  const targetCard = new HTMLElement()
  const targetTitle = new HTMLElement()
  const frames = new Map()
  const timers = new Map()
  const saves = []
  const actions = []
  const merges = []
  let nextFrame = 0
  let nextTimer = 0
  let now = 0
  viewport.focus = () => { document.activeElement = viewport }
  viewport.matches.set('.canvas-viewport, .canvas-controls', viewport)
  viewport.matches.set('.canvas-viewport', viewport)
  viewport.matches.set('.canvas-view', view)
  view.querySelector = selector => selector === '[data-drag-merge-status]' ? status : null
  viewport.getBoundingClientRect = () => ({ width: 1000, height: 700, left: 0, top: 0 })
  card.style = { left: '100px', top: '200px' }
  card.dataset = { cardId: 'a', positionKey: 'alias' }
  card.parentElement = targetCard.parentElement = viewport
  title.parentElement = card
  targetTitle.parentElement = targetCard
  targetCard.dataset.cardId = 'b'
  targetTitle.matches.set('.thread-card', targetCard)
  for (const [selector, result] of [
    ['.canvas-viewport', viewport], ['.thread-card', card],
    ['[data-drag-card], [data-card-drag-title]', title],
    ['button, a, select, [role="button"]', title],
  ]) title.matches.set(selector, result)
  document.activeElement = viewport
  document.querySelector = selector => selector === '.canvas-viewport' ? viewport : null
  document.elementsFromPoint = (x, y) => x >= 200 && x < 300 && y >= 0 && y < 100 && targetCard.isConnected
    ? [title, card, targetTitle, targetCard, viewport] : [title, card, viewport]
  app.querySelectorAll = () => []
  window.requestAnimationFrame = callback => { const id = ++nextFrame; frames.set(id, callback); return id }
  window.cancelAnimationFrame = id => frames.delete(id)
  window.setTimeout = (callback, delay) => { const id = ++nextTimer; timers.set(id, { callback, at: now + delay }); return id }
  window.clearTimeout = id => timers.delete(id)
  const dataCard = { id: 'a', position: { x: 100, y: 200 }, source: { sessionId: 'one', atSeq: 1 } }
  const dataTarget = { id: 'b', position: { x: 400, y: 200 }, source: { sessionId: 'two', atSeq: 1 } }
  const reflows = []
  const context = vm.createContext({
    document, window, app, Element, HTMLElement, HTMLTextAreaElement, HTMLFormElement, HTMLDialogElement,
    performance: { now: () => now },
    state: { zoom: .5, mode: 'canvas', mapVisible: true, canvasCamera: { x: -20, y: 30 }, draft: null, workspace: { threads: [] },
      canvasCardsById: new Map([['a', dataCard], ['b', dataTarget]]), inspectorCardId: null },
    mergeCardSource: card => card?.source ?? null,
    openCardMergeDraft: (from, to) => merges.push({ from, to, originalRestored: card.style.left === '100px' && card.style.top === '200px', dragging: context.state.dragging }),
    preferences: { sendShortcut: 'modifier-enter' },
    canvasGraphCache: { index: { set() {} } }, regionView: null,
    activeSelectMenu: null, activeCanvasMenu: null, canvasZoomAnimation: null, pendingWheelPan: null,
    refreshCardConnectors() {}, applyCanvasTransform() {}, syncCanvasViewport() {}, deferCanvasRefresh() {},
    invalidateCanvasGraph: () => reflows.push('invalidate'), visibleThreads: threads => threads,
    ensureCanvasGraph: () => reflows.push('reflow'), syncCanvasDraft: () => reflows.push('draft'),
    rememberCardPosition: (id, position, aliases) => saves.push({ id, position: plain(position), aliases: [...aliases] }),
    cancelCanvasZoom() {}, closeSelectMenu() {}, closeCanvasMenu() {}, closeCardInspector() {},
    zoomCanvasAtCenter: delta => actions.push(['zoom', delta]),
    fitCanvasCards: selected => actions.push(['fit', selected]),
    focusActiveCard: options => actions.push(['focus', plain(options)]),
    openShortcutHelp: () => actions.push(['help']),
  })
  vm.runInContext([
    snippet('const DRAG_THRESHOLD =', 'function zoomCanvas('),
    snippet("app.addEventListener('pointerdown', event => {\n  const viewport = canvasViewport", "app.addEventListener('wheel', event =>"),
    snippet('function isEditableTarget(', "app.addEventListener('dblclick', event =>"),
  ].join('\n'), context)
  const pointer = (type, fields = {}) => ({ pointerId: 1, button: 0, clientX: 10, clientY: 10, target: title, ...fields })
  return {
    context, state: context.state, viewport, title, card, dataCard, dataTarget, targetCard, status, merges, saves, frames, timers, document, window, app, actions, reflows,
    down: fields => app.dispatch('pointerdown', pointer('pointerdown', fields)),
    move: fields => document.dispatch('pointermove', pointer('pointermove', fields)),
    up: fields => document.dispatch('pointerup', pointer('pointerup', fields)),
    cancel: fields => document.dispatch('pointercancel', pointer('pointercancel', fields)),
    step() { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback()) },
    advance(ms) {
      const until = now + ms
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        const [id, { at, callback }] = due
        timers.delete(id)
        now = at
        callback()
      }
      now = until
    },
    key: (key, fields = {}) => document.dispatch('keydown', { key, target: document.activeElement, ...fields }),
  }
}

test('only primary left title drags move cards, and subthreshold clicks never save a position', () => {
  const h = harness()
  for (const fields of [{ button: 2 }, { isPrimary: false }]) {
    h.down(fields)
    assert.equal(h.state.dragging, undefined)
  }
  h.down()
  h.move({ clientX: 12, clientY: 12 })
  h.up({ clientX: 12, clientY: 12 })
  assert.deepEqual(h.saves, [])
  assert.deepEqual(plain(h.dataCard.position), { x: 100, y: 200 })
  h.down()
  h.move({ pointerId: 2, clientX: 110 })
  assert.equal(h.frames.size, 0)
  h.move({ clientX: 20, clientY: 15 })
  h.step()
  assert.deepEqual(plain(h.dataCard.position), { x: 120, y: 210 })
  assert.equal(h.card.hasPointerCapture(1), true)
  assert.deepEqual(h.reflows, [])
  h.up({ clientX: 25, clientY: 20 })
  assert.deepEqual(h.saves, [{ id: 'a', position: { x: 130, y: 220 }, aliases: ['alias'] }])
  assert.deepEqual(h.reflows, ['invalidate', 'reflow'])
  assert.deepEqual(plain(h.state.canvasCamera), { x: -20, y: 30 })
  assert.equal(h.state.zoom, .5)
  assert.equal(h.card.hasPointerCapture(1), false)
  assert.equal(h.state.dragging, false)
})

test('Escape restores an unfinished card drag and cleans up pending frames', () => {
  const h = harness()
  h.down()
  h.move({ clientX: 60, clientY: 40 })
  h.step()
  h.move({ clientX: 70 })
  h.key('Escape')
  assert.deepEqual(plain(h.dataCard.position), { x: 100, y: 200 })
  assert.equal(h.frames.size, 0)
  assert.equal(h.card.hasPointerCapture(1), false)
  assert.deepEqual(h.saves, [])
  assert.deepEqual(h.reflows, [])
  assert.equal(h.document.listeners.get('pointermove').size, 0)
  h.move({ clientX: 100 })
  assert.equal(h.frames.size, 0)
})

test('window blur commits an unfinished card drag instead of snapping it back', () => {
  // A release that moves focus out of the iframe arrives after the user has
  // already positioned the card; the gesture commits at that position (the
  // bug was restoring the drag origin on this path).
  const h = harness()
  h.down()
  h.move({ clientX: 60, clientY: 40 })
  h.step()
  h.move({ clientX: 70 })
  h.window.dispatch('blur')
  assert.deepEqual(plain(h.dataCard.position), { x: 220, y: 200 })
  assert.equal(h.frames.size, 0)
  assert.equal(h.card.hasPointerCapture(1), false)
  assert.equal(h.saves.length, 1)
  assert.deepEqual(h.saves[0].position, { x: 220, y: 200 })
  assert.equal(h.document.listeners.get('pointermove').size, 0)
  h.move({ clientX: 100 })
  assert.equal(h.frames.size, 0)
})

function assertMergeIdle(h) {
  assert.equal(h.card.classes.has('drag-merge-source'), false)
  assert.equal(h.targetCard.classes.has('drag-merge-target'), false)
  assert.equal(h.targetCard.classes.has('is-merge-ready'), false)
  assert.equal(h.status.attributes.has('data-drag-merge-phase'), false)
  assert.equal(h.status.textContent, '')
  assert.equal(h.timers.size, 0)
}

const overTarget = { clientX: 230, clientY: 25 }
test('merge highlights immediately, becomes ready at 750 ms, and only opens on release', () => {
  const h = harness()
  h.down()
  h.move(overTarget)
  h.step()
  assert.notDeepEqual(plain(h.dataCard.position), { x: 100, y: 200 })
  assert.equal(h.card.classes.has('drag-merge-source'), true)
  assert.equal(h.targetCard.classes.has('drag-merge-target'), true)
  assert.equal(h.status.attributes.get('data-drag-merge-phase'), 'holding')
  assert.match(h.status.textContent, /停留片刻以合并/)
  h.advance(749)
  h.move({ ...overTarget, clientX: 240 }) // Another point on the same card does not restart the hold.
  assert.equal(h.targetCard.classes.has('is-merge-ready'), false)
  h.advance(1)
  assert.equal(h.targetCard.classes.has('is-merge-ready'), true)
  assert.equal(h.status.attributes.get('data-drag-merge-phase'), 'ready')
  assert.match(h.status.textContent, /松开以合并/)
  h.advance(5000)
  assert.deepEqual(h.merges, [])
  h.up(overTarget)
  assert.deepEqual(h.merges, [{ from: 'a', to: 'b', originalRestored: true, dragging: false }])
  assert.deepEqual(plain(h.dataCard.position), { x: 100, y: 200 })
  assert.equal(h.dataCard.positionLocked, undefined)
  assert.deepEqual(h.saves, [])
  assertMergeIdle(h)
})

test('leaving a merge target restarts the entire hold, including coalesced excursions', () => {
  const h = harness()
  h.down()
  h.move(overTarget)
  h.advance(500)
  h.move({ clientX: 130 })
  assertMergeIdle(h)
  h.move(overTarget)
  h.advance(500)
  h.move({ ...overTarget, getCoalescedEvents: () => [{ clientX: 130, clientY: 10 }, overTarget] })
  h.advance(749)
  assert.equal(h.targetCard.classes.has('is-merge-ready'), false)
  h.advance(1)
  assert.equal(h.targetCard.classes.has('is-merge-ready'), true)
  h.up(overTarget)
  assert.equal(h.merges.length, 1)
  assertMergeIdle(h)
})

test('drop coordinates are rechecked and early drops do not stack on an eligible card', () => {
  const h = harness()
  h.down()
  h.move(overTarget)
  h.advance(749)
  h.up(overTarget)
  assert.deepEqual(h.merges, [])
  assert.deepEqual(h.saves, [])
  assert.deepEqual(plain(h.dataCard.position), { x: 100, y: 200 })
  assertMergeIdle(h)

  h.down()
  h.move(overTarget)
  h.advance(750)
  assert.equal(h.targetCard.classes.has('is-merge-ready'), true)
  h.up({ clientX: 130 }) // No preceding move: use the pointerup sample, not the remembered target.
  assert.deepEqual(h.merges, [])
  assert.deepEqual(h.saves, [{ id: 'a', position: { x: 340, y: 200 }, aliases: ['alias'] }])
  assertMergeIdle(h)
})

test('Escape, pointercancel and lost capture cancel both pending and ready merges', () => {
  for (const cancel of [h => h.key('Escape'), h => h.cancel(), h => h.card.dispatch('lostpointercapture', { pointerId: 1 })]) {
    for (const elapsed of [250, 750]) {
      const h = harness()
      h.down()
      h.move(overTarget)
      h.step()
      h.advance(elapsed)
      assert.equal(h.targetCard.classes.has('is-merge-ready'), elapsed === 750)
      cancel(h)
      assertMergeIdle(h)
      h.up(overTarget)
      h.advance(750)
      assert.deepEqual(h.merges, [])
      assert.deepEqual(h.saves, [])
      assert.deepEqual(plain(h.dataCard.position), { x: 100, y: 200 })
    }
  }
})

test('pending, identical or unavailable answer sources never arm a merge', () => {
  for (const makeIneligible of [
    h => { h.dataCard.source = null },
    h => { h.dataTarget.source = null },
    h => { h.dataTarget.source = { ...h.dataCard.source } },
    h => { h.state.draft = { kind: 'new' } },
  ]) {
    const h = harness()
    makeIneligible(h)
    h.down()
    h.move(overTarget)
    assertMergeIdle(h)
    h.advance(750)
    h.up(overTarget)
    assert.deepEqual(h.merges, [])
    assert.equal(h.saves.length, 1)
  }
})

test('Space and middle button pan in screen pixels, then release temporary mode on blur', () => {
  for (const mode of ['space', 'middle', 'hand']) {
    const h = harness()
    if (mode === 'space') h.key(' ')
    if (mode === 'hand') h.key('h')
    h.down({ button: mode === 'middle' ? 1 : 0 })
    h.move({ clientX: 60, clientY: 30 })
    h.up({ clientX: 60, clientY: 30 })
    assert.deepEqual(plain(h.state.canvasCamera), { x: 30, y: 50 })
    assert.deepEqual(plain(h.dataCard.position), { x: 100, y: 200 })
    assert.deepEqual(h.saves, [])
    h.window.dispatch('blur')
    assert.equal(vm.runInContext('spacePan', h.context), false)
  }
})

test('map keys respect focus, modifiers and composition; fit uses physical Digit keys', () => {
  const h = harness()
  h.key('!', { shiftKey: true, code: 'Digit1' })
  h.key('@', { shiftKey: true, code: 'Digit2' })
  h.key('f')
  assert.deepEqual(h.actions, [['fit', false], ['fit', true], ['focus', { preferSelection: true }]])
  const input = new HTMLTextAreaElement()
  input.matches.set('input, textarea, select', input)
  h.document.activeElement = input
  h.key('h')
  h.key('+')
  h.document.activeElement = h.viewport
  h.key('+', { ctrlKey: true })
  h.key('h', { isComposing: true })
  h.document.activeElement = new HTMLElement()
  h.key('f')
  assert.equal(h.actions.length, 3)
  assert.equal(vm.runInContext('canvasTool', h.context), 'select')
})

test('Space keeps native button activation instead of entering temporary pan mode', () => {
  const h = harness()
  const button = new HTMLElement()
  button.matches.set('.canvas-viewport, .canvas-controls', button)
  button.matches.set('button, [role="button"]', button)
  h.document.activeElement = button
  const event = h.key(' ')
  assert.equal(event.defaultPrevented, false)
  assert.equal(vm.runInContext('spacePan', h.context), false)
})

test('composer submit ignores IME, repeats and newline chords in both preferences', () => {
  const h = harness()
  const input = new HTMLTextAreaElement()
  const form = new HTMLFormElement()
  let sends = 0
  input.value = '未发送文字'
  input.matches.set('form[data-draft], form[data-compose]', form)
  form.requestSubmit = () => { sends++ }
  const enter = fields => h.app.dispatch('keydown', { key: 'Enter', target: input, ...fields })
  enter({})
  enter({ ctrlKey: true, shiftKey: true })
  enter({ ctrlKey: true, isComposing: true })
  enter({ ctrlKey: true, keyCode: 229 })
  h.app.dispatch('compositionstart', { target: input })
  enter({ ctrlKey: true })
  h.app.dispatch('compositionend', { target: input })
  enter({ ctrlKey: true, repeat: true })
  assert.equal(sends, 0)
  assert.equal(enter({ ctrlKey: true }).defaultPrevented, true)
  enter({ metaKey: true })
  assert.equal(sends, 2)
  h.context.preferences.sendShortcut = 'enter'
  assert.equal(enter({ shiftKey: true }).defaultPrevented, false)
  assert.equal(enter({}).defaultPrevented, true)
  assert.equal(sends, 3)
  input.value = ' '
  enter({})
  assert.equal(sends, 3)
})

test('a draft already being sent cannot submit a second new session or fork', async () => {
  for (const kind of ['new', 'branch', 'continue']) {
    const context = vm.createContext({
      state: { draft: { kind, text: '内容', sending: true } },
      render() { throw new Error('duplicate submission must not render or invoke RPC') },
    })
    vm.runInContext(snippet('async function submitDraft()', 'function threadsById()'), context)
    await context.submitDraft()
    assert.equal(context.state.draft.sending, true)
  }
})
