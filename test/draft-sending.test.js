import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import vm from 'node:vm'

const source = await readFile(new URL('../app.js', import.meta.url), 'utf8')
const snippet = (from, to) => {
  const start = source.indexOf(from)
  const end = source.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start, `missing source boundary: ${from}`)
  return source.slice(start, end)
}
const origin = 'http://local'
const plain = value => JSON.parse(JSON.stringify(value))
const groups = [
  { id: 'dsh', name: 'DSH & Co', models: [{ id: 'common', name: '<DSH model>' }] },
  { id: 'other', name: 'Other', models: [{ id: 'common', name: 'Other model' }] },
]
const reasoningGroups = [
  { id: 'openai-codex', name: 'Codex Subscription', models: [{ id: 'common', name: 'Codex Model', reasoning: {
    defaultEffort: 'medium', efforts: [{ id: 'medium', name: '中' }, { id: 'xhigh', name: '极高 & <强>' }],
  } }] },
  { id: 'second', name: 'Second Provider', models: [{ id: 'common', name: 'Reasoning Model', reasoning: {
    efforts: [{ id: 'high', name: '高' }],
  } }] },
  ...groups,
]

function harness() {
  class Element {
    constructor(dataset = {}) { this.dataset = dataset }
    closest(selector) { return selector === '[data-action]' || selector === `[data-action="${this.dataset.action}"]` ? this : null }
  }
  class HTMLElement extends Element {}
  class HTMLSelectElement extends HTMLElement {}
  class HTMLInputElement extends HTMLElement {}
  const appListeners = new Map()
  const hostListeners = new Map()
  const posts = []
  const apiCalls = []
  const anchorCalls = []
  const histories = []
  const parent = { id: 'parent-thread', dshSessionId: 'parent-session' }
  const child = { id: 'child-thread', dshSessionId: 'child-session', parentId: parent.id }
  const cards = [{ id: 'a:turn:1', dshThreadId: parent.id, position: { x: 20, y: 50 } }]
  const stored = new Map()
  const state = { draft: null, focusedThreadId: null, canvasFocusRevision: 0, inspectorCardId: null, inspectorOpening: false,
    workspace: { id: 'dsh:workspace-a', threads: [parent] }, currentDsh: { cwd: '/original' }, selectedDshWorkspaceId: 'workspace-a', pendingReplies: new Map(), pendingRpc: new Map(), quickPhrases: [] }
  let requestCounter = 0
  let catalogPatchCount = 0
  let automaticCenters = 0
  let html = ''
  const context = vm.createContext({
    Element, HTMLElement, HTMLSelectElement, HTMLInputElement,
    state, CARD_HEIGHT: 276, CARD_GAP_Y: 42,
    canvasGraphCache: { allById: new Map(), allCards: cards, hiddenIds: new Set() },
    localStorage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) },
    document: { querySelector: () => null },
    queueActiveCardFocus() { automaticCenters++ }, focusActiveCard() {},
    suppressCanvasClick: false, canvasTool: 'select', spacePan: false,
    window: {
      addEventListener: (type, listener) => hostListeners.set(type, listener),
      location: { origin }, setTimeout() {}, clearTimeout() {},
      parent: { postMessage: message => posts.push(plain(message)) },
    },
    crypto: { randomUUID: () => `request-${++requestCounter}` },
    app: { addEventListener: (type, listener) => appListeners.set(type, listener) },
    escapeHtml: value => String(value ?? '').replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char])),
    resetCanvasCamera() {}, setCanvasFocus() {}, invalidateCanvasGraph() {}, refreshProjection: async () => {},
    canvasViewport: () => null, performCanvasAction: () => false,
    conversationCards: () => cards, firstAvailableCardPosition: position => position,
    rememberBranchAnchor: (...args) => anchorCalls.push(args),
    loadThreadHistory: thread => histories.push(thread.id),
    async api(path, request) {
      apiCalls.push({ path, method: request.method, body: JSON.parse(request.body) })
      return { thread: child }
    },
    render() {
      const inline = context.inspectorFollowupDraft()
      html = context.draftCard(cards) + (inline === null ? '' : context.renderInspectorDraft(inline))
    },
    syncCanvasDraft() { catalogPatchCount++; context.render() },
  })
  vm.runInContext([
    snippet('function post(', 'function messagesFromEvents('),
    snippet('function openNewSession(', 'async function archiveThread('),
    snippet('function focusDraftInput(', 'function threadsById('),
    snippet('function mergePresentation(', 'function layoutConversationGraph('),
    snippet('function draftModelValue(', 'function insertQuickPhrase('),
    snippet('function draftPlacement(', 'function selectionFollowupButton('),
    snippet('let inspectorCloseTimer =', 'function applyCanvasTransform('),
    snippet("app.addEventListener('click', async event =>", "app.addEventListener('input', event =>"),
    snippet("window.addEventListener('message', event =>", "post('synapse:request-current')"),
  ].join('\n'), context)
  return {
    context, state, parent, child, posts, apiCalls, anchorCalls, histories, stored, cards,
    get html() { return html },
    get catalogPatchCount() { return catalogPatchCount },
    get automaticCenters() { return automaticCenters },
    take(type, payload) {
      const request = posts.shift()
      assert.ok(request, `expected ${type} RPC`)
      const operation = ['synapse:fork-session', 'synapse:create-session', 'synapse:send-message'].includes(type)
      assert.deepEqual(request, { source: 'dsh-synapse', type, requestId: request.requestId, ...payload,
        ...(operation ? { operationId: state.draft.operationId } : {}) })
      if (operation) assert.notEqual(request.operationId, request.requestId)
      return request.requestId
    },
    async reply(type, requestId, fields = {}, source = context.window.parent) {
      hostListeners.get('message')({ origin, source, data: { source: 'dsh-synapse', type, requestId, ...fields } })
      // Flush the bridge promise and the cross-context metadata request.
      await setImmediate()
    },
    select(provider, model) {
      const target = new HTMLSelectElement({ action: 'select-draft-model' })
      target.value = provider === undefined ? '' : JSON.stringify([provider, model])
      appListeners.get('change')({ target })
    },
    selectEffort(value) {
      const target = new HTMLSelectElement({ action: 'select-draft-effort' })
      target.value = value
      appListeners.get('change')({ target })
    },
    cancel() { return appListeners.get('click')({ target: new HTMLElement({ action: 'cancel-draft' }), detail: 1 }) },
    closeInspector() { return appListeners.get('click')({ target: new HTMLElement({ action: 'close-card-inspector' }), detail: 1 }) },
    openDraftReader() { return appListeners.get('click')({ target: new HTMLElement({ action: 'open-draft-reader' }), detail: 1 }) },
    canvasClick(inDraft) {
      const viewport = new HTMLElement()
      const target = new HTMLElement()
      context.canvasViewport = () => viewport
      target.closest = selector => inDraft && selector === '.draft-card, form[data-draft]' ? target : null
      return appListeners.get('click')({ target, detail: 1 })
    },
    retryModels() { return appListeners.get('click')({ target: new HTMLElement({ action: 'retry-draft-models' }), detail: 1 }) },
  }
}

test('branch retries cleanup and model failures on the same child and projects one node', async () => {
  const h = harness()
  h.context.openBranch(h.parent, 12, 'a:turn:1')
  assert.match(h.html, /新的分支.*正在加载模型/s)
  const catalog = h.take('synapse:list-models', { sessionId: h.parent.dshSessionId })
  await h.reply('synapse:models', catalog, { groups })
  assert.match(h.html, /不更改模型.*<optgroup label="DSH &amp; Co".*&lt;DSH model&gt;/s)
  h.select('other', 'common')
  const draft = h.state.draft
  draft.text = '  分支问题 D  '
  const sendPayload = { sessionId: h.child.dshSessionId, text: '分支问题 D', modelSelection: { provider: 'other', model: 'common' }, prepareFork: true }

  let submission = h.context.submitDraft()
  const fork = h.take('synapse:fork-session', { sessionId: h.parent.dshSessionId, atSeq: 12 })
  await h.reply('synapse:forked-session', fork, { session: { id: h.child.dshSessionId, title: 'DSH 分支' } })
  const first = h.take('synapse:send-message', sendPayload)
  assert.equal(draft.forkedSession.id, h.child.dshSessionId)
  assert.equal(h.state.draft, draft)
  await h.cancel()
  assert.equal(h.state.draft, draft)
  assert.equal(h.state.pendingReplies.size, 0)
  await h.reply('synapse:bridge-error', first, { message: '未能清理继承的待发送消息' })
  await submission
  assert.equal(h.state.draft, draft)
  assert.equal(draft.sending, false)
  assert.equal(draft.text, '  分支问题 D  ')
  assert.deepEqual(plain(draft.modelSelection), sendPayload.modelSelection)
  assert.match(h.html, /role="alert">发送失败：未能清理继承的待发送消息/)
  assert.match(h.html, /value="\[&quot;other&quot;,&quot;common&quot;\]" selected/)

  submission = h.context.submitDraft()
  const second = h.take('synapse:send-message', sendPayload)
  await h.reply('synapse:bridge-error', second, { message: 'DSH 拒绝设置模型' })
  await submission
  assert.equal(h.state.draft, draft)
  assert.match(h.html, /发送失败：DSH 拒绝设置模型/)
  assert.equal(draft.text, '  分支问题 D  ')
  assert.deepEqual(plain(draft.modelSelection), sendPayload.modelSelection)

  // A projection notification may already have supplied the same DSH child.
  h.state.workspace.threads.push({ ...h.child, id: 'projected-child' })
  h.select() // Recover without changing the child's model.
  submission = h.context.submitDraft()
  const last = h.take('synapse:send-message', { sessionId: sendPayload.sessionId, text: sendPayload.text, prepareFork: true })
  await h.reply('synapse:message-sent', last)
  await submission
  assert.equal(h.state.draft, null)
  assert.equal(h.state.activeId, 'projected-child')
  assert.equal(h.state.workspace.threads.filter(thread => thread.dshSessionId === h.child.dshSessionId).length, 1)
  assert.deepEqual([...h.state.pendingReplies.keys()], [h.child.dshSessionId])
  assert.deepEqual(h.histories, ['projected-child'])
  assert.deepEqual(h.anchorCalls, [[h.child.dshSessionId, 'a:turn:1']])
  assert.deepEqual(h.apiCalls, [{ path: `/synapse/api/threads/${h.parent.id}/branch`, method: 'POST', body: { title: '分支问题 D', dshSessionId: h.child.dshSessionId, dshSessionTitle: 'DSH 分支', position: { x: 385, y: 368 } } }])
  assert.deepEqual(h.posts, [])
})

test('a new card reads the global catalog and reuses its new session if model setup is rejected', async () => {
  const h = harness()
  h.context.openNewSession()
  const catalog = h.take('synapse:list-models', { sessionId: null })
  await h.reply('synapse:models', catalog, { groups })
  assert.match(h.html, /新会话.*title="可选：仅更改新会话的模型"/s)
  h.state.currentDsh = { cwd: '/elsewhere' }
  h.select('dsh', 'common')
  h.state.draft.text = '第一条消息'
  let submission = h.context.submitDraft()
  const create = h.take('synapse:create-session', { workspaceId: 'workspace-a', cwd: '/original' })
  await h.reply('synapse:created-session', create, { session: { id: 'new-session' } })
  const payload = { sessionId: 'new-session', text: '第一条消息', modelSelection: { provider: 'dsh', model: 'common' } }
  const first = h.take('synapse:send-message', payload)
  await h.reply('synapse:bridge-error', first, { message: '模型不可用' })
  await submission
  assert.equal(h.state.draft.text, '第一条消息')
  submission = h.context.submitDraft()
  await h.reply('synapse:message-sent', h.take('synapse:send-message', payload))
  await submission
  assert.equal(h.state.draft, null)
  assert.deepEqual(h.posts, [])
})

test('a follow-up applies an explicit choice to the current session or omits it after reverting to default', async () => {
  const h = harness()
  h.context.openContinue(h.parent, undefined, '追问')
  await h.reply('synapse:models', h.take('synapse:list-models', { sessionId: h.parent.dshSessionId }), { groups })
  assert.match(h.html, /新的追问.*title="可选：仅更改当前会话的模型"/s)
  h.select('dsh', 'common')
  const payload = { sessionId: h.parent.dshSessionId, text: '追问' }
  let submission = h.context.submitDraft()
  const first = h.take('synapse:send-message', { ...payload, modelSelection: { provider: 'dsh', model: 'common' } })
  await h.reply('synapse:bridge-error', first, { message: '模型不可用' })
  await submission
  h.select()
  submission = h.context.submitDraft()
  await h.reply('synapse:message-sent', h.take('synapse:send-message', payload))
  await submission
  assert.equal(h.state.draft, null)
  assert.deepEqual([...h.state.pendingReplies.keys()], [h.parent.dshSessionId])
  assert.deepEqual(h.posts, [])
})

test('a follow-up stays inside its open reader while editing, cancelling and sending', async () => {
  const h = harness()
  const card = h.cards[0]
  h.state.inspectorCardId = h.state.selectedCardId = card.id
  h.context.openContinue(h.parent, card.id, '继续这段对话')
  assert.match(h.html, /class="inspector-draft".*aria-label="继续追问"/s)
  assert.equal((h.html.match(/<form\b/g) ?? []).length, 1)
  assert.doesNotMatch(h.html, /class="thread-card draft-card"/)
  await h.reply('synapse:models', h.take('synapse:list-models', { sessionId: h.parent.dshSessionId }), { groups: reasoningGroups })
  await h.canvasClick(true)
  assert.equal(h.state.inspectorCardId, card.id)
  assert.equal(h.state.selectedCardId, card.id)
  await h.canvasClick(false)
  assert.equal(h.state.inspectorCardId, card.id)
  assert.equal(h.state.selectedCardId, null)
  h.select('openai-codex', 'common')
  h.selectEffort('xhigh')
  assert.match(h.html, /value="xhigh" selected/)
  const task = h.context.submitDraft()
  await h.reply('synapse:message-sent', h.take('synapse:send-message', { sessionId: h.parent.dshSessionId,
    text: '继续这段对话', modelSelection: { provider: 'openai-codex', model: 'common', reasoningEffort: 'xhigh' } }))
  await task
  assert.equal(h.state.inspectorCardId, card.id)
  assert.equal(h.state.draft, null)
  h.context.openContinue(h.parent, card.id)
  h.take('synapse:list-models', { sessionId: h.parent.dshSessionId })
  await h.cancel()
  assert.equal(h.state.inspectorCardId, card.id)
  assert.equal(h.state.draft, null)
})

test('closing the reader explicitly moves the same unsent draft back to the map', async () => {
  const h = harness()
  const card = h.cards[0]
  h.state.inspectorCardId = card.id
  h.state.mode = 'canvas'
  h.context.canvasGraphCache.allById.set(card.id, card)
  h.context.canvasGraphCache.scopeCardIds = new Set([card.id])
  h.state.canvasCardsById = new Map([[card.id, card]])
  h.context.openContinue(h.parent, undefined, '保留这段文字')
  const draft = h.state.draft
  const catalog = h.take('synapse:list-models', { sessionId: h.parent.dshSessionId })
  await h.closeInspector()
  assert.equal(h.state.inspectorCardId, null)
  assert.equal(h.state.draft, draft)
  assert.match(h.html, /class="thread-card draft-card".*保留这段文字/s)
  assert.doesNotMatch(h.html, /class="inspector-draft"/)
  await h.reply('synapse:models', catalog, { groups: reasoningGroups })
  assert.match(h.html, /Codex Model/)
  assert.match(h.html, /展开完整会话/)
  await h.openDraftReader()
  assert.equal(h.state.inspectorCardId, card.id)
  assert.equal(h.state.draft, draft)
  assert.match(h.html, /class="inspector-draft".*保留这段文字/s)
})

test('Codex effort follows the selected model and reaches the follow-up without forcing a default', async () => {
  const h = harness()
  h.context.openContinue(h.parent, undefined, '继续写')
  await h.reply('synapse:models', h.take('synapse:list-models', { sessionId: h.parent.dshSessionId }), { groups: reasoningGroups })
  assert.doesNotMatch(h.html, /data-action="select-draft-effort"/)
  h.select('openai-codex', 'common')
  const modelSelection = { provider: 'openai-codex', model: 'common' }
  assert.deepEqual(plain(h.state.draft.modelSelection), modelSelection)
  assert.match(h.html, /推理等级.*value="" selected>模型默认.*value="xhigh">极高 &amp; &lt;强&gt;/s)
  h.selectEffort('not-advertised')
  assert.deepEqual(plain(h.state.draft.modelSelection), modelSelection)
  h.selectEffort('xhigh')
  assert.match(h.html, /value="xhigh" selected/)
  h.select('second', 'common') // Same model ID, different provider/capabilities.
  assert.deepEqual(plain(h.state.draft.modelSelection), { provider: 'second', model: 'common' })
  assert.match(h.html, /value="high">高/)
  assert.doesNotMatch(h.html, /value="xhigh"/)
  h.select('other', 'common')
  assert.doesNotMatch(h.html, /data-action="select-draft-effort"/)
  h.select('openai-codex', 'common')
  h.selectEffort('xhigh')
  const payload = { sessionId: h.parent.dshSessionId, text: '继续写' }
  let submission = h.context.submitDraft()
  assert.match(h.html, /data-action="select-draft-effort"[^>]*\sdisabled(?=\s|>)/)
  const first = h.take('synapse:send-message', { ...payload, modelSelection: { ...modelSelection, reasoningEffort: 'xhigh' } })
  await h.reply('synapse:bridge-error', first, { message: '档位暂不可用' })
  await submission
  assert.equal(h.state.draft.text, '继续写')
  assert.match(h.html, /value="xhigh" selected/)
  h.selectEffort('')
  submission = h.context.submitDraft()
  await h.reply('synapse:message-sent', h.take('synapse:send-message', { ...payload, modelSelection }))
  await submission
  assert.equal(h.state.draft, null)
})

test('a catalog refresh never silently substitutes an unavailable explicit effort', async () => {
  const h = harness()
  h.context.openNewSession()
  await h.reply('synapse:models', h.take('synapse:list-models', { sessionId: null }), { groups: reasoningGroups })
  h.select('openai-codex', 'common')
  h.selectEffort('xhigh')
  h.state.draft.sendError = '请刷新目录'
  await h.retryModels()
  await h.reply('synapse:models', h.take('synapse:list-models', { sessionId: null }), { groups: [{ ...reasoningGroups[0], models: [{ id: 'common', name: 'Codex Model' }] }] })
  assert.equal(h.state.draft.modelSelection.reasoningEffort, 'xhigh')
  assert.match(h.html, /disabled selected>不可用：xhigh/)
  h.selectEffort('')
  assert.equal(h.state.draft.modelSelection.reasoningEffort, undefined)
  assert.doesNotMatch(h.html, /data-action="select-draft-effort"/)
})

test('late catalog results do not affect a replacement draft, and catalog failure leaves default send available', async () => {
  const h = harness()
  h.context.openBranch(h.parent, 12, 'a:turn:1')
  const stale = h.take('synapse:list-models', { sessionId: h.parent.dshSessionId })
  await h.cancel()
  h.context.openNewSession()
  const active = h.take('synapse:list-models', { sessionId: null })
  const patchesBefore = h.catalogPatchCount
  await h.reply('synapse:models', stale, { groups })
  await h.reply('synapse:models', active, { groups }, {}) // Same origin, but not the parent frame.
  assert.equal(h.catalogPatchCount, patchesBefore)
  assert.match(h.html, /正在加载模型/)
  assert.doesNotMatch(h.html, /<optgroup/)
  await h.reply('synapse:bridge-error', active, { message: '模型列表不可用' })
  assert.equal(h.catalogPatchCount, patchesBefore + 1)
  assert.match(h.html, /列表加载失败/)
  assert.match(h.html, /type="submit"\s+aria-label="发送"/)
  h.state.draft.text = '保留这段草稿'
  await h.retryModels()
  await h.reply('synapse:models', h.take('synapse:list-models', { sessionId: null }), { groups })
  assert.match(h.html, /<optgroup/)
  assert.equal(h.state.draft.text, '保留这段草稿')
})

test('selects two cards, creates a standalone merge draft, and remembers both links only after acceptance', async () => {
  const h = harness()
  const second = { id: 'second-thread', dshSessionId: 'second-session' }
  const camera = h.state.canvasCamera = { x: -620, y: 193 }
  h.state.zoom = .8
  h.state.workspace.threads.push(second)
  const [a] = h.cards
  a.answer = { sourceSeq: 24 }
  const b = { id: 'b:turn:1', dshThreadId: second.id, position: { x: 25, y: 420 }, answer: { sourceSeq: 42 } }
  h.cards.push(b)
  const byId = h.state.canvasCardsById = new Map(h.cards.map(card => [card.id, card]))
  h.context.canvasGraphCache.allById = byId
  assert.match(h.context.mergeCardActions(a), /关联另一张卡/)
  h.context.pickMergeCard(a.id)
  assert.match(h.context.mergePickPrompt(), /单击另一张卡片完成关联/)
  h.context.pickMergeCard(b.id)
  assert.equal(h.state.draft.kind, 'merge')
  assert.match(h.html, /从两张卡片继续聊/)
  const models = h.take('synapse:list-models', { sessionId: null })
  await h.reply('synapse:models', models, { groups })
  h.state.draft.text = '用两边信息回答'
  const sources = [{ sessionId: 'parent-session', atSeq: 24 }, { sessionId: 'second-session', atSeq: 42 }]
  let task = h.context.submitDraft()
  await h.reply('synapse:bridge-error', h.take('synapse:check-merge', { mergeSources: sources }), { message: '记录过长' })
  await task
  assert.deepEqual(h.posts, [])
  assert.equal(h.state.draft.text, '用两边信息回答')
  task = h.context.submitDraft()
  await h.reply('synapse:merge-checked', h.take('synapse:check-merge', { mergeSources: sources }))
  await h.reply('synapse:created-session', h.take('synapse:create-session', { workspaceId: 'workspace-a', cwd: '/original', merge: true }), { session: { id: 'merged' } })
  const request = h.take('synapse:send-message', { sessionId: 'merged', text: '用两边信息回答', mergeSources: sources })
  assert.equal(h.stored.size, 0)
  await h.reply('synapse:message-sent', request)
  await task
  assert.equal(h.state.draft, null)
  assert.equal(h.automaticCenters, 0)
  assert.equal(h.state.canvasCamera, camera)
  assert.equal(h.state.zoom, .8)
  assert.match(h.html, /left:390px;top:235px.*正在同步合并会话/s)
  assert.doesNotMatch(h.html, /textarea/)
  assert.deepEqual(JSON.parse(h.stored.get('dsh-synapse:merge-links:v1')), [['merged', { anchors: [a.id, b.id], position: { x: 390, y: 235 } }]])
  assert.deepEqual(h.state.workspace.threads.map(thread => thread.id), [h.parent.id, second.id])

  const mergedThread = { id: 'merged-thread', dshSessionId: 'merged', mergeSources: sources }
  const mergedCard = { id: 'merged-thread:turn:1', dshThreadId: mergedThread.id, dshSessionId: 'merged', position: { x: 390, y: 235 } }
  h.state.workspace.threads.push(mergedThread)
  h.cards.push(mergedCard)
  byId.set(mergedCard.id, mergedCard)
  h.context.render()
  assert.doesNotMatch(h.html, /正在同步合并会话/)
  assert.match(h.context.mergeCardActions(mergedCard), /断开连线/)
  h.context.unlinkMergeCard(mergedCard.id)
  assert.doesNotMatch(h.context.mergeCardActions(mergedCard), /断开连线/)
  assert.deepEqual(JSON.parse(h.stored.get('dsh-synapse:merge-links:v1')), [['merged', { anchors: [a.id, b.id], position: { x: 390, y: 235 }, detached: true }]])
  assert.deepEqual(mergedThread.mergeSources, sources)
  assert.deepEqual(h.state.workspace.threads.map(thread => thread.id), [h.parent.id, second.id, mergedThread.id])
  assert.deepEqual(h.posts, [])
})

test('a direct two-card gesture opens the same merge draft and can be cancelled before creating a chat', async () => {
  const h = harness()
  const [a] = h.cards
  a.answer = { sourceSeq: 24 }
  const b = { ...a, id: 'a:turn:2', position: { x: 380, y: 50 }, answer: { sourceSeq: 42 } }
  h.cards.push(b)
  const byId = h.state.canvasCardsById = new Map(h.cards.map(card => [card.id, card]))
  h.context.canvasGraphCache.allById = byId
  assert.equal(h.context.openCardMergeDraft(a.id, a.id), false)
  assert.equal(h.context.openCardMergeDraft(a.id, b.id), true)
  assert.match(h.html, /从两张卡片继续聊/)
  assert.deepEqual(plain(h.state.draft.mergeSources), [{ sessionId: 'parent-session', atSeq: 24 }, { sessionId: 'parent-session', atSeq: 42 }])
  h.take('synapse:list-models', { sessionId: null })
  await h.cancel()
  assert.equal(h.state.draft, null)
  assert.deepEqual(h.posts, [])
  assert.equal(h.stored.size, 0)
})

test('a follow-up from conversation detail displays its draft and model selector on the map', async () => {
  const h = harness()
  h.state.mode = 'thread'
  h.context.openContinue(h.parent, undefined, '引用文字')
  assert.equal(h.state.mode, 'canvas')
  await h.reply('synapse:models', h.take('synapse:list-models', { sessionId: h.parent.dshSessionId }), { groups })
  assert.match(h.html, /新的追问.*<select.*<optgroup/s)
})
