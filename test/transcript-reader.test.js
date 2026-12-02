import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const script = await readFile(new URL('../app.js', import.meta.url), 'utf8')
const excerpt = (from, to) => script.slice(script.indexOf(from), script.indexOf(to, script.indexOf(from)))
const transcript = excerpt('const transcriptCursor =', 'function detailPage(')

class Element {
  constructor() {
    this.isConnected = true
    this.dataset = {}
    this.children = []
    this.on = {}
    this.className = ''
    this.classList = {
      contains: key => this.className.split(' ').includes(key),
      add: key => { if (!this.classList.contains(key)) this.className += ` ${key}` },
      remove: key => { this.className = this.className.split(' ').filter(item => item !== key).join(' ') },
    }
  }
  getBoundingClientRect() {
    const viewport = this.parent?.getBoundingClientRect()
    return { top: viewport.top + this.parent.children.indexOf(this) * 480 }
  }
  get firstElementChild() { return this.children.find(child => child instanceof Element) ?? null }
  get lastElementChild() { return this.children.findLast(child => child instanceof Element) ?? null }
  get childNodes() { return this.children }
  get textContent() { return (this.value ?? '') + this.children.map(child => child.textContent).join('') }
  set textContent(value) { this.replaceChildren(...(value === '' ? [] : [{ textContent: value }])) }
  get innerHTML() { return this.html }
  set innerHTML(html) { this.html = html; if (html.includes('message-body')) this.replaceChildren(new Element()) }
  adopt(nodes) {
    return nodes.flatMap(node => node.fragment ? [...node.children] : [node]).map(node => {
      if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1)
      node.parent = this
      return node
    })
  }
  append(...nodes) { this.children.push(...this.adopt(nodes)) }
  prepend(...nodes) { this.children.unshift(...this.adopt(nodes)) }
  remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null }
  replaceChildren(...nodes) { for (const child of this.children) child.parent = null; this.children = []; this.append(...nodes) }
  addEventListener(name, fn) { this.on[name] = fn }
  querySelector(selector) {
    const seq = /^\[data-message-seq="(\d+)"\]$/.exec(selector)?.[1]
    return this.nodes?.[selector] ?? this.children.find(child => child.dataset?.messageSeq === seq)
  }
  closest(selector) { if (selector.includes('.card-inspector-scroll')) return this.scroll }
}

function panel(thread) {
  const element = new Element(), scroll = new Element(), flow = new Element(), status = new Element(), toolbar = new Element()
  scroll.clientHeight = 400; scroll.clientTop = 0; scroll.scrollTop = 0
  // The toolbar's wrapped status can change the scrollport's screen position.
  const top = () => status.nodes.span.textContent ? 70 : 38
  scroll.getBoundingClientRect = () => ({ top: top() })
  flow.getBoundingClientRect = () => ({ top: top() - scroll.scrollTop, height: flow.children.length * 480, bottom: top() + flow.children.length * 480 - scroll.scrollTop })
  element.getBoundingClientRect = () => ({ bottom: flow.getBoundingClientRect().bottom })
  element.scroll = scroll
  scroll.previousElementSibling = toolbar
  element.dataset = { transcriptThread: thread.id, transcriptSession: thread.dshSessionId, transcriptQuestion: '5', transcriptAnswer: '6' }
  const start = new Element(), latest = new Element()
  element.nodes = { '.transcript-flow': flow, '.transcript-live': new Element() }
  toolbar.nodes = { '.transcript-status': status, '[data-transcript-edge="start"]': start, '[data-transcript-edge="latest"]': latest }
  status.nodes = { span: new Element(), button: new Element() }
  return { element, scroll, flow, status, start, latest }
}

function harness() {
  const thread = { id: 'thread', dshSessionId: 'session', messages: [{ sourceSeq: 7 }] }
  const dom = panel(thread)
  let mounted = dom.element, frameId = 0
  const frames = new Map(), requests = []
  const ctx = vm.createContext({
    document: { hidden: false, baseURI: 'http://localhost/tools/dsh/synapse/', querySelector: () => mounted,
      createElement: () => new Element(), createTextNode: textContent => ({ textContent }),
      createDocumentFragment: () => Object.assign(new Element(), { fragment: true }) },
    window: { requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId }, cancelAnimationFrame: id => frames.delete(id),
      setTimeout, clearTimeout }, AbortController, CSS: { escape: String }, URL,
    fetch(url, options) { return new Promise(resolve => requests.push({ url, options, resolve })) },
    state: { mapVisible: true, inspectorOpening: false, pendingReplies: new Map(), liveReplies: new Map(), workspace: { threads: [thread] } },
    escapeHtml: String, formatTime: String, renderMarkdown: String,
    hydratedCard: card => card, messagesForCard: () => ({ thread, messages: [] }), inspectorProcessEntries: () => [],
    mergeCardActions: () => 'MERGE FOOTER', draftQuickPhrases: () => '', draftActions: () => 'DRAFT ACTIONS',
  })
  vm.runInContext(transcript + excerpt('function inspectorFollowupDraft(', 'function draftCard(')
    + excerpt('function renderThread()', 'function render() {'), ctx)
  const tick = async () => {
    const pending = [...frames.values()]
    frames.clear()
    for (const frame of pending) frame()
    await new Promise(resolve => setImmediate(resolve))
  }
  const deliver = async (id, body, status = 200) => {
    requests[id].resolve({ ok: status < 400, status, json: async () => body })
    await new Promise(resolve => setImmediate(resolve))
  }
  return { ctx, requests, thread, dom, tick, deliver, setPanel: value => { mounted = value } }
}

const part = (seq, kind, text, extra) => ({ seq, kind, text, inherited: false, at: null, ...extra })

test('opens at the most recent messages and prepends older text without shifting the visible turn', async () => {
  const h = harness()
  h.ctx.syncTranscriptReader()
  await h.tick()
  const first = h.requests[0]
  assert.equal(first.url.pathname, '/tools/dsh/api/synapse/transcript')
  assert.equal(first.url.searchParams.get('sessionId'), 'session')
  assert.equal(first.url.searchParams.get('direction'), 'backward')
  assert.equal(first.url.searchParams.has('cursor'), false)
  assert.equal(first.options.credentials, 'same-origin')
  await h.deliver(0, { through: 10, prev: '6:0:11', parts: [
    part(6, 'assistant', 'and finish', { verbatim: true, continued: true }), part(7, 'user', 'latest question'),
  ] })
  await h.tick()
  assert.equal(h.requests.length, 1)
  assert.equal(h.dom.scroll.scrollTop, 560)
  assert.match(h.dom.status.nodes.span.textContent, /向上滚动/)
  const six = h.dom.flow.children[0]
  h.dom.scroll.scrollTop = 40
  h.dom.scroll.on.scroll()
  await h.tick()
  assert.equal(h.requests[1].url.searchParams.get('direction'), 'backward')
  assert.equal(h.requests[1].url.searchParams.get('through'), '10')
  assert.equal(h.requests[1].url.searchParams.get('cursor'), '6:0:11')
  await h.deliver(1, { through: 10, prev: null, parts: [
    part(1, 'user', 'inherited question', { inherited: true }), part(5, 'user', 'selected question'),
    part(6, 'assistant', 'long start ', { verbatim: true }),
  ] })
  assert.deepEqual(h.dom.flow.children.map(row => row.dataset.messageSeq), ['1', '5', '6', '7'])
  assert.ok(h.dom.flow.children[0].classList.contains('transcript-inherited'))
  assert.ok(h.dom.flow.children[1].classList.contains('transcript-selected'))
  assert.ok(six.classList.contains('transcript-selected'))
  assert.equal(h.dom.flow.children[2], six)
  assert.equal(six.lastElementChild.lastElementChild.textContent, 'long start and finish')
  assert.equal(h.dom.scroll.scrollTop, 1000)
  assert.equal(h.dom.status.nodes.span.textContent, '')
  h.dom.start.on.click()
  assert.equal(h.dom.scroll.scrollTop, 0)
  h.dom.latest.on.click()
  assert.equal(h.dom.scroll.scrollTop, 1520)
  assert.equal(h.requests.length, 2)
  h.ctx.releaseTranscriptReader()
})

test('opens directly at the selected question, highlights the answer, and pages both ways', async () => {
  const h = harness()
  h.dom.element.dataset.transcriptSelection = '1:thread:turn:5'
  h.ctx.syncTranscriptReader()
  await h.tick()
  const query = h.requests[0].url.searchParams
  assert.equal(query.get('anchor'), '5')
  assert.equal(query.has('direction'), false)
  assert.equal(query.has('cursor'), false)
  await h.deliver(0, { through: 90_000, prev: '4:0:0', next: '8:0:0', parts: [
    part(4, 'assistant', 'previous'), part(5, 'user', 'selected question'), part(6, 'assistant', 'selected answer'),
  ] })
  assert.equal(h.dom.scroll.scrollTop, 472)
  assert.deepEqual(h.dom.flow.children.filter(row => row.classList.contains('transcript-selected')).map(row => row.dataset.messageSeq), ['5', '6'])
  h.dom.scroll.on.scroll() // The programmatic scroll event is not a request to follow latest.
  await h.tick()
  assert.equal(h.requests.length, 1)
  h.dom.scroll.scrollTop = 600
  h.dom.scroll.on.scroll()
  await h.tick()
  assert.equal(h.requests[1].url.searchParams.get('cursor'), '8:0:0')
  assert.equal(h.requests[1].url.searchParams.get('through'), '90000')
  await h.deliver(1, { through: 90_000, next: '10:0:0', parts: [part(8, 'user', 'later')] })
  assert.equal(h.dom.scroll.scrollTop, 600)
  h.dom.scroll.scrollTop = 30
  h.dom.scroll.on.scroll()
  await h.tick()
  assert.equal(h.requests[2].url.searchParams.get('direction'), 'backward')
  assert.equal(h.requests[2].url.searchParams.get('cursor'), '4:0:0')
  assert.equal(h.requests[2].url.searchParams.get('through'), '90000')
  await h.deliver(2, { through: 90_000, prev: null, parts: [part(1, 'user', 'earlier')] })
  assert.equal(h.dom.scroll.scrollTop, 510)
  h.ctx.syncTranscriptReader()
  await h.tick()
  assert.equal(h.dom.scroll.scrollTop, 510)
  assert.equal(h.requests.length, 3)
  h.ctx.releaseTranscriptReader()
})

test('the last card click wins on a reused reader and reselecting after a jump seeks again', async () => {
  const h = harness()
  const pick = (revision, question, answer) => {
    Object.assign(h.dom.element.dataset, { transcriptSelection: `${revision}:thread:turn:${question}`, transcriptQuestion: question, transcriptAnswer: answer })
    h.ctx.syncTranscriptReader()
  }
  pick(1, '5', '6')
  await h.tick()
  pick(2, '20', '21')
  await h.tick()
  assert.equal(h.requests[0].options.signal.aborted, true)
  assert.equal(h.requests[1].url.searchParams.get('anchor'), '20')
  await h.deliver(0, { through: 99, prev: null, next: '7:0:0', parts: [part(5, 'user', 'stale')] })
  assert.equal(h.dom.flow.children.length, 0)
  await h.deliver(1, { through: 99, prev: '19:0:0', next: '22:0:0', parts: [part(19, 'assistant', 'previous'), part(20, 'user', 'current'), part(21, 'assistant', 'reply')] })
  h.dom.latest.on.click()
  await h.tick()
  assert.equal(h.requests[2].url.searchParams.get('direction'), 'backward')
  assert.equal(h.requests[2].url.searchParams.has('anchor'), false)
  h.ctx.syncTranscriptReader()
  await h.deliver(2, { through: 99, prev: null, parts: [part(98, 'assistant', 'latest')] })
  assert.equal(h.dom.flow.children[0].dataset.messageSeq, '98')
  pick(3, '20', '21')
  await h.tick()
  assert.equal(h.requests[3].url.searchParams.get('anchor'), '20')
  h.ctx.releaseTranscriptReader()
  await h.deliver(3, null, 401)
})

test('transient errors retry the same question; a missing anchor reports the latest fallback', async () => {
  const h = harness()
  h.dom.element.dataset.transcriptSelection = '1:thread:turn:5'
  h.ctx.syncTranscriptReader()
  await h.tick()
  await h.deliver(0, { error: '请重试' }, 429)
  h.dom.status.nodes.button.on.click()
  assert.equal(h.requests[1].url.href, h.requests[0].url.href)
  await h.deliver(1, { error: '找不到原提问' }, 409)
  await h.tick()
  assert.equal(h.requests[2].url.searchParams.has('anchor'), false)
  await h.deliver(2, { through: 99, prev: null, parts: [part(98, 'assistant', 'latest')] })
  assert.match(h.dom.status.nodes.span.textContent, /未找到所选问答/)
  assert.equal(h.dom.flow.children[0].dataset.messageSeq, '98')
  h.ctx.releaseTranscriptReader()
})

test('jump buttons load either end directly and cancel a now-stale in-flight page', async () => {
  const h = harness()
  h.ctx.syncTranscriptReader()
  await h.tick()
  h.dom.start.on.click()
  assert.equal(h.requests[0].options.signal.aborted, true)
  await h.tick()
  assert.equal(h.requests[1].url.searchParams.get('cursor'), '0:0:0')
  assert.equal(h.requests[1].url.searchParams.has('direction'), false)
  await h.deliver(0, { through: 90_000, prev: null, parts: [part(89_999, 'assistant', 'stale')] })
  await h.deliver(1, { through: 90_000, next: '2:0:0', parts: [part(1, 'user', 'first message')] })
  assert.deepEqual(h.dom.flow.children.map(row => row.dataset.messageSeq), ['1'])
  assert.equal(h.dom.scroll.scrollTop, 0)
  h.dom.latest.on.click()
  await h.tick()
  assert.equal(h.requests[2].url.searchParams.get('direction'), 'backward')
  assert.equal(h.requests[2].url.searchParams.has('cursor'), false)
  await h.deliver(2, { through: 90_001, prev: '88999:0:0', parts: [part(90_001, 'assistant', 'latest')] })
  assert.equal(h.dom.flow.children[0].dataset.messageSeq, '90001')
  assert.equal(h.dom.scroll.scrollTop, 80)
  h.ctx.releaseTranscriptReader()
})

test('drops stale requests at switch and shows a recoverable authentication/loading error', async () => {
  const h = harness()
  h.ctx.syncTranscriptReader()
  await h.tick()
  const other = { id: 'other-thread', dshSessionId: 'other-session' }
  h.ctx.state.workspace.threads.push(other)
  const newPanel = panel(other)
  h.setPanel(newPanel.element)
  h.ctx.syncTranscriptReader()
  await h.tick()
  assert.equal(h.requests[0].options.signal.aborted, true)
  await h.deliver(0, { through: 2, prev: null, parts: [part(1, 'user', 'stale')] })
  assert.equal(h.dom.flow.children.length, 0)
  await h.deliver(1, null, 401)
  assert.match(newPanel.status.nodes.span.textContent, /已登录/)
  assert.equal(newPanel.status.nodes.button.hidden, false)
  let refocused = false
  h.ctx.document.activeElement = newPanel.status.nodes.button
  newPanel.scroll.focus = ({ preventScroll }) => { refocused = preventScroll }
  newPanel.status.nodes.button.on.click()
  assert.equal(refocused, true)
  assert.equal(h.requests[2].url.searchParams.get('sessionId'), 'other-session')
  await h.deliver(2, { through: 3, prev: null, parts: [part(1, 'assistant', 'recovered')] })
  assert.equal(newPanel.flow.children.length, 1)
  assert.equal(newPanel.status.nodes.span.textContent, '')
  h.ctx.releaseTranscriptReader()
})

test('a stale projection cannot trigger an endless empty tail poll', async () => {
  const h = harness()
  h.ctx.syncTranscriptReader()
  await h.tick()
  await h.deliver(0, { through: 4, prev: null, parts: [part(3, 'assistant', 'existing answer')] })
  await h.tick()
  assert.equal(h.requests[1].url.searchParams.get('cursor'), '5:0:0')
  assert.equal(h.requests[1].url.searchParams.has('through'), false)
  await h.deliver(1, { through: 4, next: null, parts: [] })
  await h.tick()
  assert.equal(h.requests.length, 2)
  h.thread.messages.push({ sourceSeq: 11 })
  h.ctx.syncTranscriptReader()
  await h.tick()
  assert.equal(h.requests.length, 3)
  await h.deliver(2, { through: 11, next: null, parts: [part(11, 'user', 'new durable question')] })
  assert.deepEqual(h.dom.flow.children.map(row => row.dataset.messageSeq), ['3', '11'])
  h.ctx.releaseTranscriptReader()
})

test('a running turn settlement reads a newly committed tail without a new card and follows it if already at the end', async () => {
  const h = harness()
  h.dom.scroll.clientHeight = 700 // One message fits; adding another creates overflow.
  h.ctx.syncTranscriptReader()
  await h.tick()
  await h.deliver(0, { through: 7, prev: null, parts: [part(7, 'user', 'in progress')] })
  assert.equal(h.dom.scroll.scrollTop, 0)
  h.ctx.invalidateTranscriptTail('unrelated-session')
  await h.tick()
  assert.equal(h.requests.length, 1)
  h.ctx.invalidateTranscriptTail('session')
  await h.tick()
  assert.equal(h.requests[1].url.searchParams.get('cursor'), '8:0:0')
  await h.deliver(1, { through: 8, next: null, parts: [part(8, 'error', '本轮未能继续')] })
  assert.equal(h.dom.scroll.scrollTop, 260)
  assert.deepEqual(h.dom.flow.children.map(row => row.dataset.messageSeq), ['7', '8'])
  h.ctx.releaseTranscriptReader()
})

test('a failed older page can retry the same boundary without moving the reader', async () => {
  const h = harness()
  h.ctx.syncTranscriptReader()
  await h.tick()
  await h.deliver(0, { through: 8, prev: '7:0:0', parts: [part(7, 'user', 'q'), part(8, 'assistant', 'a')] })
  h.dom.scroll.scrollTop = 16
  h.dom.scroll.on.scroll()
  await h.tick()
  await h.deliver(1, { error: '会话读取繁忙，请重试' }, 429)
  assert.match(h.dom.status.nodes.span.textContent, /繁忙/)
  h.dom.status.nodes.button.on.click()
  assert.equal(h.requests[2].url.href, h.requests[1].url.href)
  await h.deliver(2, { through: 8, prev: null, parts: [part(6, 'assistant', 'earlier')] })
  assert.equal(h.dom.scroll.scrollTop, 496)
  h.ctx.releaseTranscriptReader()
})

test('inspector actions keep the selected card and seq; the standalone DSH reader has no pager', () => {
  const h = harness()
  h.ctx.currentThread = () => h.thread
  h.ctx.questionFor = () => 'question'
  const card = { id: 'thread:turn:5', turnIndex: 2, question: 'selected', questionMessage: { sourceSeq: 5 }, answer: { sourceSeq: 6 }, error: null, canContinue: true }
  const html = h.ctx.renderCardInspector(card)
  const [before, footer] = html.split('<footer')
  const [inspectorChrome, inspectorScroll] = before.split('<div class="card-inspector-scroll"')
  assert.match(inspectorChrome, /<\/header><div class="transcript-toolbar".*跳到开头.*跳到最新/s)
  assert.doesNotMatch(inspectorScroll, /data-transcript-edge|class="transcript-status"/)
  assert.match(before, /data-transcript-session="session"/)
  assert.match(before, /data-transcript-question="5" data-transcript-answer="6"/)
  assert.doesNotMatch(before, /data-action="open-branch"/)
  assert.match(footer, /data-action="open-branch" data-thread="thread" data-card="thread:turn:5" data-seq="6"/)
  assert.match(footer, /MERGE FOOTER/)
  assert.match(footer, /data-action="open-continue"/)
  h.ctx.state.inspectorCardId = card.id
  h.ctx.state.draft = { kind: 'continue', anchorId: card.id, text: '草稿', sending: false }
  const beside = h.ctx.renderCardInspector(card)
  assert.match(beside, /data-transcript-owned.*<\/div><section class="inspector-draft".*aria-label="继续追问".*草稿/s)
  assert.doesNotMatch(beside, /data-action="open-continue"/)
  const detail = h.ctx.renderThread()
  const [detailChrome, detailScroll] = detail.split('<div class="detail-scroll"')
  assert.match(detailChrome, /<\/header>\s*<div class="transcript-toolbar".*跳到开头.*跳到最新/s)
  assert.match(detailScroll, /data-transcript-session="session"/)
  assert.doesNotMatch(detailScroll, /data-transcript-edge|class="transcript-status"/)
  assert.doesNotMatch(detail, /detail-prev|detail-next/)
})
