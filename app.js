const app = document.querySelector('#app')
if ('scrollRestoration' in history) history.scrollRestoration = 'manual'
const LEGACY_CARD_POSITIONS_KEY = 'dsh-synapse:card-positions'
const CARD_POSITIONS_KEY = 'dsh-synapse:card-positions:v3'
const COLLAPSED_CARDS_KEY = 'dsh-synapse:collapsed-cards:v1'
const HIDDEN_BRANCH_ROOTS_KEY = 'dsh-synapse:hidden-branch-roots:v1'
const QUICK_PHRASES_KEY = 'dsh-synapse:quick-phrases:v1'
const PREFERENCES_KEY = 'dsh-synapse:preferences:v1'
const DEFAULT_PREFERENCES = Object.freeze({ zoomSpeed: 'standard', wheelBehavior: 'pan', sendShortcut: 'modifier-enter', readingSize: 'standard', theme: 'host' })
const ZOOM_SPEED_FACTORS = Object.freeze({ slow: .6, standard: 1, fast: 1.6 })
function normalizePreferences(value) {
  const input = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
  return {
    zoomSpeed: ['slow', 'standard', 'fast'].includes(input.zoomSpeed) ? input.zoomSpeed : DEFAULT_PREFERENCES.zoomSpeed,
    wheelBehavior: ['pan', 'zoom'].includes(input.wheelBehavior) ? input.wheelBehavior : DEFAULT_PREFERENCES.wheelBehavior,
    sendShortcut: ['modifier-enter', 'enter'].includes(input.sendShortcut) ? input.sendShortcut : DEFAULT_PREFERENCES.sendShortcut,
    readingSize: ['standard', 'large'].includes(input.readingSize) ? input.readingSize : DEFAULT_PREFERENCES.readingSize,
    theme: ['host', 'light', 'dark', 'green', 'pink', 'blue'].includes(input.theme) ? input.theme : DEFAULT_PREFERENCES.theme,
  }
}
function loadPreferences() {
  try { return normalizePreferences(JSON.parse(localStorage.getItem(PREFERENCES_KEY))) }
  catch { return { ...DEFAULT_PREFERENCES } }
}
let preferences = loadPreferences()
let hostTheme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
let readingScale = 1 // A temporary adjustment to the selected Settings preset.
function setReadingScale(scale) {
  if (scale === readingScale) return
  readingScale = scale
  const style = document.documentElement.style
  if (scale === 1) style.removeProperty('--reading-scale')
  else style.setProperty('--reading-scale', String(scale))
}
function applyPreferences() {
  const root = document.documentElement
  root.dataset.theme = preferences.theme === 'host' ? hostTheme : preferences.theme
  if (['green', 'pink', 'blue'].includes(preferences.theme)) root.dataset.skin = preferences.theme
  else delete root.dataset.skin
  root.dataset.readingSize = preferences.readingSize
}
function persistPreferences() {
  try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences)) } catch { /* Storage can be disabled. */ }
}
function setPreference(key, value) {
  if (!Object.hasOwn(DEFAULT_PREFERENCES, key)) return
  const next = normalizePreferences({ ...preferences, [key]: value })
  if (next.zoomSpeed !== preferences.zoomSpeed || next.wheelBehavior !== preferences.wheelBehavior) cancelCanvasZoom()
  if (key === 'readingSize') setReadingScale(1)
  preferences = next
  persistPreferences()
  applyPreferences()
}
function restoreDefaultPreferences() {
  cancelCanvasZoom()
  setReadingScale(1)
  preferences = { ...DEFAULT_PREFERENCES }
  state.quickPhrases = [...DEFAULT_QUICK_PHRASES]
  persistPreferences()
  persistQuickPhrases()
  applyPreferences()
}
applyPreferences()
const DEFAULT_QUICK_PHRASES = Object.freeze(['展开说明', '举例', '通俗易懂', '对比解释'])
const MAX_QUICK_PHRASES = 12
const MAX_QUICK_PHRASE_LENGTH = 16
function normalizeQuickPhrases(value) {
  if (!Array.isArray(value)) return []
  const phrases = []
  for (const item of value) {
    const phrase = typeof item === 'string' ? item.trim().slice(0, MAX_QUICK_PHRASE_LENGTH) : ''
    if (phrase !== '' && !phrases.includes(phrase)) phrases.push(phrase)
    if (phrases.length === MAX_QUICK_PHRASES) break
  }
  return phrases
}
const savedQuickPhrases = (() => {
  try {
    const stored = localStorage.getItem(QUICK_PHRASES_KEY)
    return stored === null ? [...DEFAULT_QUICK_PHRASES] : normalizeQuickPhrases(JSON.parse(stored))
  } catch { return [...DEFAULT_QUICK_PHRASES] }
})()
const savedBranchAnchors = (() => {
  try {
    const value = JSON.parse(localStorage.getItem('dsh-synapse:branch-anchors') ?? '[]')
    return Array.isArray(value) ? value.filter(item => Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'string') : []
  } catch { return [] }
})()
const savedCardPositions = (() => {
  try {
    // Drop formats that were never persisted; the current key stores drags.
    localStorage.removeItem(LEGACY_CARD_POSITIONS_KEY)
    localStorage.removeItem('dsh-synapse:card-positions:v2')
    const value = JSON.parse(localStorage.getItem(CARD_POSITIONS_KEY) ?? '[]')
    return Array.isArray(value) ? value.filter(item => Array.isArray(item) && typeof item[0] === 'string' && item[1] !== null && Number.isFinite(item[1].x) && Number.isFinite(item[1].y)) : []
  } catch { return [] }
})()
function loadCardIds(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(value) ? value.filter(item => typeof item === 'string') : []
  } catch { return [] }
}
const savedCollapsedCards = loadCardIds(COLLAPSED_CARDS_KEY)
const savedHiddenBranchRoots = loadCardIds(HIDDEN_BRANCH_ROOTS_KEY)
const CARD_WIDTH = 310
const CARD_HEIGHT = 276
const CARD_GAP_Y = 42
const CAMERA_INSET_X = 56
const CAMERA_INSET_Y = 56
// Fixed world-space margins do not expand to most of the map at 20% zoom.
const REGION_MARGIN = 360
const REGION_PREFETCH_MARGIN = 900
const REGION_TICK_MS = 90
const MAP_DETAIL_CARDS = 80
const MAP_OVERVIEW_CARDS = 320
const MAP_FACE_TEXT = 2400
const OVERVIEW_ZOOM = .55
const DETAIL_PAGE_MESSAGES = 40
const state = {
  summaries: [], workspace: null, activeId: null, selectedCardId: null, mode: 'canvas', zoom: 1, currentDsh: null, sidebarCollapsed: false, hostToggleVisible: true,
  focusedThreadId: null, canvasFocusRevision: 0,
  dshWorkspaces: [], selectedDshWorkspaceId: null,
  historyBySession: new Map(), historyRequests: new Map(), pendingReplies: new Map(), pendingRpc: new Map(), liveReplies: new Map(),
  answerWaitingSessions: new Set(), runningSessions: new Set(),
  // Message bodies are not part of the workspace payload; they are fetched per
  // screenful and cached here (issue #42).
  bodyFailures: new Set(), mapVisible: window.parent === window,
  archivedSessionIds: new Set(),
  hiddenBranchRoots: new Set(savedHiddenBranchRoots),
  draft: null, error: '', workspaceLoad: 0, workspaceLoadOwner: null, workspaceLoadBusy: false, workspaceFingerprint: null, workspaceSummariesSignature: null, workspaceDshSignature: null, workspacesSignature: null, branchAnchors: new Map(savedBranchAnchors), cardPositions: new Map(savedCardPositions), collapsedCardIds: new Set(savedCollapsedCards), quickPhrases: savedQuickPhrases, quickPhraseEditorOpen: false,
  dragging: false, canvasGesture: false, canvasRefreshAfter: 0, canvasViewInitialized: false, canvasCamera: { x: 0, y: 0 }, mapCardSessionSwitches: new Set(),
  expandedMessageIds: new Set(),
  canvasCards: undefined, canvasCardsById: undefined, canvasGraph: undefined, mountedCardIds: new Set(), canvasNeedsCenter: false,
  detailScrollByThread: new Map(), detailThreadId: null, detailTargetCardId: null, detailPageByThread: new Map(),
  inspectorCardId: null, inspectorOpening: false, inspectorScrollByCard: new Map(), inspectorSelection: 0,
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]))
const formatTime = value => new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const currentThread = () => state.workspace?.threads.find(thread => thread.id === state.activeId) ?? state.workspace?.threads[0] ?? null
const threadListTitle = thread => thread.dshSessionTitle ?? thread.title ?? questionFor(thread)

const bodyCache = new SynapseCache.BodyCache()
const bodyLoader = new SynapseCache.BodyLoader({
  cache: bodyCache,
  request: (path, signal) => api(path, { signal }),
  onUpdate: entries => {
    if (!state.mapVisible || document.hidden) return
    if (state.mode === 'thread') render()
    else refreshLoadedBodies(entries)
  },
})
state.bodyFailures = bodyLoader.failures
let cacheWorkspaceId = null
let cacheThreadIds = new Set()

function bodyRevision(message) {
  // Source messages are immutable; tools may finish or be added afterward.
  // Use only projection metadata, never hydrated arguments/results.
  return message.bodyRevision ?? JSON.stringify([
    message.text, message.length, message.kind, message.at,
    (message.process ?? []).slice(0, 12).map(entry => [entry.callId, entry.name, entry.status]),
    message.process?.length ?? 0,
  ])
}

function hydratedMessage(thread, message) {
  if (message === null || message === undefined) return message
  const revision = bodyRevision(message)
  const body = bodyCache.get(thread.id, message.sourceSeq, revision)
  return body === undefined ? message : { ...message, ...body, bodyRevision: revision, hydrated: true }
}

function hydratedCard(card) {
  const thread = canvasGraphCache?.threadById.get(card.dshThreadId) ?? state.workspace?.threads.find(item => item.id === card.dshThreadId)
  if (thread === undefined) return card
  const question = hydratedMessage(thread, card.questionMessage)
  return { ...card, question: question?.text ?? card.question, questionMessage: question,
    answer: hydratedMessage(thread, card.answer), error: hydratedMessage(thread, card.error) }
}

function clearViewCaches() {
  resetCanvasInteraction()
  cancelCanvasZoom()
  cancelRegionWork()
  invalidateCanvasGraph()
  bodyLoader.pause({ clearCache: true })
  markdownCache.clear()
  state.canvasCards = undefined
  state.canvasCardsById = undefined
  state.canvasGraph = undefined
  canvasGraphCache = null
  regionView = null
  regionElements.clear()
  state.mountedCardIds.clear()
  connectorPathsByCard.clear()
}

function prepareWorkspaceCaches(id) {
  if (state.workspace?.id === id) return
  clearViewCaches()
}

function pruneWorkspaceCaches() {
  invalidateCanvasGraph()
  const threads = visibleThreads(state.workspace?.threads ?? [])
  const ids = new Set(threads.map(thread => thread.id))
  const sessions = new Set(threads.map(thread => thread.dshSessionId))
  const switched = cacheWorkspaceId !== (state.workspace?.id ?? null)
  reconcileCanvasFocus(threads, switched)
  const removed = switched || [...cacheThreadIds].some(id => !ids.has(id))
  const belongs = key => ids.has(key.slice(0, key.indexOf(':')))
  if (switched) clearViewCaches()
  else bodyLoader.retainThreads(ids)
  if (removed) {
    markdownCache.clear()
    for (const key of state.expandedMessageIds) if (switched || !belongs(key)) state.expandedMessageIds.delete(key)
    for (const map of [state.detailScrollByThread, state.detailPageByThread]) {
      for (const key of map.keys()) if (switched || !ids.has(key)) map.delete(key)
    }
    for (const key of state.inspectorScrollByCard.keys()) if (switched || !belongs(key)) state.inspectorScrollByCard.delete(key)
    state.canvasCards = undefined
    state.canvasCardsById = undefined
    state.canvasGraph = undefined
    state.mountedCardIds.clear()
    connectorPathsByCard.clear()
    if (switched) {
      state.inspectorCardId = null; state.inspectorOpening = false; state.detailThreadId = null
    }
  }
  for (const map of [state.historyBySession, state.liveReplies]) for (const id of map.keys()) if (!sessions.has(id)) map.delete(id)
  cacheWorkspaceId = state.workspace?.id ?? null
  cacheThreadIds = ids
}

function pauseMapBodies() {
  state.mapVisible = false
  window.clearTimeout(supportPromptTimer)
  supportPromptTimer = 0
  closeSelectMenu({ restoreFocus: false })
  document.querySelector('.settings-dialog[open]')?.close()
  clearViewCaches()
  state.liveReplies.clear()
  state.answerWaitingSessions.clear()
  state.runningSessions.clear()
  hideSelectionFollowup()
  releaseRenderedBodies()
}

function releaseRenderedBodies() {
  releaseTranscriptReader()
  // An iframe hidden by the host still retains its DOM. Drop the content,
  // keeping the viewport shell so camera measurements work on reopening.
  document.querySelector('.canvas-viewport')?.replaceChildren()
  document.querySelector('.detail-scroll')?.replaceChildren()
  document.querySelector('.card-inspector')?.remove()
}

function rememberBranchAnchor(sessionId, cardId) {
  invalidateCanvasGraph()
  state.branchAnchors.set(sessionId, cardId)
  try { localStorage.setItem('dsh-synapse:branch-anchors', JSON.stringify([...state.branchAnchors])) } catch { /* Private browsing may disable local storage. */ }
}

function persistCardPositions() {
  try { localStorage.setItem(CARD_POSITIONS_KEY, JSON.stringify([...state.cardPositions])) } catch { /* Private browsing may disable local storage. */ }
}

function persistCollapsedCards() {
  invalidateCanvasGraph()
  try { localStorage.setItem(COLLAPSED_CARDS_KEY, JSON.stringify([...state.collapsedCardIds])) } catch { /* Private browsing may disable local storage. */ }
}

function persistQuickPhrases() {
  try { localStorage.setItem(QUICK_PHRASES_KEY, JSON.stringify(state.quickPhrases)) } catch { /* Private browsing may disable local storage. */ }
}

function rememberCardPosition(cardId, position, aliases = []) {
  state.cardPositions.set(cardId, { x: Math.round(position.x), y: Math.round(position.y) })
  for (const alias of aliases) state.cardPositions.set(alias, { x: Math.round(position.x), y: Math.round(position.y) })
  persistCardPositions()
}

function resetCardPositions() {
  invalidateCanvasGraph()
  state.cardPositions.clear()
  persistCardPositions()
  try {
    localStorage.removeItem(LEGACY_CARD_POSITIONS_KEY)
    localStorage.removeItem('dsh-synapse:card-positions:v2')
  } catch { /* Private browsing may disable local storage. */ }
}

function resetCanvasCamera() {
  cancelCanvasZoom()
  state.canvasViewInitialized = false
  state.canvasCamera = { x: 0, y: 0 }
}

async function api(path, options = {}) {
  // Call sites use the server's logical /synapse namespace. Resolve requests
  // inside this map document so a prefix-stripping proxy keeps its public path.
  const url = new URL(path.replace(/^\/synapse\//, ''), document.baseURI)
  const response = await fetch(url, { ...options, headers: { 'content-type': 'application/json', ...(options.headers ?? {}) } })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(new Error(body.error ?? '请求失败'), { status: response.status })
  return body
}

function post(type, payload = {}) {
  if (window.parent !== window) window.parent.postMessage({ source: 'dsh-synapse', type, ...payload }, window.location.origin)
}

function dshRpc(type, payload = {}) {
  if (window.parent === window) return Promise.reject(new Error('请从 DSH 页面打开 Synapse 后再操作会话'))
  const requestId = crypto.randomUUID()
  post(type, { requestId, ...payload })
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      state.pendingRpc.delete(requestId)
      reject(new Error('DSH 未在规定时间内响应'))
    }, 20_000)
    state.pendingRpc.set(requestId, { resolve, reject, timer })
  })
}

function settleRpc(requestId, value, error) {
  const pending = state.pendingRpc.get(requestId)
  if (pending === undefined) return
  state.pendingRpc.delete(requestId)
  window.clearTimeout(pending.timer)
  if (error === undefined) pending.resolve(value)
  else pending.reject(error instanceof Error ? error : new Error(String(error)))
}

function setError(error = '') { state.error = error instanceof Error ? error.message : error; render() }

function messagesFromEvents(events) {
  if (!Array.isArray(events)) return []
  return events.flatMap(event => {
    const content = event?.data?.message?.content ?? event?.data?.content
    const text = Array.isArray(content) ? content.filter(block => block?.type === 'text').map(block => block.text).filter(Boolean).join('\n') : ''
    const sourceKind = event?.data?.source?.kind
    const injected = typeof sourceKind === 'string' ? sourceKind !== 'user'
      : text.trimStart().startsWith('Current runtime context. This snapshot supersedes earlier runtime-context snapshots.')
    if (event?.type === 'user/message' && text.trim() && !injected) return [{ kind: 'user', text, at: event.time, sourceSeq: event.seq, ...(typeof sourceKind === 'string' ? { sourceKind } : {}) }]
    if (event?.type === 'assistant/message') return [{ kind: 'assistant', text, at: event.time, sourceSeq: event.seq, turn: event.data?.turn, step: event.data?.step }]
    return []
  })
}

async function loadThreadHistory() {}

function canReplaceView() {
  return state.draft === null && !state.dragging && !state.canvasGesture && Date.now() >= state.canvasRefreshAfter && !document.activeElement?.matches('textarea')
}

function deferCanvasRefresh(delay = 700) {
  state.canvasRefreshAfter = Math.max(state.canvasRefreshAfter, Date.now() + delay)
}

function currentDshWorkspace() {
  const id = state.currentDsh?.id
  return typeof id === 'string' ? state.dshWorkspaces.find(workspace => workspace.sessionIds.includes(id)) : undefined
}

function selectedDshWorkspace() {
  return state.dshWorkspaces.find(workspace => workspace.id === state.selectedDshWorkspaceId)
}

function currentDshThread(threads = state.workspace?.threads ?? []) {
  const id = state.currentDsh?.id
  return typeof id === 'string' ? threads.find(thread => thread.dshSessionId === id) : undefined
}

/** Only the session fields the canvas actually draws; used to skip no-op renders. */
function sessionSignature(session) {
  if (session === null || session === undefined) return ''
  return [session.id ?? '', session.title ?? session.displayTitle ?? '', session.cwd ?? '', session.running === true ? '1' : '0'].join('|')
}

function workspaceChoices() {
  if (state.dshWorkspaces.length > 0) return state.dshWorkspaces.map(workspace => ({ ...workspace, source: 'dsh' }))
  return state.summaries.map(workspace => ({ id: workspace.id, title: workspace.title, path: workspace.cwd, sessionIds: [], source: 'projection' }))
}

async function threadsForDshWorkspace(workspace) {
  if (workspace.sessionIds.length === 0) return []
  // Stay within the API's 32 KiB request limit even for large DSH groups.
  // These batches contain selectors only, never unrelated workspace payloads.
  const batches = []
  const encoder = new TextEncoder()
  let batch = []
  let bytes = encoder.encode('{"sessionIds":[]}').length
  for (const id of new Set(workspace.sessionIds)) {
    const size = encoder.encode(JSON.stringify(id)).length + 1
    if (bytes + size > 32 * 1024) {
      if (batch.length === 0) throw new Error('会话编号过长')
      batches.push(batch)
      batch = []
      bytes = encoder.encode('{"sessionIds":[]}').length
    }
    if (bytes + size > 32 * 1024) throw new Error('会话编号过长')
    batch.push(id)
    bytes += size
  }
  if (batch.length > 0) batches.push(batch)
  const threads = []
  for (const sessionIds of batches) {
    const body = await api('/synapse/api/threads/query', { method: 'POST', body: JSON.stringify({ sessionIds }) })
    threads.push(...body.threads)
  }
  return threads
}

function dshWorkspaceProjection(workspace, threads) {
  return { id: `dsh:${workspace.id}`, title: workspace.title, cwd: workspace.path, threads }
}

async function openDshWorkspace(id, { renderAfter = true, preserveCanvasCamera = false, userInitiated = false } = {}) {
  const workspace = state.dshWorkspaces.find(item => item.id === id)
  if (workspace === undefined) return false
  // A draft stays tied to its source workspace even if DSH navigates elsewhere.
  if (state.draft != null && state.workspace?.id !== `dsh:${id}`) return false
  // A background poll must never cancel or pre-empt a workspace the user just
  // picked, and two polls must never run at once: the 1s poll used to open a
  // fresh whole-workspace load every tick, each one cancelling the previous
  // ticket, so nothing ever rendered (16 loads / 12 cancellations in 19s).
  if (!userInitiated && (state.workspaceLoadOwner === 'user' || state.workspaceLoadBusy)) return false
  const load = ++state.workspaceLoad
  if (userInitiated) state.workspaceLoadOwner = 'user'
  state.workspaceLoadBusy = true
  prepareWorkspaceCaches(`dsh:${id}`)
  try {
    state.selectedDshWorkspaceId = id
    const summariesSignature = JSON.stringify(state.summaries)
    const threads = await threadsForDshWorkspace(workspace)
    if (load !== state.workspaceLoad || workspace !== selectedDshWorkspace()) return false
    const nextWorkspaceId = `dsh:${workspace.id}`
    if (state.workspace?.id !== nextWorkspaceId && !preserveCanvasCamera) resetCanvasCamera()
    state.workspace = dshWorkspaceProjection(workspace, threads)
    pruneWorkspaceCaches()
    state.workspaceFingerprint = JSON.stringify(state.workspace)
    state.workspaceSummariesSignature = summariesSignature
    state.workspaceDshSignature = JSON.stringify(workspace)
    const currentThread = currentDshThread(state.workspace.threads)
    state.activeId = currentThread?.id ?? (state.workspace.threads.some(thread => thread.id === state.activeId) ? state.activeId : state.workspace.threads[0]?.id ?? null)
    if (currentThread !== undefined && state.focusedThreadId === null) revealConversationThread(conversationCards(state.workspace.threads), currentThread.id)
    if (renderAfter && canReplaceView()) render()
    await Promise.all(state.workspace.threads.map(thread => loadThreadHistory(thread, false)))
    if (renderAfter && load === state.workspaceLoad && canReplaceView()) render()
    // After a user switch, bring that workspace's active conversation on screen.
    if (userInitiated && load === state.workspaceLoad) queueActiveCardFocus()
    return true
  } finally {
    if (load === state.workspaceLoad) {
      state.workspaceLoadOwner = null
      state.workspaceLoadBusy = false
      void hydrateBodies()
    }
  }
}

async function openCurrentWorkspace({ preserveCanvasCamera = false } = {}) {
  const workspace = currentDshWorkspace()
  if (workspace === undefined || workspace.id === state.selectedDshWorkspaceId) return false
  return openDshWorkspace(workspace.id, { preserveCanvasCamera })
}

async function refreshSummaries({ renderAfter = true, loadWorkspace = true } = {}) {
  const before = JSON.stringify(state.summaries)
  const body = await api('/synapse/api/workspaces')
  state.summaries = body.workspaces
  const changed = before !== JSON.stringify(state.summaries)
  if (!loadWorkspace) return changed
  const current = state.workspace?.id
  if (state.selectedDshWorkspaceId === null && current !== null && !state.summaries.some(item => item.id === current)) { state.workspace = null; pruneWorkspaceCaches() }
  const selected = selectedDshWorkspace()
  if (selected !== undefined && (changed || state.workspace === null)) await openDshWorkspace(selected.id, { renderAfter })
  else if (state.workspace === null && state.summaries.length > 0) await openWorkspace(state.summaries[0].id)
  else if (renderAfter && changed && canReplaceView()) render()
  return changed
}

async function openWorkspace(id, { renderAfter = true } = {}) {
  const load = ++state.workspaceLoad
  state.workspaceLoadBusy = true
  prepareWorkspaceCaches(id)
  try {
    const summariesSignature = JSON.stringify(state.summaries)
    const body = await api(`/synapse/api/workspaces/${id}`)
    if (load !== state.workspaceLoad) return
    if (state.workspace?.id !== body.workspace.id) resetCanvasCamera()
    state.workspace = body.workspace
    pruneWorkspaceCaches()
    state.workspaceFingerprint = JSON.stringify(state.workspace)
    state.workspaceSummariesSignature = summariesSignature
    state.activeId = state.workspace.threads.some(thread => thread.id === state.activeId) ? state.activeId : state.workspace.threads[0]?.id ?? null
    if (renderAfter && canReplaceView()) render()
    await Promise.all(state.workspace.threads.map(thread => loadThreadHistory(thread, false)))
    if (renderAfter && load === state.workspaceLoad && canReplaceView()) render()
  } finally {
    if (load === state.workspaceLoad) {
      state.workspaceLoadOwner = null
      state.workspaceLoadBusy = false
      void hydrateBodies()
    }
  }
}

/**
 * Quiet refresh of the workspace already on screen: re-fetch its payload and only
 * rebuild the canvas when the payload really changed. The poll used to call
 * `openDshWorkspace` every second, which re-ran the whole load (and its ticket)
 * just to discover nothing had changed.
 */
async function refreshCurrentWorkspace() {
  const current = state.workspace
  if (current === null || state.workspaceLoadBusy || state.workspaceLoadOwner === 'user') return false
  const load = state.workspaceLoad
  const selected = selectedDshWorkspace()
  const summariesSignature = JSON.stringify(state.summaries)
  const workspace = current.id.startsWith('dsh:')
    ? (selected === undefined ? null : dshWorkspaceProjection(selected, await threadsForDshWorkspace(selected)))
    : (await api(`/synapse/api/workspaces/${current.id}`)).workspace
  if (workspace === null || state.workspace !== current || load !== state.workspaceLoad || state.workspaceLoadBusy || selected !== selectedDshWorkspace() || !canReplaceView()) return false
  // A failed fetch never advances this signature: the next poll must retry
  // even if the server's summaries have stopped changing.
  state.workspaceSummariesSignature = summariesSignature
  state.workspaceDshSignature = JSON.stringify(selected)
  const fingerprint = JSON.stringify(workspace)
  if (state.workspaceFingerprint === fingerprint) return false
  state.workspaceFingerprint = fingerprint
  state.workspace = workspace
  pruneWorkspaceCaches()
  if (!state.workspace.threads.some(thread => thread.id === state.activeId)) {
    state.activeId = state.workspace.threads[0]?.id ?? null
  }
  if (canReplaceView()) render()
  return true
}

async function refreshProjection() {
  if (state.workspaceLoadBusy || state.workspaceLoadOwner === 'user') return false
  const summariesChanged = await refreshSummaries({ renderAfter: false, loadWorkspace: false })
  if (state.workspaceLoadBusy || state.workspaceLoadOwner === 'user' || !canReplaceView()) return false
  const selected = selectedDshWorkspace()
  let viewRemoved = false
  if ((state.selectedDshWorkspaceId !== null && selected === undefined) ||
      (state.selectedDshWorkspaceId === null && state.workspace !== null && !state.summaries.some(item => item.id === state.workspace.id))) {
    state.selectedDshWorkspaceId = null
    state.workspace = null
    pruneWorkspaceCaches()
    state.activeId = null
    viewRemoved = true
  }
  if (state.workspace === null || (selected !== undefined && state.workspace.id !== `dsh:${selected.id}`)) {
    const next = selected ?? currentDshWorkspace() ?? state.dshWorkspaces[0]
    if (next !== undefined) return openDshWorkspace(next.id)
    if (state.summaries.length > 0) { await openWorkspace(state.summaries[0].id); return true }
    if (summariesChanged || viewRemoved) render()
    return summariesChanged || viewRemoved
  }
  if (state.workspaceSummariesSignature !== JSON.stringify(state.summaries) ||
      (selected !== undefined && state.workspaceDshSignature !== JSON.stringify(selected))) return refreshCurrentWorkspace()
  if (summariesChanged) render()
  return summariesChanged
}

function openNewSession() {
  if (state.draft !== null) return
  setCanvasFocus(null)
  state.mode = 'canvas'
  state.activeId = null
  state.selectedCardId = null
  state.inspectorCardId = null
  state.inspectorOpening = false
  state.quickPhraseEditorOpen = false
  const draft = state.draft = { kind: 'new', text: '', sending: false, workspaceId: state.selectedDshWorkspaceId, cwd: state.currentDsh?.cwd }
  state.error = ''
  resetCanvasCamera()
  render()
  window.setTimeout(focusDraftInput, 0)
  void loadDraftModels(draft, null)
}

async function archiveThread(thread) {
  // A DSH-backed thread is archived in DSH itself, so the sidebar and this map
  // share one archive set (issue #21 / #19). Keeping a second local delete is
  // what made the map claim "archived" while DSH still listed the session.
  if (thread.dshSessionId !== null) {
    if (!window.confirm(`在 DSH 中归档「${thread.title}」及其分支？DSH 侧会话也会被归档。`)) return
    try {
      await dshRpc('synapse:archive-session', { sessionId: thread.dshSessionId })
    } catch (error) {
      setError(error instanceof Error ? error.message : '归档失败')
      return
    }
    state.archivedSessionIds.add(thread.dshSessionId)
    pruneWorkspaceCaches()
    state.activeId = state.activeId === thread.id ? (state.workspace?.threads.find(item => item.id !== thread.id)?.id ?? null) : state.activeId
    if (state.inspectorCardId !== null && state.canvasCardsById?.get(state.inspectorCardId)?.dshThreadId === thread.id) state.inspectorCardId = null
    render()
    await refreshSummaries()
    return
  }
  if (!window.confirm(`归档画布中的「${thread.title}」及其分支？DSH 原会话会保留，可在 DSH 内继续查看。`)) return
  await api(`/synapse/api/threads/${thread.id}`, { method: 'DELETE' })
  state.historyBySession.delete(thread.dshSessionId)
  state.detailScrollByThread.delete(thread.id)
  state.detailTargetCardId = state.detailThreadId === thread.id ? null : state.detailTargetCardId
  if (state.workspace !== null) {
    const removed = new Set([thread.id])
    for (let changed = true; changed;) {
      changed = false
      for (const item of state.workspace.threads) {
        if (item.parentId !== null && removed.has(item.parentId) && !removed.has(item.id)) {
          removed.add(item.id)
          changed = true
        }
      }
    }
    state.workspace.threads = state.workspace.threads.filter(item => !removed.has(item.id))
    pruneWorkspaceCaches()
    for (const key of [...state.cardPositions.keys()]) {
      if ([...removed].some(id => key.startsWith(`${id}:`))) state.cardPositions.delete(key)
    }
    let collapsedChanged = false
    for (const key of [...state.collapsedCardIds]) {
      if ([...removed].some(id => key.startsWith(`${id}:`))) {
        state.collapsedCardIds.delete(key)
        collapsedChanged = true
      }
    }
    if (collapsedChanged) persistCollapsedCards()
    state.activeId = state.activeId !== null && state.workspace.threads.some(item => item.id === state.activeId)
      ? state.activeId
      : state.workspace.threads[0]?.id ?? null
    render()
  } else {
    state.activeId = null
  }
  await refreshSummaries()
}

function focusDraftInput() {
  const input = document.querySelector('[data-draft] textarea')
  if (!(input instanceof HTMLTextAreaElement)) return
  const merging = state.draft?.kind === 'merge'
  if (merging) {
    const viewport = input.closest('.canvas-viewport')?.getBoundingClientRect()
    const bounds = input.getBoundingClientRect()
    // The draft may be offscreen on a busy map. Leave keyboard focus on the
    // viewport until the user pans there or chooses to locate the draft.
    if (!viewport || bounds.right <= viewport.left || bounds.left >= viewport.right
      || bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) return
  }
  input.focus({ preventScroll: merging || input.closest('.inspector-draft') !== null })
  input.setSelectionRange(input.value.length, input.value.length)
}

function focusInspectorFollowup(cardId) {
  if (state.inspectorCardId === cardId) document.querySelector('.card-inspector [data-action="open-continue"]')?.focus({ preventScroll: true })
}

async function loadDraftModels(draft, sessionId) {
  if (draft.modelLoading) return
  draft.modelSessionId = sessionId
  draft.modelLoading = true
  draft.modelLoadFailed = false
  syncCanvasDraft()
  let groups
  let failed = false
  try {
    const result = await dshRpc('synapse:list-models', { sessionId })
    if (!Array.isArray(result.groups)) throw new Error('模型目录格式错误')
    groups = result.groups
  } catch {
    groups = []
    failed = true
  }
  if (state.draft !== draft) return
  draft.modelLoading = false
  if (!failed) draft.modelGroups = groups
  draft.modelLoadFailed = failed
  syncCanvasDraft()
}

const MERGE_LINK_KEY = 'dsh-synapse:merge-links:v1'
const validMergeAnchors = anchors => Array.isArray(anchors) && anchors.length === 2
  && anchors.every(anchor => typeof anchor === 'string' && anchor !== '') && anchors[0] !== anchors[1]
const mergeLinks = (() => {
  try {
    const rows = JSON.parse(localStorage.getItem(MERGE_LINK_KEY) ?? '[]')
    return new Map(Array.isArray(rows) ? rows.filter(row => Array.isArray(row) && typeof row[0] === 'string'
      && (validMergeAnchors(row[1]?.anchors) || (Array.isArray(row[1]?.anchors) && row[1].anchors.length === 0))
      && Number.isFinite(row[1].position?.x) && Number.isFinite(row[1].position?.y)) : [])
  } catch { return new Map() }
})()
let mergeFirst = null
let acceptedMergePreview = null

function mergeThreadForCard(card) {
  const cached = canvasGraphCache?.workspace === state.workspace ? canvasGraphCache?.threadById?.get(card.dshThreadId) : undefined
  return cached ?? state.workspace?.threads.find(item => item.id === card.dshThreadId)
}

function mergeCardSource(card) {
  if (!Number.isInteger(card?.answer?.sourceSeq) || card?.answer?.pending) return null
  const thread = mergeThreadForCard(card)
  return typeof thread?.dshSessionId === 'string' ? { sessionId: thread.dshSessionId, atSeq: card.answer.sourceSeq } : null
}

function mergePickPrompt() {
  if (state.draft !== null || mergeFirst === null || mergeFirst.workspaceId !== state.workspace?.id) return ''
  return '<div class="canvas-control-group canvas-merge-prompt"><span role="status">单击另一张卡片完成关联</span><button type="button" data-action="cancel-merge-pick">取消</button></div>'
}

function mergeCardActions(card) {
  const merge = mergePresentation(mergeThreadForCard(card))
  const unlink = merge && !merge.detached ? `<button type="button" data-action="unlink-merge-card" data-card="${escapeHtml(card.id)}" title="只移除地图连线，保留原会话和新会话">断开连线</button>` : ''
  if (mergeCardSource(card) === null) return unlink
  const choosing = mergeFirst !== null && mergeFirst.workspaceId === state.workspace?.id
  return `<button type="button" data-action="pick-merge-card" data-card="${escapeHtml(card.id)}" ${state.draft === null ? '' : 'disabled'}>${choosing && mergeFirst.cardId === card.id ? '取消选择' : choosing ? '关联这张卡' : '关联另一张卡'}</button>${unlink}`
}

function pickMergeCard(id) {
  if (state.draft !== null || !state.canvasCardsById?.has(id)) return false
  const card = state.canvasCardsById.get(id)
  const source = mergeCardSource(card)
  if (source === null) { setError('请选一张已有保存回答的卡片'); return false }
  const workspaceId = state.workspace.id
  if (mergeFirst === null || mergeFirst.workspaceId !== workspaceId) {
    mergeFirst = { workspaceId, cardId: id, source }
    if (typeof setCanvasTool === 'function') setCanvasTool('select')
    state.inspectorCardId = null
    state.inspectorOpening = false
    state.error = ''
    render()
    document.querySelector('.canvas-viewport')?.focus({ preventScroll: true })
    return true
  }
  const first = mergeFirst
  if (first.cardId === id) { mergeFirst = null; render(); return true }
  return openCardMergeDraft(first.cardId, id, first.source)
}

function openCardMergeDraft(firstId, secondId, savedFirstSource) {
  if (state.draft !== null || state.workspace === null || firstId === secondId) return false
  const firstCard = canvasGraphCache?.allById.get(firstId)
  const card = state.canvasCardsById?.get(secondId)
  if (firstCard === undefined || card === undefined || canvasGraphCache?.hiddenIds.has(firstId)) {
    mergeFirst = null
    setError('来源卡片已不可用，请重新选择')
    return false
  }
  const firstSource = savedFirstSource ?? mergeCardSource(firstCard)
  const source = mergeCardSource(card)
  if (firstSource === null || source === null || (firstSource.sessionId === source.sessionId && firstSource.atSeq === source.atSeq)) {
    setError('请选两张不同、已有保存回答的卡片')
    return false
  }
  mergeFirst = null
  if (!setCanvasFocus(null)) {
    // Invalidate any centering already queued by earlier navigation.
    state.canvasFocusRevision++
    state.canvasNeedsCenter = false
  }
  state.selectedCardId = null
  state.inspectorCardId = null
  state.inspectorOpening = false
  state.quickPhraseEditorOpen = false
  state.mode = 'canvas'
  state.error = ''
  const draft = state.draft = { kind: 'merge', text: '', sending: false, anchors: [firstCard.id, card.id],
    mergeSources: [firstSource, source], workspaceId: state.selectedDshWorkspaceId, cwd: state.currentDsh?.cwd ?? state.workspace.cwd }
  draft.mergePosition = draftPlacement(canvasGraphCache.allCards)?.position
  render()
  document.querySelector('.canvas-viewport')?.focus({ preventScroll: true })
  window.setTimeout(focusDraftInput, 0)
  void loadDraftModels(draft, null)
  return true
}

function rememberMergeLinks(sessionId, anchors, position) {
  if (!validMergeAnchors(anchors) || !Number.isFinite(position?.x) || !Number.isFinite(position?.y)) return
  if (mergeLinks.has(sessionId)) mergeLinks.delete(sessionId)
  mergeLinks.set(sessionId, { anchors, position })
  if (mergeLinks.size > 2000) mergeLinks.delete(mergeLinks.keys().next().value)
  persistMergeLinks()
}

function persistMergeLinks() {
  try { localStorage.setItem(MERGE_LINK_KEY, JSON.stringify([...mergeLinks])) } catch { /* Browser storage may be unavailable. */ }
}

function unlinkMergeCard(cardId) {
  const card = canvasGraphCache?.allById.get(cardId)
  if (card === undefined) return
  const thread = mergeThreadForCard(card)
  const merge = mergePresentation(thread)
  if (!merge || merge.detached) return
  // Keep the provenance and resulting layout. This browser preference only
  // removes the visual links, including when restored from the Host later.
  const sessionId = thread.dshSessionId
  const link = mergeLinks.get(sessionId) ?? { anchors: [], position: (canvasGraphCache.allById.get(canvasGraphCache.mergeHeads?.get(thread.id)) ?? card).position }
  mergeLinks.set(sessionId, { ...link, detached: true })
  persistMergeLinks()
  invalidateCanvasGraph()
  render()
}

function draftSourceIsHidden(threadId, anchorId, atSeq) {
  if (state.workspace === null || !state.hiddenBranchRoots?.size) return false
  const cards = conversationCards(visibleThreads(state.workspace.threads))
  const threadCards = cards.filter(card => card.dshThreadId === threadId)
  const source = anchorId === undefined
    ? (Number.isInteger(atSeq) ? threadCards.find(card => card.turnMessages?.some(message => message.sourceSeq === atSeq)) : undefined) ?? threadCards.at(-1)
    : threadCards.find(card => card.id === anchorId)
  return source !== undefined && hiddenBranchCardIds(cards).has(source.id)
}

function openContinue(parent, anchorId = undefined, text = '') {
  if (parent.dshSessionId === null) return setError('该节点没有关联的 DSH 会话')
  if (anchorId === undefined && state.mode === 'canvas'
    && canvasGraphCache?.allById.get(state.inspectorCardId)?.dshThreadId === parent.id) anchorId = state.inspectorCardId
  if (draftSourceIsHidden(parent.id, anchorId)) return setError('这条分支已从地图隐藏，请在 DSH 原生对话中继续')
  if (state.draft !== null) return setError('请先完成或取消正在编辑的草稿')
  if (typeof mergeFirst !== 'undefined') mergeFirst = null
  state.activeId = parent.id
  state.quickPhraseEditorOpen = false
  const draft = state.draft = { kind: 'continue', parentId: parent.id, anchorId, text, sending: false }
  state.mode = 'canvas'
  render()
  window.setTimeout(focusDraftInput, 0)
  void loadDraftModels(draft, parent.dshSessionId)
}

function openBranch(parent, atSeq = undefined, anchorId = undefined) {
  if (parent.dshSessionId === null) return setError('该节点没有关联的 DSH 会话')
  if (draftSourceIsHidden(parent.id, anchorId, atSeq)) return setError('这条分支已从地图隐藏，请在 DSH 原生对话中操作')
  if (state.draft !== null) return setError('请先完成或取消正在编辑的草稿')
  state.activeId = parent.id
  state.quickPhraseEditorOpen = false
  const draft = state.draft = { kind: 'branch', parentId: parent.id, atSeq, anchorId, text: '', sending: false }
  state.mode = 'canvas'
  render()
  window.setTimeout(focusDraftInput, 0)
  void loadDraftModels(draft, parent.dshSessionId)
}

async function sendMessage(thread, text) {
  if (thread.dshSessionId === null) throw new Error('该节点没有关联的 DSH 会话')
  if (state.pendingReplies.has(thread.dshSessionId)) throw new Error('该会话正在回复，请稍后再发送')
  state.pendingReplies.set(thread.dshSessionId, { text, at: Date.now() })
  invalidateCanvasGraph()
  state.error = ''
  render()
  try {
    await dshRpc('synapse:send-message', { sessionId: thread.dshSessionId, text })
    void loadThreadHistory(thread)
  } catch (error) {
    state.pendingReplies.delete(thread.dshSessionId)
    invalidateCanvasGraph()
    render()
    throw error
  }
}

async function submitDraft() {
  const draft = state.draft
  const text = draft?.text.trim()
  if (draft === null || draft.sending || !text) return
  const workspace = state.workspace
  const readerCardId = inspectorFollowupDraft()?.anchorId
  const branch = draft.kind === 'branch'
  const merging = draft.kind === 'merge'
  draft.sending = true
  draft.sendError = ''
  state.error = ''
  render()
  let sessionId, thread, sentAt
  try {
    const operationId = draft.operationId ??= crypto.randomUUID()
    if (draft.kind === 'new' || merging) {
      if (merging && draft.createdSession === undefined) await dshRpc('synapse:check-merge', { mergeSources: draft.mergeSources })
      draft.createdSession ??= await dshRpc('synapse:create-session', { workspaceId: draft.workspaceId, cwd: draft.cwd, operationId,
        ...(merging ? { merge: true } : {}) })
      sessionId = draft.createdSession.id
    } else {
      const parent = workspace?.threads.find(thread => thread.id === draft.parentId)
      if (parent === undefined) throw new Error('来源会话不存在')
      if (branch) {
        // A preparation failure happens after DSH has already created the child.
        // Keep both the child and its map metadata for the next send attempt.
        if (draft.forkedSession === undefined) {
          draft.forkPosition = draft.branchPreview?.position ?? draftPlacement(conversationCards(workspace.threads, draft))?.position
          draft.forkedSession = await dshRpc('synapse:fork-session', { sessionId: parent.dshSessionId, atSeq: draft.atSeq, operationId })
          if (draft.anchorId !== undefined) rememberBranchAnchor(draft.forkedSession.id, draft.anchorId)
        }
        const session = draft.forkedSession
        if (draft.branchThread === undefined) {
          const result = await api(`/synapse/api/threads/${parent.id}/branch`, { method: 'POST', body: JSON.stringify({ title: text.slice(0, 42), dshSessionId: session.id, dshSessionTitle: session.title, position: draft.forkPosition }) })
          draft.branchThread = result.thread
        }
        thread = draft.branchThread
        sessionId = session.id
      } else {
        thread = parent
        sessionId = parent.dshSessionId
      }
    }
    if (state.pendingReplies.has(sessionId)) throw new Error('该会话正在回复，请稍后再发送')
    sentAt = Date.now()
    await dshRpc('synapse:send-message', { sessionId, text, operationId,
      ...(draft.modelSelection === undefined ? {} : { modelSelection: draft.modelSelection }),
      ...(branch ? { prepareFork: true } : {}),
      ...(merging ? { mergeSources: draft.mergeSources } : {}),
    })
    if (merging) {
      rememberMergeLinks(sessionId, draft.anchors, draft.mergePosition)
      const preview = acceptedMergePreview = { sessionId, workspaceId: workspace.id, position: draft.mergePosition, text }
      // Keep the spot visible across the brief gap before projection arrives.
      // This has no editor, cannot send again, and does not outlive the gap.
      window.setTimeout(() => {
        if (acceptedMergePreview !== preview) return
        acceptedMergePreview = null
        syncCanvasDraft()
      }, 4000)
      invalidateCanvasGraph()
    }
  } catch (error) {
    draft.sending = false
    draft.sendError = error instanceof Error ? error.message : String(error)
    render()
    return
  }
  state.draft = null
  state.quickPhraseEditorOpen = false
  if (branch && state.workspace?.id === workspace.id) {
    const existing = state.workspace.threads.find(item => item.id === thread.id || item.dshSessionId === sessionId)
    if (existing === undefined) state.workspace.threads.push(thread)
    else thread = existing
    state.activeId = thread.id
  }
  if (thread !== undefined) {
    state.pendingReplies.set(sessionId, { text, at: sentAt })
    invalidateCanvasGraph()
    void loadThreadHistory(thread)
  }
  render()
  if (readerCardId !== undefined) focusInspectorFollowup(readerCardId)
  if (branch || merging) void refreshProjection().catch(setError)
  else if (draft.kind === 'new') window.setTimeout(() => { void refreshProjection().catch(() => {}) }, 150)
}

function threadsById() { return new Map((state.workspace?.threads ?? []).map(thread => [thread.id, thread])) }

/**
 * A session archived in DSH must not keep drawing cards here: the canvas and
 * the sidebar both read this filtered list (issue #21 / #19). Threads without a
 * DSH session (canvas-only notes) are never hidden by DSH's state.
 */
function visibleThreads(threads) {
  if (state.archivedSessionIds.size === 0) return threads
  return threads.filter(thread => thread.dshSessionId === null || !state.archivedSessionIds.has(thread.dshSessionId))
}
function persistedMessagesFor(thread) { return state.historyBySession.get(thread.dshSessionId) ?? thread.messages ?? [] }

function pendingUserIndex(messages, pending) {
  // The stored copy may be a preview, so match by full length and by the
  // preview prefix instead of by exact text equality.
  return messages.findLastIndex(message => message.kind === 'user'
    && new Date(message.at).getTime() >= pending.at - 2_000
    && (message.text === pending.text
      || (typeof message.text === 'string' && pending.text.startsWith(message.text.replace(/…$/, '')))))
}

function settlePendingReply(thread, messages) {
  const pending = state.pendingReplies.get(thread.dshSessionId)
  if (pending === undefined) return false
  const userIndex = pendingUserIndex(messages, pending)
  if (userIndex === -1 || !messages.slice(userIndex + 1).some(message => message.kind === 'error' || message.kind === 'assistant' && message.text?.trim())) return false
  state.pendingReplies.delete(thread.dshSessionId)
  return true
}

function messagesFor(thread, hydrate = true) {
  // Old rows without provenance are repaired against the original log.
  const stored = persistedMessagesFor(thread).filter(message => !(message.kind === 'user' && typeof message.sourceKind === 'string' && message.sourceKind !== 'user'))
  // Swap in hydrated bodies where present: the stored text is only a preview.
  const messages = hydrate ? stored.map(message => hydratedMessage(thread, message)) : stored
  const pending = state.pendingReplies.get(thread.dshSessionId)
  if (pending === undefined) return messages
  if (settlePendingReply(thread, messages)) {
    state.liveReplies.delete(thread.dshSessionId)
    return messages
  }
  const liveReply = state.liveReplies.get(thread.dshSessionId)
  const liveAssistant = liveReply?.running ? { kind: 'assistant', text: liveReply.text, pending: true, at: new Date().toISOString() } : { kind: 'assistant', text: '', pending: true, at: new Date().toISOString() }
  const userIndex = pendingUserIndex(messages, pending)
  if (userIndex !== -1) return [...messages, liveAssistant]
  return [...messages, { kind: 'user', text: pending.text, pending: true, at: new Date(pending.at).toISOString() }, liveAssistant]
}

function latestMessage(thread, kind) { return hydratedMessage(thread, [...messagesFor(thread, false)].reverse().find(message => message.kind === kind && (kind !== 'assistant' || message.text?.trim()))) }
function questionFor(thread) { return latestMessage(thread, 'user')?.text ?? thread.dshSessionTitle ?? '等待用户提问' }
function answerFor(thread) { return latestMessage(thread, 'assistant') ?? null }

function inlineMarkdown(text) {
  return escapeHtml(text)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/~~([^~]+)~~/g, '<s>$1</s>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
}

const tableCells = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())

const isTableDelimiter = line => {
  const cells = tableCells(line)
  return cells.length > 0 && cells.every(cell => /^:?-+:?$/.test(cell))
}

function markdownBlock(text) {
  const lines = text.split('\n')
  const output = []
  for (let index = 0; index < lines.length;) {
    const line = lines[index]
    if (line.trim() === '') { index++; continue }
    const heading = /^(#{1,3})\s+(.+)$/.exec(line)
    if (heading !== null) {
      const level = heading[1].length
      output.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`)
      index++
      continue
    }
    const unordered = /^[-*+]\s+(.+)$/.exec(line)
    const ordered = /^\d+[.)]\s+(.+)$/.exec(line)
    if (unordered !== null || ordered !== null) {
      const matcher = unordered === null ? /^\d+[.)]\s+(.+)$/ : /^[-*+]\s+(.+)$/
      const items = []
      while (index < lines.length) {
        const item = matcher.exec(lines[index])
        if (item === null) break
        items.push(`<li>${inlineMarkdown(item[1])}</li>`)
        index++
      }
      output.push(`<${unordered === null ? 'ol' : 'ul'}>${items.join('')}</${unordered === null ? 'ol' : 'ul'}>`)
      continue
    }
    // GFM table: a leading-pipe header row followed by a |-delimiter row,
    // then any number of leading-pipe body rows.
    if (/^\s*\|/.test(line) && index + 1 < lines.length && isTableDelimiter(lines[index + 1])) {
      const header = line
      const body = []
      index += 2
      while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index])) {
        body.push(lines[index])
        index++
      }
      output.push(`<table><thead><tr>${tableCells(header).map(cell => `<th>${inlineMarkdown(cell)}</th>`).join('')}</tr></thead><tbody>${body.map(row => `<tr>${tableCells(row).map(cell => `<td>${inlineMarkdown(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`)
      continue
    }
    const paragraph = []
    while (index < lines.length && lines[index].trim() !== '' && !/^(#{1,3})\s+/.test(lines[index]) && !/^[-*+]\s+/.test(lines[index]) && !/^\d+[.)]\s+/.test(lines[index])) paragraph.push(lines[index++])
    // A marker-only line such as PowerShell's "+ " diagnostic is neither a
    // list item nor paragraph content under the rules above. Consume it so
    // the parser always makes progress.
    if (paragraph.length === 0) paragraph.push(lines[index++])
    output.push(`<p>${paragraph.map(inlineMarkdown).join('<br>')}</p>`)
  }
  return output.join('')
}

// Markdown parsing is pure CPU and repeats for every card on every canvas
// rebuild; cache the rendered HTML by input text so stable answers are never
// re-parsed. Count the input key and HTML, not just the number of entries.
const MARKDOWN_CACHE_LIMIT = SynapseCache.LIMITS.markdownEntries
const markdownCache = new SynapseCache.ByteLru(SynapseCache.LIMITS.markdownBytes, MARKDOWN_CACHE_LIMIT)
function renderMarkdown(text, cache = true) {
  const key = String(text)
  const cached = cache ? markdownCache.get(key) : undefined
  if (cached !== undefined) return cached
  const parts = key.split(/```/)
  const rendered = parts.map((part, index) => index % 2 === 1
    ? `<pre><code>${escapeHtml(part.replace(/^\w*\n/, ''))}</code></pre>`
    : markdownBlock(part)).join('')
  const bytes = SynapseCache.textBytes(key) + SynapseCache.textBytes(rendered) + 128
  if (cache && bytes <= SynapseCache.LIMITS.markdownEntryBytes) markdownCache.set(key, rendered, SynapseCache.textBytes(rendered))
  return rendered
}

function overlapsCard(position, other) {
  return position.x < other.x + CARD_WIDTH && position.x + CARD_WIDTH > other.x
    && position.y < other.y + CARD_HEIGHT && position.y + CARD_HEIGHT > other.y
}

function firstAvailableCardPosition(position, occupied) {
  const candidate = { x: Math.round(position.x), y: Math.max(82, Math.round(position.y)) }
  while (true) {
    const collisions = occupied.filter(other => overlapsCard(candidate, other))
    if (collisions.length === 0) return candidate
    candidate.y = Math.max(...collisions.map(other => other.y + CARD_HEIGHT + CARD_GAP_Y))
  }
}

function connectorCardWidth() {
  return typeof window !== 'undefined' && window.matchMedia?.('(max-width: 560px)').matches ? 280 : CARD_WIDTH
}

function connectorPath(fromPosition, toPosition, mergePort) {
  const fromX = fromPosition.x + connectorCardWidth()
  const fromY = fromPosition.y + CARD_HEIGHT / 2
  const toX = toPosition.x
  const toY = toPosition.y + CARD_HEIGHT / 2 + (mergePort ?? 0)
  if (mergePort !== undefined && toX - fromX >= 36 && toPosition.y >= fromPosition.y + CARD_HEIGHT + CARD_GAP_Y / 2) {
    // Leave below the source and cross in its row gap. A curve straight from
    // its right edge would pass behind later turns on the same source row.
    const startX = fromX - 24
    const startY = fromPosition.y + CARD_HEIGHT
    const gapY = startY + CARD_GAP_Y / 2 - (mergePort > 0 ? 5 : 0)
    const approachX = toX - 23
    return `M ${startX} ${startY} C ${startX} ${gapY}, ${fromX} ${gapY}, ${fromX + 12} ${gapY} L ${approachX} ${gapY} C ${approachX + 15} ${gapY}, ${approachX} ${toY}, ${toX} ${toY}`
  }
  const bend = mergePort !== undefined && toX >= fromX
    ? Math.min(110, (toX - fromX) * .4)
    : Math.min(110, Math.max(36, Math.abs(toX - fromX) * .2))
  return `M ${fromX} ${fromY} C ${fromX + bend} ${fromY}, ${toX - bend} ${toY}, ${toX} ${toY}`
}

function connectorPathFromElements(fromCard, toCard) {
  const fromX = Number.parseFloat(fromCard.style.left) + (fromCard.offsetWidth || connectorCardWidth())
  const fromY = Number.parseFloat(fromCard.style.top) + CARD_HEIGHT / 2
  const toX = Number.parseFloat(toCard.style.left)
  const toY = Number.parseFloat(toCard.style.top) + CARD_HEIGHT / 2
  if (![fromX, fromY, toX, toY].every(Number.isFinite)) return null
  const bend = Math.min(110, Math.max(36, Math.abs(toX - fromX) * .2))
  return `M ${fromX} ${fromY} C ${fromX + bend} ${fromY}, ${toX - bend} ${toY}, ${toX} ${toY}`
}

function selectorValue(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

// Connector paths are rebuilt together with the canvas DOM; cache the mapping
// from card id to its incident paths so dragging never scans the whole SVG.
let connectorPathsByCard = new Map()
function cacheCardConnectors() {
  connectorPathsByCard = new Map()
  const viewport = document.querySelector('.canvas-viewport')
  if (!(viewport instanceof HTMLElement)) return
  for (const path of viewport.querySelectorAll('.connectors path[data-from]')) {
    const fromId = path.getAttribute('data-from')
    const toId = path.getAttribute('data-to')
    if (fromId === null || toId === null) continue
    for (const id of [fromId, toId]) {
      const paths = connectorPathsByCard.get(id)
      if (paths === undefined) connectorPathsByCard.set(id, new Set([path]))
      else paths.add(path)
    }
  }
}

function refreshCardConnectors(cardId) {
  const paths = connectorPathsByCard.get(cardId)
  if (paths === undefined || paths.size === 0) return
  const byId = state.canvasCardsById
  if (byId === undefined) return
  for (const path of paths) {
    const fromId = path.getAttribute('data-from')
    const toId = path.getAttribute('data-to')
    if (fromId === null || toId === null) continue
    const port = path.getAttribute('data-merge-port')
    const fromCard = byId.get(fromId)
    const toPosition = toId === 'draft' && port !== null ? state.draft?.mergePosition : byId.get(toId)?.position
    if (fromCard === undefined || toPosition === undefined) continue
    // Data-driven endpoints: the counterpart card may be unmounted (outside
    // the viewport) but its position is still authoritative.
    path.setAttribute('d', connectorPath(fromCard.position, toPosition, port === null ? undefined : Number(port)))
  }
}

function initialCanvasCamera(cards) {
  const draft = state.draft?.kind === 'new' ? { id: 'draft:new', position: { x: 86, y: 82 } } : draftPlacement(cards)
  // Focus the active conversation's latest turn, not its first: after many
  // rounds the canvas should open where work is happening, at the newest card.
  const activeCards = state.activeId === null || state.activeId === undefined ? [] : cards.filter(card => card.dshThreadId === state.activeId)
  const active = activeCards.at(-1)
  const focus = draft ?? active ?? cards[0]
  const position = focus?.position
  if (position === undefined) return { x: 0, y: 0 }
  return { x: CAMERA_INSET_X - position.x * state.zoom, y: CAMERA_INSET_Y - position.y * state.zoom }
}

// Fit one horizontal row as a unit. A pin touching any of its columns moves
// every unpinned turn in the row by the same amount. Query card-size slices:
// a very long session can exceed the spatial index's maximum query area.
function fitConversationLane(occupied, xs, top) {
  let y = Math.max(82, Math.round(top))
  while (true) {
    let below = y
    for (const x of xs) {
      const bounds = { left: x, right: x + CARD_WIDTH, top: y - CARD_GAP_Y, bottom: y + CARD_HEIGHT + CARD_GAP_Y }
      for (const { position } of occupied.query(bounds)) {
        if (position.x < bounds.right && position.x + CARD_WIDTH > x
          && position.y < bounds.bottom && position.y + CARD_HEIGHT > bounds.top) {
          below = Math.max(below, Math.ceil(position.y + CARD_HEIGHT + CARD_GAP_Y))
        }
      }
    }
    if (below === y) return y
    y = below
  }
}

function mergePresentation(thread) {
  if (typeof thread?.dshSessionId !== 'string') return null
  const sources = thread.mergeSources
  const exactPair = Array.isArray(sources) && sources.length === 2
    && sources.every(source => typeof source?.sessionId === 'string' && source.sessionId !== '' && source.sessionId !== thread.dshSessionId
      && Number.isSafeInteger(source.atSeq) && source.atSeq >= 0)
    && (sources[0].sessionId !== sources[1].sessionId || sources[0].atSeq !== sources[1].atSeq)
  const local = typeof mergeLinks === 'undefined' ? undefined : mergeLinks.get(thread.dshSessionId)
  if (!exactPair && !local) return null
  return { sources: exactPair ? sources : undefined, anchors: local?.anchors,
    position: local?.position, detached: local?.detached === true || local?.anchors?.length === 0 }
}

function mergeLaneOrigin(parents, fallback) {
  const positions = parents.map(card => card.position)
    .filter(({ x, y }) => Math.abs(x) < Number.MAX_SAFE_INTEGER / 2 && Math.abs(y) < Number.MAX_SAFE_INTEGER / 2)
  if (positions.length === 0) return fallback
  const sameRow = positions.length === 2 && Math.abs(positions[0].y - positions[1].y) < CARD_GAP_Y
  // For two turns on one row, keep the merge off the normal follow-up path.
  const y = sameRow ? Math.max(positions[0].y, positions[1].y) + CARD_HEIGHT + CARD_GAP_Y
    : positions.reduce((sum, position) => sum + position.y, 0) / positions.length
  return { x: Math.max(...positions.map(position => position.x)) + 365, y }
}

function layoutConversationGraph(cards, threads, draft) {
  const occupied = new SynapseCache.RegionIndex(1024, CARD_WIDTH, CARD_HEIGHT)
  const byId = new Map(cards.map(card => [card.id, card]))
  const groups = new Map(threads.map(thread => [thread.id, { thread, turns: [], children: [] }]))
  for (const card of cards) {
    groups.get(card.dshThreadId).turns.push(card)
    if (card.positionLocked) occupied.set(card)
  }
  if (draft?.kind === 'branch') {
    draft.branchPreview = null
    const turns = groups.get(draft.parentId)?.turns ?? []
    const anchor = draft.anchorId === undefined
      ? (Number.isSafeInteger(draft.atSeq) ? turns.findLast(card => card.sourceSeq <= draft.atSeq) : turns.at(-1))
      : byId.get(draft.anchorId)
    if (anchor && anchor.dshThreadId === draft.parentId) {
      // Reserve the draft as the last sibling, exactly as a newly persisted
      // fork will be placed. Do not add it to the actual conversation graph.
      const thread = { id: Symbol('draft branch') }
      const card = { id: 'draft:branch', parentId: anchor.id }
      groups.set(thread.id, { thread, turns: [card], children: [], preview: true })
    }
  }
  // Index only the exact persisted answer seqs this graph needs. An answer
  // appended later to a source turn must not change that turn's provenance.
  const lanes = [...groups.values()].filter(group => group.turns.length > 0)
  const merges = []
  const sourceCards = new Map()
  for (const lane of lanes) {
    lane.merge = mergePresentation(lane.thread)
    if (!lane.merge) continue
    merges.push(lane)
    for (const { sessionId, atSeq } of lane.merge.sources ?? []) {
      if (!sourceCards.has(sessionId)) sourceCards.set(sessionId, new Map())
      sourceCards.get(sessionId).set(atSeq, undefined)
    }
  }
  if (sourceCards.size > 0) for (const card of cards) {
    const wanted = sourceCards.get(card.dshSessionId)
    if (!wanted) continue
    for (const message of card.turnMessages ?? []) {
      if (message.kind === 'assistant' && !message.pending && wanted.has(message.sourceSeq)) wanted.set(message.sourceSeq, card)
    }
  }

  // Ordinary fork layout stays in saved workspace order. A merge is its own
  // family, not the child of either source, and doesn't reserve ordinary rows.
  const roots = []
  for (const lane of lanes) {
    const head = lane.turns[0]
    if (lane.merge) {
      const { sources, anchors, detached } = lane.merge
      const parents = sources ? sources.map(({ sessionId, atSeq }) => sourceCards.get(sessionId)?.get(atSeq))
        : anchors?.map(id => byId.get(id)) ?? []
      lane.mergeParents = [...new Set(parents.filter(card => card && card.dshThreadId !== lane.thread.id))]
      head.merge = { sourceIds: lane.mergeParents.map(card => card.id), detached }
      continue
    }
    lane.anchor = byId.get(head.parentId ?? head.hideParentId)
    const parent = groups.get(lane.anchor?.dshThreadId)
    if (parent && parent !== lane) parent.children.push(lane)
    else roots.push(lane)
  }
  for (const merge of merges) {
    const stack = [merge]
    while (stack.length > 0) {
      const lane = stack.pop()
      lane.mergeFamily = merge
      for (const child of lane.children) stack.push(child)
    }
  }

  const placed = new Set()
  const pitch = CARD_HEIGHT + CARD_GAP_Y
  let nextRootTop = 82
  const placeFamily = (root, origin) => {
    let nextFamilyTop = nextRootTop
    const stack = [root]
    while (stack.length > 0) {
      const lane = stack.pop()
      if (placed.has(lane)) continue // Bad imported fork lineage may contain cycles.
      const anchor = lane === root ? undefined : lane.anchor
      const locatedAnchor = anchor?.positionLocked && Math.abs(anchor.position.x) < Number.MAX_SAFE_INTEGER / 2 ? anchor.position : anchor?.naturalPosition
      const x = Math.round(locatedAnchor ? locatedAnchor.x + 365 : origin?.x ?? 86)
      const anchorFloor = anchor?.positionLocked && Math.abs(anchor.position.y) < Number.MAX_SAFE_INTEGER / 2
        ? anchor.position.y + pitch : nextFamilyTop
      const top = lane === root && origin ? origin.y : Math.max(nextFamilyTop, anchorFloor)
      const unlockedXs = lane.turns.flatMap((card, index) => card.positionLocked ? [] : [x + index * 365])
      const y = fitConversationLane(occupied, unlockedXs, top)
      for (const [index, card] of lane.turns.entries()) {
        card.naturalPosition = { x: x + index * 365, y }
        if (!card.positionLocked) {
          card.position = card.naturalPosition
          occupied.set(card)
        }
      }
      if (lane.preview) draft.branchPreview = { anchorId: anchor.id, position: lane.turns[0].position }
      nextFamilyTop = y + pitch
      if (lane === root && !root.merge && unlockedXs.length > 0) nextRootTop = nextFamilyTop
      placed.add(lane)
      for (let index = lane.children.length - 1; index >= 0; index--) stack.push(lane.children[index])
    }
  }
  for (const root of [...roots, ...lanes]) if (!root.mergeFamily && !placed.has(root)) placeFamily(root)

  // Stable creation order, with each dependency settled first even when an
  // import orders a chain/diamond backwards. Use an iterative DFS for depth.
  merges.sort((a, b) => (a.thread.createdAt ?? '').localeCompare(b.thread.createdAt ?? ''))
  const visiting = new Set()
  for (const root of merges) {
    const stack = [{ lane: root, ready: false }]
    while (stack.length > 0) {
      const { lane, ready } = stack.pop()
      if (placed.has(lane)) continue
      if (ready) {
        visiting.delete(lane)
        const parents = lane.mergeParents.filter(card => card.positionLocked || placed.has(groups.get(card.dshThreadId)))
        const origin = mergeLaneOrigin(parents, lane.merge.position) ?? { x: 86, y: nextRootTop }
        placeFamily(lane, origin)
      } else if (!visiting.has(lane)) {
        visiting.add(lane)
        stack.push({ lane, ready: true })
        for (let index = lane.mergeParents.length - 1; index >= 0; index--) {
          const dependency = groups.get(lane.mergeParents[index].dshThreadId)?.mergeFamily
          if (dependency && !placed.has(dependency) && !visiting.has(dependency)) stack.push({ lane: dependency, ready: false })
        }
      }
    }
  }
  if (draft?.kind === 'merge' && !draft.sending) {
    const parents = draft.anchors.map(id => byId.get(id)).filter(Boolean)
    if (parents.length === 2) {
      const origin = mergeLaneOrigin(parents, draft.mergePosition) ?? { x: 86, y: nextRootTop }
      const x = Math.round(origin.x)
      draft.mergePosition = { x, y: fitConversationLane(occupied, [x], origin.y) }
    }
  }
  return cards
}

function conversationCards(threads, draft = null) {
  const cards = []
  const cardsByThread = new Map()
  const threadIndex = new Map(threads.map(thread => [thread.id, thread]))
  for (const thread of threads) {
    // Retained graph cards contain previews only. Hydrate an ephemeral card
    // for rendering, so cache eviction really releases body references.
    const messages = messagesFor(thread, false)
    const turns = []
    for (let messageIndex = 0; messageIndex < messages.length; messageIndex++) {
      const question = messages[messageIndex]
      if (question.kind !== 'user') continue
      const replies = []
      const errors = []
      const turnMessages = [question]
      let processCount = 0
      for (let replyIndex = messageIndex + 1; replyIndex < messages.length; replyIndex++) {
        const reply = messages[replyIndex]
        if (reply.kind === 'user') break
        turnMessages.push(reply)
        if (reply.kind === 'assistant') replies.push(reply)
        if (reply.kind === 'error') errors.push(reply)
        if (Array.isArray(reply.process)) processCount += reply.process.length
        else if (reply.kind === 'tool') processCount += 1
      }
      const answer = replies.findLast(reply => reply.text?.trim()) ?? null
      const error = errors.at(-1) ?? null
      const turnIndex = turns.length
      const id = `${thread.id}:turn:${question.sourceSeq ?? messageIndex}`
      const previous = turns.at(-1)
      const positionKey = `${thread.id}:turn-index:${turnIndex}`
      const naturalPosition = previous === undefined ? { x: 86, y: 82 } : { x: previous.naturalPosition.x + 365, y: previous.naturalPosition.y }
      const savedPosition = state.cardPositions?.get(id) ?? state.cardPositions?.get(positionKey)
      const positionLocked = savedPosition !== undefined
      const position = positionLocked ? savedPosition : naturalPosition
      turns.push({
        id,
        positionKey,
        dshThreadId: thread.id,
        dshSessionId: thread.dshSessionId,
        sourceParentId: thread.parentId,
        parentId: null,
        sourceSeq: question.sourceSeq,
        turnIndex,
        naturalPosition,
        position,
        positionLocked,
        question: question.text,
        questionMessage: question,
        turnMessages,
        answer,
        error,
        processCount,
      })
    }
    const liveReply = state.liveReplies.get(thread.dshSessionId)
    const latestTurn = turns.at(-1)
    if (liveReply?.running && latestTurn !== undefined && (latestTurn.answer === null || latestTurn.answer.pending === true)) latestTurn.answer = { kind: 'assistant', text: liveReply.text, pending: true, at: new Date().toISOString() }
    if (turns.length === 0) {
      // A DSH session containing only execution/context has no user turn.
      if (typeof thread.dshSessionId === 'string') {
        cardsByThread.set(thread.id, turns)
        continue
      }
      const id = `${thread.id}:turn:empty`
      const positionKey = `${thread.id}:turn-index:0`
      const naturalPosition = { x: 86, y: 82 }
      const savedPosition = state.cardPositions?.get(id) ?? state.cardPositions?.get(positionKey)
      const positionLocked = savedPosition !== undefined
      turns.push({
      id,
      positionKey,
      dshThreadId: thread.id,
      sourceParentId: thread.parentId,
      parentId: null,
      sourceSeq: undefined,
      turnIndex: 0,
      naturalPosition,
      position: positionLocked ? savedPosition : naturalPosition,
      positionLocked,
      question: thread.dshSessionTitle ?? thread.title,
      answer: null,
      error: null,
      processCount: 0,
      })
    }
    turns.at(-1).canContinue = true
    cardsByThread.set(thread.id, turns)
    cards.push(...turns)
  }
  // A fork can pass through a session that has inherited history but no cards.
  // Preserve that lineage for hiding without changing the map's layout.
  const inheritedTurnThroughEmptyThreads = (threadId, seedLength) => {
    const seen = new Set()
    while (threadId != null && !seen.has(threadId) && Number.isSafeInteger(seedLength)) {
      seen.add(threadId)
      const turns = cardsByThread.get(threadId)
      if (turns === undefined) return undefined
      if (turns.length > 0) return turns.findLast(card => Number.isInteger(card.sourceSeq) && card.sourceSeq < seedLength)
      const thread = threadIndex.get(threadId)
      if (!Number.isSafeInteger(thread.sourceSeedLength)) return undefined
      seedLength = Math.min(seedLength, thread.sourceSeedLength)
      threadId = thread.parentId
    }
  }
  const cardsById = new Map(cards.map(card => [card.id, card]))
  for (const card of cards) {
    const siblings = cardsByThread.get(card.dshThreadId)
    if (card.turnIndex > 0) card.parentId = siblings[card.turnIndex - 1].id
    else {
      const parentCards = cardsByThread.get(card.sourceParentId)
      const sourceThread = threadIndex.get(card.dshThreadId)
      const firstChildQuestion = siblings?.[0]
      const seedLength = sourceThread?.sourceSeedLength ?? firstChildQuestion?.sourceSeq
      // A fork inherits every parent event before DSH's durable seed boundary.
      // The latest parent question below that boundary is the exact Turn where
      // this child was born. Canvas coordinates never participate in lineage.
      const inheritedTurn = Number.isSafeInteger(seedLength)
        ? parentCards?.filter(candidate => Number.isInteger(candidate.sourceSeq) && candidate.sourceSeq < seedLength).at(-1)
        : undefined
      const saved = cardsById.get(state.branchAnchors.get(sourceThread?.dshSessionId) ?? state.branchAnchors.get(card.dshThreadId))
      const savedParent = saved && saved.dshThreadId !== card.dshThreadId
        && (card.sourceParentId == null || saved.dshThreadId === card.sourceParentId) ? saved : null
      card.parentId = savedParent?.id ?? inheritedTurn?.id ?? null
      if (card.parentId === null && parentCards?.length === 0) {
        card.hideParentId = inheritedTurnThroughEmptyThreads(card.sourceParentId, seedLength)?.id
      }
    }
  }
  return layoutConversationGraph(cards, threads, draft)
}

function conversationThreadScope(threads, rootId) {
  if (rootId === null || rootId === undefined) return null
  const children = new Map()
  for (const thread of threads) {
    if (!children.has(thread.parentId)) children.set(thread.parentId, [])
    children.get(thread.parentId).push(thread.id)
  }
  // Thread lineage also covers forks whose intermediate session has no turns.
  // Iteration and the visited set handle deep trees and malformed cycles.
  const ids = new Set()
  const pending = threads.some(thread => thread.id === rootId) ? [rootId] : []
  while (pending.length > 0) {
    const id = pending.pop()
    if (ids.has(id)) continue
    ids.add(id)
    for (const childId of children.get(id) ?? []) if (!ids.has(childId)) pending.push(childId)
  }
  return ids
}

function scopedConversationCards(cards, threads, rootId = state.focusedThreadId) {
  const ids = conversationThreadScope(threads, rootId)
  return ids === null ? cards : cards.filter(card => ids.has(card.dshThreadId))
}

function hiddenBranchCardIds(cards, rootIds = state.hiddenBranchRoots) {
  const hidden = new Set()
  if (!rootIds?.size) return hidden
  const children = new Map()
  for (const card of cards) {
    const parentId = card.parentId ?? card.hideParentId
    if (parentId === undefined) continue
    if (!children.has(parentId)) children.set(parentId, [])
    children.get(parentId).push(card.id)
  }
  const pending = cards.filter(card => rootIds.has(card.id)).map(card => card.id)
  while (pending.length > 0) {
    const id = pending.pop()
    if (hidden.has(id)) continue
    hidden.add(id)
    for (const child of children.get(id) ?? []) pending.push(child)
  }
  return hidden
}

function conversationGraphView(cards, collapsedCardIds = state.collapsedCardIds) {
  const cardIds = new Set(cards.map(card => card.id))
  const childrenByParent = new Map()
  for (const card of cards) {
    if (card.parentId === null || !cardIds.has(card.parentId)) continue
    const children = childrenByParent.get(card.parentId) ?? []
    children.push(card.id)
    childrenByParent.set(card.parentId, children)
  }

  const hiddenIds = new Set()
  const cyclicCollapsedIds = new Set()
  for (const rootId of collapsedCardIds) {
    if (!cardIds.has(rootId)) continue
    const visited = new Set([rootId])
    const pending = [rootId]
    while (pending.length > 0) {
      for (const childId of childrenByParent.get(pending.pop()) ?? []) {
        if (childId === rootId) cyclicCollapsedIds.add(rootId)
        if (visited.has(childId)) continue
        visited.add(childId)
        hiddenIds.add(childId)
        pending.push(childId)
      }
    }
  }

  // A collapsed child still belongs to its ancestor's hidden subtree.
  // Only actual parent cycles need an exception to keep their controls usable.
  for (const rootId of cyclicCollapsedIds) hiddenIds.delete(rootId)

  // Post-order accumulation: each card's descendant count is 1 + the sum of
  // its children's subtree sizes, so the whole graph is O(n) instead of a BFS
  // from every card (O(n²) on deep chains). Malformed parent cycles are
  // detected through the DFS path: every member of a cycle reaches every other
  // member plus the union of their off-cycle subtrees, so when the cycle entry
  // pops last, all members are settled to (cycleSize - 1) + off-cycle total,
  // which matches the per-card BFS' unique-descendant count.
  const descendantCounts = new Map()
  const inStack = new Set()
  for (const card of cards) {
    if (descendantCounts.has(card.id)) continue
    const stack = [{ id: card.id, children: childrenByParent.get(card.id) ?? [], index: 0 }]
    const path = [card.id]
    let cycleEntry = null
    let cycleMembers = null
    let cycleOffCycleTotal = 0
    inStack.add(card.id)
    while (stack.length > 0) {
      const top = stack[stack.length - 1]
      if (top.index < top.children.length) {
        const childId = top.children[top.index++]
        if (descendantCounts.has(childId)) continue
        if (inStack.has(childId)) {
          // Back edge: the nodes from childId up to top.id form a cycle.
          cycleEntry = childId
          cycleMembers = new Set(path.slice(path.indexOf(childId)))
          cycleOffCycleTotal = 0
          continue
        }
        inStack.add(childId)
        path.push(childId)
        stack.push({ id: childId, children: childrenByParent.get(childId) ?? [], index: 0 })
      } else {
        stack.pop()
        path.pop()
        inStack.delete(top.id)
        let count = 0
        for (const childId of top.children) {
          if (cycleMembers !== null && cycleMembers.has(childId)) continue // ring edge; base count added below
          count += 1 + (descendantCounts.get(childId) ?? 0)
        }
        if (cycleMembers !== null && cycleMembers.has(top.id)) cycleOffCycleTotal += count
        if (cycleMembers !== null && top.id === cycleEntry) {
          // All cycle members have popped (the entry pops last in post-order);
          // settle them so ancestors popping next read the final counts.
          const base = cycleMembers.size - 1
          for (const id of cycleMembers) descendantCounts.set(id, base + cycleOffCycleTotal)
          cycleEntry = null
          cycleMembers = null
        } else {
          descendantCounts.set(top.id, count)
        }
      }
    }
  }

  return {
    cards: cards.filter(card => !hiddenIds.has(card.id)),
    childCounts: new Map(cards.map(card => [card.id, childrenByParent.get(card.id)?.length ?? 0])),
    descendantCounts,
  }
}

function revealConversationThread(cards, threadId) {
  const byId = new Map(cards.map(card => [card.id, card]))
  const hidden = hiddenBranchCardIds(cards)
  let changed = false
  for (const target of cards.filter(card => card.dshThreadId === threadId && !hidden.has(card.id))) {
    const visited = new Set([target.id])
    let parentId = target.parentId
    while (parentId !== null && !visited.has(parentId)) {
      visited.add(parentId)
      if (state.collapsedCardIds.delete(parentId)) changed = true
      parentId = byId.get(parentId)?.parentId ?? null
    }
  }
  if (changed) persistCollapsedCards()
}

function canvasConnectors(cards) {
  const index = new Map(cards.map(card => [card.id, card]))
  const links = cards.map(card => {
    const parent = card.parentId === null ? null : index.get(card.parentId)
    if (parent === undefined || parent === null) return ''
    const active = card.dshThreadId === state.activeId && parent.dshThreadId === state.activeId ? ' active-connector' : ''
    return `<path class="${active.trim()}" data-from="${escapeHtml(parent.id)}" data-to="${escapeHtml(card.id)}" d="${connectorPath(parent.position, card.position)}"></path>`
  })
  const placement = draftPlacement(cards)
  if (placement?.parents) links.push(mergeConnectorMarkup(placement.parents, 'draft', placement.position, { highlighted: true, draft: true }))
  else if (placement?.parent) {
    links.push(`<path class="draft-connector" data-from="${escapeHtml(placement.parent.id)}" data-to="draft" d="${connectorPath(placement.parent.position, placement.position)}"></path>`)
  }
  return links.join('')
}

function conversationCard(card, graph, overview = false) {
  if (!overview) card = hydratedCard(card)
  const selected = card.id === state.selectedCardId ? 'selected' : ''
  const awaitingAnswer = card.canContinue === true && state.answerWaitingSessions?.has(card.dshSessionId) === true
  const running = !awaitingAnswer && card.canContinue === true && state.runningSessions?.has(card.dshSessionId) === true
  const activityBadge = awaitingAnswer ? `<button type="button" class="answer-wait-badge card-activity-badge" data-action="open-dsh" data-thread="${escapeHtml(card.dshThreadId)}" title="在 DSH 中作答" aria-label="等待你回答，在 DSH 中作答"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M4 3h8a1.5 1.5 0 0 1 1.5 1.5v5A1.5 1.5 0 0 1 12 11H7l-3.5 2V11H4a1.5 1.5 0 0 1-1.5-1.5v-5A1.5 1.5 0 0 1 4 3Z"/><path d="M5.5 7h5"/></svg>等待你回答</button>`
    : running ? '<span class="card-running-badge card-activity-badge"><svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5"/><path d="M8 5v3l2 1.5"/></svg>运行中</span>' : ''
  const source = card.merge ? '<span class="card-merge-badge">合并会话</span>'
    : `<span>${card.parentId === null ? 'DSH 会话' : card.turnIndex === 0 ? 'DSH 分支' : '追问'}</span>`
  const continueButton = card.canContinue === true
    ? `<button class="graph-continue-button" data-action="open-continue" data-thread="${card.dshThreadId}" data-card="${escapeHtml(card.id)}" aria-label="添加追问" title="添加追问"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9"/></svg></button>`
    : ''
  const childCount = graph.childCounts.get(card.id) ?? 0
  const collapsed = state.collapsedCardIds.has(card.id)
  const foldLabel = collapsed ? '展开后续对话' : '折叠后续对话'
  const foldButton = childCount === 0 || card.canContinue === true ? '' : `<button class="graph-fold-button${collapsed ? ' collapsed' : ''}" data-action="toggle-card-children" data-card="${escapeHtml(card.id)}" aria-expanded="${collapsed ? 'false' : 'true'}" aria-label="${foldLabel}" title="${foldLabel}"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 8h9"/>${collapsed ? '<path d="M8 3.5v9"/>' : ''}</svg></button>`
  const branchButton = childCount === 0 || card.canContinue === true || !Number.isInteger(card.answer?.sourceSeq) ? '' : `<button class="graph-branch-button" data-action="open-branch" data-thread="${card.dshThreadId}" data-card="${escapeHtml(card.id)}" data-seq="${card.answer.sourceSeq}" aria-label="在新对话中分支" title="在新对话中分支"><svg aria-hidden="true" viewBox="0 0 16 16"><path fill-rule="evenodd" clip-rule="evenodd" d="M13.0762 1.37207C14.0846 1.37228 14.9021 2.19077 14.9023 3.19922C14.9022 4.20772 14.0847 5.02518 13.0762 5.02539C12.2967 5.02539 11.6325 4.53691 11.3701 3.84961H4.35547C4.79397 4.26458 5.15861 4.7644 5.41699 5.33496L7.10645 9.06738C7.88526 10.7875 9.55104 11.9228 11.4189 12.0371C11.7085 11.4109 12.3411 10.9756 13.0762 10.9756C14.0843 10.9759 14.9023 11.7936 14.9023 12.8018C14.9023 13.81 14.0843 14.6277 13.0762 14.6279C12.2534 14.6279 11.5574 14.0832 11.3291 13.335C8.9868 13.1879 6.89981 11.7612 5.92285 9.60352L4.23242 5.87109C3.67503 4.64033 2.44878 3.84961 1.09766 3.84961V2.54883C1.10665 2.54883 1.11601 2.54975 1.125 2.5498L11.3701 2.54883C11.6326 1.86151 12.2969 1.37207 13.0762 1.37207ZM13.0762 12.2764C12.7858 12.2764 12.5508 12.5114 12.5508 12.8018C12.5508 13.0921 12.7858 13.3281 13.0762 13.3281C13.3664 13.3279 13.6025 13.092 13.6025 12.8018C13.6025 12.5115 13.3664 12.2766 13.0762 12.2764ZM13.0762 2.67285C12.7855 2.67285 12.55 2.90861 12.5498 3.19922C12.5499 3.48987 12.7855 3.72559 13.0762 3.72559C13.3667 3.72538 13.6024 3.48975 13.6025 3.19922C13.6023 2.90874 13.3666 2.67306 13.0762 2.67285Z" fill="currentColor"/></svg></button>`
  const answerText = String(card.answer?.text ?? '')
  const faceAnswer = overview
    ? `<p class="card-overview-summary">${escapeHtml(answerText.slice(0, 180) || (activityBadge ? '' : card.error === null ? '等待助手回复' : '本轮未完成'))}</p>`
    : card.answer === null ? (!activityBadge && card.error === null ? '<p class="thread-answer-empty">等待助手回复</p>' : '')
      : `${renderMarkdown(answerText.slice(0, MAP_FACE_TEXT), !card.answer.pending)}${answerText.length > MAP_FACE_TEXT ? '<p class="card-face-notice">点击卡片查看完整回答</p>' : ''}${card.answer.pending && !activityBadge ? '<p class="thread-answer-pending">正在回复</p>' : ''}`
  const question = String(card.question ?? '').slice(0, 800)
  return `<article class="thread-card ${selected}${overview ? ' card-overview' : ''}${card.merge ? ' merge-card' : ''}${awaitingAnswer ? ' awaiting-answer' : running ? ' running-card' : ''}" data-card-id="${escapeHtml(card.id)}" data-position-key="${escapeHtml(card.positionKey)}" data-thread="${card.dshThreadId}" style="left:${card.position.x}px;top:${card.position.y}px;--thread-color:#3478f6">
    <button class="node-handle" data-drag-card="${card.id}" aria-label="拖动 ${escapeHtml(question)}" title="拖动卡片"></button>
    ${continueButton}${foldButton}${branchButton}
    <div class="thread-card-head" data-card-drag-title><span class="topic-dot"></span><button class="thread-title" data-action="select-card" data-thread="${card.dshThreadId}" data-card="${escapeHtml(card.id)}" title="单击阅读 · 拖动移动 · 拖到另一张卡，看到「松开以合并」再松手 · 双击查看完整会话：${escapeHtml(question)}">${escapeHtml(question)}</button></div>
    <div class="thread-meta">${source}<span>第 ${card.turnIndex + 1} 轮</span>${activityBadge}${card.error === null ? '' : '<span class="card-error-status">失败</span>'}${card.processCount > 0 ? `<span class="card-process-count">工具 ${card.processCount}</span>` : ''}</div>
    <div class="thread-answer">${faceAnswer}${card.error === null ? '' : `<p class="thread-answer-error">本轮失败：${escapeHtml(String(card.error.text ?? '').slice(0, 300))}</p>`}</div>
    <footer><button data-action="show-thread" data-thread="${card.dshThreadId}" data-card="${escapeHtml(card.id)}" title="查看完整会话" aria-label="查看完整会话"><svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M2 8.5 8 2.5l6 6V13.5a.5.5 0 0 1-.5.5h-11a.5.5 0 0 1-.5-.5Z"/><path d="M6.2 14v-3.6a1.8 1.8 0 0 1 3.6 0V14" /></svg>详情</button><button data-action="open-dsh" data-thread="${card.dshThreadId}" data-seq="${Number.isInteger(card.sourceSeq) ? card.sourceSeq : ''}" title="在 DSH 中打开" aria-label="在 DSH 中打开"><svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3.5H4.5A1.5 1.5 0 0 0 3 5v6.5A1.5 1.5 0 0 0 4.5 13H11a1.5 1.5 0 0 0 1.5-1.5V9"/><path d="M9.5 3.5h3v3M12.4 3.6 7.5 8.5"/></svg>DSH</button><button data-action="archive-thread" data-thread="${card.dshThreadId}" title="归档此会话" aria-label="归档此会话"><svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 5h11M5.5 7v5.5a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1V7"/><path d="M4 5 5 2.8a.7.7 0 0 1 .6-.4h4.8a.7.7 0 0 1 .6.4L12 5M6 9.5h4"/></svg>归档</button></footer>
  </article>`
}

function draftModelValue(selection) {
  return selection === undefined ? '' : JSON.stringify([selection.provider, selection.model])
}

function draftModelSelect(draft) {
  const groups = draft.modelGroups?.filter(group => group.models.length > 0) ?? []
  const selectedValue = draftModelValue(draft.modelSelection)
  const canSelect = selectedValue !== '' || groups.length > 0
  const defaultLabel = draft.modelLoading ? '正在加载模型…' : draft.modelLoadFailed ? '不更改模型（列表加载失败）'
    : draft.modelGroups === undefined ? '正在加载模型…' : canSelect ? '不更改模型' : '无可选模型（不更改）'
  const title = !canSelect ? '仍可发送，不更改 DSH 模型' : `可选：仅更改${draft.kind === 'continue' ? '当前会话' : draft.kind === 'branch' ? '新分支' : '新会话'}的模型`
  let selectionFound = selectedValue === ''
  const options = groups.map(group => `<optgroup label="${escapeHtml(group.name)}">${group.models.map(model => {
    const value = draftModelValue({ provider: group.id, model: model.id })
    const selected = value === selectedValue
    selectionFound ||= selected
    return `<option value="${escapeHtml(value)}"${selected ? ' selected' : ''}>${escapeHtml(model.name)}</option>`
  }).join('')}</optgroup>`).join('')
  const missing = selectionFound ? '' : `<option value="${escapeHtml(selectedValue)}" selected>不可用：${escapeHtml(draft.modelSelection.model)}</option>`
  return `<select class="draft-model-select" data-action="select-draft-model" aria-label="DSH 模型" title="${title}" ${draft.sending || draft.modelLoading || !canSelect ? 'disabled' : ''}><option value=""${selectedValue === '' ? ' selected' : ''}>${defaultLabel}</option>${missing}${options}</select>`
}

function draftModelEntry(draft) {
  const selection = draft.modelSelection
  if (selection === undefined) return undefined
  return draft.modelGroups?.find(group => group.id === selection.provider)?.models.find(model => model.id === selection.model)
}

function draftEffortSelect(draft) {
  const effort = draft.modelSelection?.reasoningEffort ?? ''
  const efforts = draftModelEntry(draft)?.reasoning?.efforts ?? []
  if (efforts.length === 0 && effort === '') return ''
  const options = efforts.map(item => `<option value="${escapeHtml(item.id)}"${item.id === effort ? ' selected' : ''}>${escapeHtml(item.name)}</option>`).join('')
  const missing = effort !== '' && !efforts.some(item => item.id === effort)
    ? `<option value="${escapeHtml(effort)}" disabled selected>不可用：${escapeHtml(effort)}</option>` : ''
  return `<label class="draft-effort-field"><span>推理等级</span><select class="draft-effort-select" data-action="select-draft-effort" title="选择目标会话的推理档位；模型默认使用 DSH 为该模型配置的档位" ${draft.sending || draft.modelLoading ? 'disabled' : ''}><option value=""${effort === '' ? ' selected' : ''}>模型默认</option>${missing}${options}</select></label>`
}

function draftActions(draft) {
  const disabled = draft.sending ? 'disabled' : ''
  const sendLabel = draft.sending ? '正在发送' : '发送'
  const retryModels = draft.modelLoadFailed || (draft.sendError && draft.modelSelection !== undefined)
    ? `<button class="draft-model-retry" type="button" data-action="retry-draft-models" ${draft.sending || draft.modelLoading ? 'disabled' : ''}>刷新模型列表</button>` : ''
  return `<div class="draft-actions"><button type="button" data-action="cancel-draft" ${disabled} aria-label="取消" title="取消"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7"/></svg></button><div class="draft-model-controls">${draftModelSelect(draft)}${draftEffortSelect(draft)}</div><button class="primary" type="submit" ${disabled} aria-label="${sendLabel}" title="${sendLabel}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 12.5v-9M4.5 7 8 3.5 11.5 7"/></svg></button></div>${retryModels}${draft.sendError ? `<p class="draft-send-error" role="alert">发送失败：${escapeHtml(draft.sendError)}</p>` : ''}`
}

function quickPhraseEditor(draft, { settings = false } = {}) {
  const disabled = draft.sending ? 'disabled' : ''
  const phrases = state.quickPhrases.map((phrase, index) => `<div class="draft-quick-phrase-editor-row"><input data-quick-phrase-index="${index}" maxlength="${MAX_QUICK_PHRASE_LENGTH}" value="${escapeHtml(phrase)}" aria-label="快捷词 ${index + 1}" ${disabled}><button type="button" data-action="remove-quick-phrase" data-quick-phrase-index="${index}" aria-label="删除 ${escapeHtml(phrase)}" title="删除" ${disabled}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7"/></svg></button></div>`).join('')
  return `<section class="draft-quick-editor" aria-label="编辑快捷词"><div class="draft-quick-editor-list">${phrases}</div><div class="draft-quick-phrase-add"><input maxlength="${MAX_QUICK_PHRASE_LENGTH}" placeholder="添加快捷词" aria-label="添加快捷词" ${disabled}><button class="primary" type="button" data-action="add-quick-phrase" aria-label="添加快捷词" title="添加快捷词" ${disabled}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg></button></div>${settings ? '' : `<button class="draft-quick-editor-close" type="button" data-action="close-quick-phrase-editor" ${disabled}>完成</button>`}</section>`
}

function draftQuickPhrases(draft) {
  const disabled = draft.sending ? 'disabled' : ''
  if (state.quickPhraseEditorOpen) return quickPhraseEditor(draft)
  const phrases = state.quickPhrases.map(phrase => `<button class="draft-quick-phrase" type="button" data-action="insert-quick-phrase" data-quick-phrase="${escapeHtml(phrase)}" ${disabled}>${escapeHtml(phrase)}</button>`).join('')
  return `<div class="draft-quick-phrases" aria-label="常用补充词">${phrases}<button class="draft-quick-phrase-add-button" type="button" data-action="open-quick-phrase-editor" aria-label="管理快捷词" title="管理快捷词" ${disabled}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg></button></div>`
}

function insertQuickPhrase(phrase) {
  const input = document.querySelector('[data-draft] textarea')
  if (!(input instanceof HTMLTextAreaElement) || state.draft === null) return
  const start = input.selectionStart
  const end = input.selectionEnd
  const prefix = input.value.slice(0, start)
  const suffix = input.value.slice(end)
  const separator = prefix !== '' && !prefix.endsWith('\n') ? '\n' : ''
  const text = `${prefix}${separator}${phrase}${suffix}`
  if (text.length > input.maxLength) return setError('追问内容不能超过 4000 个字符')
  const caret = prefix.length + separator.length + phrase.length
  input.value = text
  state.draft.text = text
  input.focus()
  input.setSelectionRange(caret, caret)
}

function addQuickPhrase(value, reportError = setError) {
  const phrase = value.trim().slice(0, MAX_QUICK_PHRASE_LENGTH)
  if (phrase === '') return false
  if (state.quickPhrases.includes(phrase)) { reportError('这个快捷词已经存在'); return false }
  if (state.quickPhrases.length >= MAX_QUICK_PHRASES) { reportError(`最多保留 ${MAX_QUICK_PHRASES} 个快捷词`); return false }
  state.quickPhrases.push(phrase)
  persistQuickPhrases()
  return true
}

function updateQuickPhrase(index, value, reportError = setError) {
  if (!Number.isInteger(index) || index < 0 || index >= state.quickPhrases.length) return false
  const phrase = value.trim().slice(0, MAX_QUICK_PHRASE_LENGTH)
  if (phrase === '') {
    state.quickPhrases.splice(index, 1)
  } else if (state.quickPhrases.some((item, itemIndex) => itemIndex !== index && item === phrase)) {
    reportError('这个快捷词已经存在')
    return false
  } else {
    state.quickPhrases[index] = phrase
  }
  persistQuickPhrases()
  render()
  return true
}

function settingsButton(compact = false) {
  return `<button class="settings-button${compact ? ' settings-button-compact' : ''}" type="button" data-action="open-settings" aria-label="设置" aria-haspopup="dialog" title="设置"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m8 2-.5 2a6 6 0 0 0-1.8 1L3.7 4.5l-2 3.4L3.2 9a7 7 0 0 0 0 2l-1.5 1.1 2 3.4 2-.5a6 6 0 0 0 1.8 1l.5 2h4l.5-2a6 6 0 0 0 1.8-1l2 .5 2-3.4-1.5-1.1a7 7 0 0 0 0-2l1.5-1.1-2-3.4-2 .5a6 6 0 0 0-1.8-1L12 2Z"/><circle cx="10" cy="10" r="2.5"/></svg><span>设置</span></button>`
}

let activeSelectMenu = null

function styledSelect({ id, label, value, options, disabled = false, attributes = '' }) {
  const selected = options.find(option => option.value === value) ?? options[0]
  const current = selected?.value ?? ''
  const text = selected?.label ?? '暂无可选项'
  const unavailable = disabled || options.length === 0
  return `<span class="synapse-select" data-morph-key="select:${id}" data-select-value="${escapeHtml(current)}">
    <select id="${id}" hidden tabindex="-1" aria-hidden="true" aria-label="${escapeHtml(label)}" ${attributes} ${unavailable ? 'disabled' : ''}>${options.map(option => `<option value="${escapeHtml(option.value)}" title="${escapeHtml(option.title ?? option.label)}" ${option.value === current ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}</select>
    <button class="synapse-select-trigger" type="button" data-select-trigger="${id}" aria-haspopup="listbox" aria-controls="${id}-menu" aria-expanded="${activeSelectMenu?.select.id === id}" aria-label="${escapeHtml(`${label}：${text}`)}" title="${escapeHtml(selected?.title ?? text)}" ${unavailable ? 'disabled' : ''}><span class="synapse-select-value">${escapeHtml(text)}</span><svg class="synapse-select-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button>
  </span>`
}

function selectOptions(select) {
  return [...select.options].filter(option => !option.disabled).map(option => ({
    value: option.value, label: option.textContent, title: option.title,
  }))
}

function selectSignature(select) {
  return JSON.stringify([select.value, select.disabled, selectOptions(select)])
}

function closeSelectMenu({ restoreFocus = true } = {}) {
  const active = activeSelectMenu
  if (active === null) return
  activeSelectMenu = null
  active.controller.abort()
  active.menu.remove()
  active.trigger.setAttribute('aria-expanded', 'false')
  if (restoreFocus && active.trigger.isConnected && active.trigger.getClientRects().length > 0) {
    active.trigger.focus({ preventScroll: true })
  }
}

function selectMenuPlacement(bounds, viewportWidth, viewportHeight, contentHeight) {
  const margin = 8
  const gap = 5
  const below = Math.max(0, viewportHeight - margin - bounds.bottom - gap)
  const above = Math.max(0, bounds.top - margin - gap)
  const upward = below < Math.min(contentHeight, 180) && above > below
  const height = Math.min(contentHeight, 280, upward ? above : below)
  const width = Math.min(Math.max(108, bounds.width), Math.max(0, viewportWidth - margin * 2))
  return {
    left: Math.max(margin, Math.min(bounds.left, viewportWidth - margin - width)),
    top: upward ? bounds.top - gap - height : bounds.bottom + gap,
    width, height,
  }
}

function positionSelectMenu() {
  const active = activeSelectMenu
  if (active === null) return
  if (!active.trigger.isConnected || active.select.disabled || active.trigger.getClientRects().length === 0) {
    closeSelectMenu({ restoreFocus: false })
    return
  }
  const bounds = active.trigger.getBoundingClientRect()
  const viewportWidth = document.documentElement.clientWidth
  if (bounds.bottom <= 0 || bounds.top >= window.innerHeight || bounds.right <= 0 || bounds.left >= viewportWidth) {
    closeSelectMenu({ restoreFocus: false })
    return
  }
  const placement = selectMenuPlacement(bounds, viewportWidth, window.innerHeight, active.menu.scrollHeight + 2)
  Object.assign(active.menu.style, {
    left: `${placement.left}px`, top: `${placement.top}px`,
    width: `${placement.width}px`, maxHeight: `${placement.height}px`,
  })
}

function syncSelectControls(scope) {
  for (const wrapper of scope.querySelectorAll('.synapse-select')) {
    // Native selectedness becomes dirty after a value change. Reconcile the
    // backing value explicitly when the host supplies a newer workspace.
    wrapper.querySelector('select').value = wrapper.dataset.selectValue
  }
  const active = activeSelectMenu
  if (active !== null && (!active.trigger.isConnected || selectSignature(active.select) !== active.signature)) {
    closeSelectMenu({ restoreFocus: false })
  }
}

function openSelectMenu(trigger, { last = false } = {}) {
  if (activeSelectMenu?.trigger === trigger) { closeSelectMenu(); return }
  closeCanvasMenu({ restoreFocus: false })
  closeSelectMenu({ restoreFocus: false })
  const select = trigger.closest('.synapse-select')?.querySelector('select')
  if (!(select instanceof HTMLSelectElement) || select.disabled) return
  const options = selectOptions(select)
  if (options.length === 0) return
  const menu = document.createElement('div')
  menu.className = 'synapse-select-menu'
  menu.id = `${select.id}-menu`
  menu.tabIndex = -1
  menu.setAttribute('role', 'listbox')
  menu.setAttribute('aria-label', select.getAttribute('aria-label'))
  menu.innerHTML = options.map((option, index) => `<div class="synapse-select-option" id="${menu.id}-${index}" role="option" aria-selected="${option.value === select.value}" data-select-option="${index}" title="${escapeHtml(option.title || option.label)}"><span>${escapeHtml(option.label)}</span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8 3 3 6-6"/></svg></div>`).join('')
  const controller = new AbortController()
  const { signal } = controller
  const owner = trigger.closest('dialog') ?? document.body
  // Popovers live above the modal and its scrolling/overflow boundaries. Keep
  // the menu inside the dialog's DOM so modal inertness does not block input.
  if (typeof menu.showPopover === 'function') menu.setAttribute('popover', 'manual')
  menu.style.visibility = 'hidden'
  owner.append(menu)
  if (typeof menu.showPopover === 'function') menu.showPopover()
  const selectedIndex = Math.max(0, options.findIndex(option => option.value === select.value))
  const active = { menu, trigger, select, options, controller, signature: selectSignature(select),
    index: last ? options.length - 1 : selectedIndex }
  activeSelectMenu = active
  trigger.setAttribute('aria-expanded', 'true')
  positionSelectMenu()
  if (activeSelectMenu !== active) return
  menu.style.visibility = ''
  const highlight = index => {
    active.index = Math.max(0, Math.min(options.length - 1, index))
    for (const item of menu.querySelectorAll('[data-select-option]')) {
      item.classList.toggle('is-active', Number(item.dataset.selectOption) === active.index)
    }
    const item = menu.querySelector(`[data-select-option="${active.index}"]`)
    menu.setAttribute('aria-activedescendant', item.id)
    item.scrollIntoView({ block: 'nearest' })
  }
  const choose = index => {
    const option = options[index]
    if (!option || !select.isConnected || select.disabled || !selectOptions(select).some(item => item.value === option.value)) {
      closeSelectMenu({ restoreFocus: false })
      return
    }
    const changed = select.value !== option.value
    select.value = option.value
    select.closest('.synapse-select').dataset.selectValue = option.value
    trigger.querySelector('.synapse-select-value').textContent = option.label
    trigger.setAttribute('aria-label', `${select.getAttribute('aria-label')}：${option.label}`)
    trigger.title = option.title || option.label
    closeSelectMenu()
    // Reuse the original workspace/preferences change paths, including the
    // user-owned load ticket and DSH current-session synchronization.
    if (changed) select.dispatchEvent(new Event('change', { bubbles: true }))
  }
  menu.addEventListener('click', event => {
    const option = event.target instanceof Element ? event.target.closest('[data-select-option]') : null
    if (option) choose(Number(option.dataset.selectOption))
  }, { signal })
  menu.addEventListener('pointermove', event => {
    const option = event.target instanceof Element ? event.target.closest('[data-select-option]') : null
    if (option && Number(option.dataset.selectOption) !== active.index) highlight(Number(option.dataset.selectOption))
  }, { signal })
  let search = ''
  let searchAt = 0
  menu.addEventListener('keydown', event => {
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'Escape'].includes(event.key)) {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'ArrowDown') highlight((active.index + 1) % options.length)
      if (event.key === 'ArrowUp') highlight((active.index + options.length - 1) % options.length)
      if (event.key === 'Home') highlight(0)
      if (event.key === 'End') highlight(options.length - 1)
      if (event.key === 'Enter' || event.key === ' ') choose(active.index)
      if (event.key === 'Escape') closeSelectMenu()
    } else if (event.key === 'Tab') {
      closeSelectMenu()
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = Date.now()
      search = now - searchAt > 600 ? event.key : search + event.key
      searchAt = now
      const found = options.findIndex(option => option.label.toLocaleLowerCase().startsWith(search.toLocaleLowerCase()))
      if (found >= 0) highlight(found)
    }
  }, { signal })
  document.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target) && !trigger.contains(event.target)) closeSelectMenu({ restoreFocus: false })
    else if (menu.contains(event.target) && event.pointerType !== 'touch' && event.button === 0) event.preventDefault()
  }, { capture: true, signal })
  document.addEventListener('focusin', event => {
    if (!menu.contains(event.target) && !trigger.contains(event.target)) closeSelectMenu({ restoreFocus: false })
  }, { signal })
  document.addEventListener('scroll', event => {
    if (!menu.contains(event.target)) positionSelectMenu()
  }, { capture: true, signal })
  window.addEventListener('resize', positionSelectMenu, { signal })
  menu.focus({ preventScroll: true })
  highlight(active.index)
}

document.addEventListener('click', event => {
  const trigger = event.target instanceof Element ? event.target.closest('[data-select-trigger]') : null
  if (trigger instanceof HTMLButtonElement && !trigger.disabled) openSelectMenu(trigger)
})
document.addEventListener('keydown', event => {
  const trigger = event.target instanceof Element ? event.target.closest('[data-select-trigger]') : null
  if (!(trigger instanceof HTMLButtonElement) || trigger.disabled) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    openSelectMenu(trigger, { last: event.key === 'ArrowUp' })
  }
})
document.addEventListener('visibilitychange', () => { if (document.hidden) closeSelectMenu({ restoreFocus: false }) })

let activeCanvasMenu = null

function canvasMenuOptions(kind) {
  if (kind === 'more') return [
    { action: 'layout', label: '自动整理卡片', disabled: state.workspace === null || (state.canvasCards?.length ?? 0) === 0 },
    { action: 'reset-card-positions', label: '重置所有手动位置…', disabled: !(state.cardPositions?.size > 0) },
    { action: 'shortcut-help', label: '快捷键帮助', shortcut: '?' },
  ]
  if (kind === 'zoom') return [
    { action: 'zoom-reset', label: '恢复 100%', shortcut: '0' },
    { action: 'fit-canvas', label: '适配当前范围', shortcut: 'Shift + 1', disabled: (state.canvasCards?.length ?? 0) === 0 },
    { action: 'fit-selected', label: '适配选中卡片', shortcut: 'Shift + 2', disabled: !state.canvasCardsById?.has(state.selectedCardId) },
  ]
  return []
}

function canvasMenuScope() {
  return JSON.stringify([state.mode, state.workspace?.id, state.focusedThreadId])
}

function closeCanvasMenu({ restoreFocus = true } = {}) {
  const active = activeCanvasMenu
  if (active === null) return
  activeCanvasMenu = null
  active.controller.abort()
  active.menu.remove()
  active.trigger.setAttribute('aria-expanded', 'false')
  if (restoreFocus && active.trigger.isConnected && active.trigger.getClientRects().length > 0) {
    active.trigger.focus({ preventScroll: true })
  }
}

function positionCanvasMenu() {
  const active = activeCanvasMenu
  if (active === null) return
  if (!active.trigger.isConnected || active.trigger.disabled || active.trigger.getClientRects().length === 0) {
    closeCanvasMenu({ restoreFocus: false }); return
  }
  const bounds = active.trigger.getBoundingClientRect()
  const viewportWidth = document.documentElement.clientWidth
  if (bounds.bottom <= 0 || bounds.top >= window.innerHeight || bounds.right <= 0 || bounds.left >= viewportWidth) {
    closeCanvasMenu({ restoreFocus: false }); return
  }
  // Reuse the select menu's viewport bounds and upward-opening calculation.
  const width = Math.min(228, Math.max(0, viewportWidth - 16))
  const placement = selectMenuPlacement({ left: bounds.right - width, width, top: bounds.top, bottom: bounds.bottom },
    viewportWidth, window.innerHeight, active.menu.scrollHeight + 2)
  Object.assign(active.menu.style, {
    left: `${placement.left}px`, top: `${placement.top}px`,
    width: `${placement.width}px`, maxHeight: `${placement.height}px`,
  })
}

function syncCanvasMenus() {
  const active = activeCanvasMenu
  if (active === null) return
  if (!active.trigger.isConnected || active.scope !== canvasMenuScope()
    || active.signature !== JSON.stringify(canvasMenuOptions(active.kind))) {
    closeCanvasMenu({ restoreFocus: active.trigger.isConnected }); return
  }
  active.trigger.setAttribute('aria-expanded', 'true')
  positionCanvasMenu()
}

// Both menu items and toolbar buttons use the same camera/layout operations.
function performCanvasAction(action) {
  switch (action) {
    case 'zoom-in': zoomCanvasAtCenter(.1); break
    case 'zoom-out': zoomCanvasAtCenter(-.1); break
    case 'zoom-reset': zoomCanvasAtCenter(1 - state.zoom); break
    case 'fit-canvas': fitCanvasCards(); break
    case 'fit-selected': fitCanvasCards(true); break
    case 'focus-active': focusActiveCard({ preferSelection: true }); break
    case 'shortcut-help': openShortcutHelp(); break
    case 'layout':
      if (state.workspace !== null) {
        invalidateCanvasGraph()
        render()
      }
      break
    case 'reset-card-positions':
      if (state.cardPositions.size > 0 && window.confirm('重置所有工作区手动拖动过的卡片位置？对话内容不会改变。')) {
        resetCardPositions()
        render()
      }
      break
    default: return false
  }
  return true
}

function openCanvasMenu(trigger, { last = false } = {}) {
  if (activeCanvasMenu?.trigger === trigger) { closeCanvasMenu(); return }
  closeCanvasMenu({ restoreFocus: false })
  closeSelectMenu({ restoreFocus: false })
  if (state.mode !== 'canvas' || !trigger.isConnected || trigger.disabled) return
  const kind = trigger.dataset.canvasMenu
  const options = canvasMenuOptions(kind)
  if (options.length === 0) return
  const menu = document.createElement('div')
  menu.className = 'synapse-select-menu canvas-action-menu'
  menu.id = `synapse-canvas-${kind}-menu`
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', kind === 'zoom' ? '缩放与适配' : '更多画布操作')
  menu.innerHTML = options.map((option, index) => `<button type="button" role="menuitem" tabindex="-1" data-canvas-menu-item="${index}" ${option.disabled ? 'disabled' : ''}><span>${escapeHtml(option.label)}</span>${option.shortcut ? `<kbd>${escapeHtml(option.shortcut)}</kbd>` : ''}</button>`).join('')
  const controller = new AbortController()
  const { signal } = controller
  if (typeof menu.showPopover === 'function') menu.setAttribute('popover', 'manual')
  menu.style.visibility = 'hidden'
  document.body.append(menu)
  if (typeof menu.showPopover === 'function') menu.showPopover()
  const items = [...menu.querySelectorAll('[data-canvas-menu-item]')]
  const enabled = items.filter(item => !item.disabled)
  const active = { menu, trigger, kind, controller, scope: canvasMenuScope(), signature: JSON.stringify(options) }
  activeCanvasMenu = active
  trigger.setAttribute('aria-expanded', 'true')
  positionCanvasMenu()
  if (activeCanvasMenu !== active) return
  menu.style.visibility = ''
  const focusItem = index => {
    const item = enabled[(index + enabled.length) % enabled.length]
    for (const entry of items) entry.tabIndex = entry === item ? 0 : -1
    item?.focus({ preventScroll: true })
    item?.scrollIntoView({ block: 'nearest' })
  }
  menu.addEventListener('click', event => {
    const item = event.target instanceof Element ? event.target.closest('[data-canvas-menu-item]') : null
    if (!(item instanceof HTMLButtonElement) || item.disabled) return
    const option = canvasMenuOptions(kind)[Number(item.dataset.canvasMenuItem)]
    const valid = trigger.isConnected && active.scope === canvasMenuScope() && option && !option.disabled
    closeCanvasMenu({ restoreFocus: Boolean(valid) })
    if (valid) {
      try { performCanvasAction(option.action) } catch (error) { setError(error) }
    }
  }, { signal })
  menu.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return
    const index = enabled.indexOf(document.activeElement)
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape'].includes(event.key)) {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'ArrowDown') focusItem(index + 1)
      if (event.key === 'ArrowUp') focusItem(index - 1)
      if (event.key === 'Home') focusItem(0)
      if (event.key === 'End') focusItem(enabled.length - 1)
      if (event.key === 'Escape') closeCanvasMenu()
    } else if (event.key === 'Tab') closeCanvasMenu()
  }, { signal })
  document.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target) && !trigger.contains(event.target)) closeCanvasMenu({ restoreFocus: false })
  }, { capture: true, signal })
  document.addEventListener('focusin', event => {
    if (!menu.contains(event.target) && !trigger.contains(event.target)) closeCanvasMenu({ restoreFocus: false })
  }, { signal })
  document.addEventListener('scroll', event => {
    if (!menu.contains(event.target)) positionCanvasMenu()
  }, { capture: true, signal })
  window.addEventListener('resize', positionCanvasMenu, { signal })
  focusItem(last ? enabled.length - 1 : 0)
}

document.addEventListener('click', event => {
  const trigger = event.target instanceof Element ? event.target.closest('[data-canvas-menu]') : null
  if (trigger instanceof HTMLButtonElement && !trigger.disabled) openCanvasMenu(trigger)
})
document.addEventListener('keydown', event => {
  const trigger = event.target instanceof Element ? event.target.closest('[data-canvas-menu]') : null
  if (!(trigger instanceof HTMLButtonElement) || trigger.disabled || event.isComposing || event.keyCode === 229) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    openCanvasMenu(trigger, { last: event.key === 'ArrowUp' })
  }
})

function settingsControls() {
  const select = (key, label, options) => styledSelect({
    id: `synapse-pref-${key}`, label, value: preferences[key], attributes: `data-preference="${key}"`,
    options: options.map(([value, label]) => ({ value, label })),
  })
  return `<div class="settings-row"><span><strong>滚轮操作</strong><small>卡片正文保持原生滚动；Ctrl / ⌘ + 滚轮缩放</small></span>${select('wheelBehavior', '滚轮操作', [['pan', '平移画布'], ['zoom', '直接缩放']])}</div>
    <div class="settings-row"><span><strong>画布缩放速度</strong><small>调整滚轮放大、缩小的幅度</small></span>${select('zoomSpeed', '画布缩放速度', [['slow', '慢'], ['standard', '标准'], ['fast', '快']])}</div>
    <div class="settings-row"><span><strong>发送快捷键</strong><small>Enter 换行，或 Shift + Enter 换行</small></span>${select('sendShortcut', '发送快捷键', [['modifier-enter', 'Ctrl / ⌘ + Enter'], ['enter', 'Enter']])}</div>
    <div class="settings-row"><span><strong>阅读字号</strong><small>用于详情和右侧阅读面板</small></span>${select('readingSize', '阅读字号', [['standard', '标准'], ['large', '大']])}</div>
    <div class="settings-row"><span><strong>主题</strong><small>选择地图的显示外观</small></span>${select('theme', '主题', [['host', '跟随 DSH'], ['light', '浅色'], ['dark', '深色'], ['green', '浅绿'], ['pink', '浅粉'], ['blue', '浅蓝']])}</div>`
}

function openSettings() {
  if (document.querySelector('.settings-dialog[open]')) return
  closeSelectMenu({ restoreFocus: false })
  cancelCanvasZoom()
  resetCanvasInteraction()
  hideSelectionFollowup()
  // Mount outside #app: host polling can morph the map without replacing
  // focused settings inputs or the dialog's native open state.
  const dialog = document.createElement('dialog')
  dialog.className = 'settings-dialog'
  dialog.setAttribute('aria-labelledby', 'synapse-settings-title')
  dialog.innerHTML = `<header class="settings-head"><h2 id="synapse-settings-title">设置</h2><button type="button" data-settings-action="close" aria-label="关闭设置" title="关闭设置" autofocus>×</button></header>
    <div class="settings-body"><div data-settings-controls>${settingsControls()}</div>
    <section class="settings-phrases"><h3>快捷追问词</h3><p>最多 ${MAX_QUICK_PHRASES} 个，每个 ${MAX_QUICK_PHRASE_LENGTH} 字。编辑后即时保存。</p><div data-settings-phrases>${quickPhraseEditor({ sending: false }, { settings: true })}</div><p class="settings-error" role="status" aria-live="polite" hidden></p></section>
    <section class="settings-about"><h3>关于会话织图</h3><p data-plugin-info aria-live="polite">正在读取已加载版本…</p></section></div>
    <footer class="settings-foot"><span>仅保存在本机</span><button type="button" data-settings-action="reset" title="恢复操作偏好、外观和快捷词">恢复默认设置</button></footer>`
  const controller = new AbortController()
  const reportError = message => {
    const status = dialog.querySelector('.settings-error')
    status.textContent = message
    status.hidden = !message
  }
  const refreshPhrases = () => {
    dialog.querySelector('[data-settings-phrases]').innerHTML = quickPhraseEditor({ sending: false }, { settings: true })
    reportError('')
  }
  dialog.addEventListener('close', () => {
    closeSelectMenu({ restoreFocus: false })
    controller.abort()
    dialog.remove()
    if (state.mapVisible) {
      const trigger = [...document.querySelectorAll('[data-action="open-settings"]')].find(button => button.getClientRects().length > 0)
      trigger?.focus({ preventScroll: true })
    }
  }, { once: true })
  dialog.addEventListener('change', event => {
    const input = event.target
    if (input instanceof HTMLSelectElement && input.dataset.preference) {
      setPreference(input.dataset.preference, input.value)
    } else if (input instanceof HTMLInputElement && input.dataset.quickPhraseIndex !== undefined) {
      const index = Number(input.dataset.quickPhraseIndex)
      if (input.value.trim() === '') {
        input.value = state.quickPhrases[index] ?? ''
        reportError('快捷词不能为空，请使用删除按钮移除')
        return
      }
      const updated = updateQuickPhrase(index, input.value, reportError)
      // Keep surviving controls mounted: a blur caused by clicking Add/Delete
      // must not replace the pending click target before its click arrives.
      input.value = state.quickPhrases[index] ?? ''
      input.closest('.draft-quick-phrase-editor-row').querySelector('button').setAttribute('aria-label', `删除 ${input.value}`)
      if (updated) reportError('')
    }
  })
  const addPhrase = () => {
    const input = dialog.querySelector('.draft-quick-phrase-add input')
    if (addQuickPhrase(input.value, reportError)) {
      refreshPhrases()
      render()
      dialog.querySelector('.draft-quick-phrase-add input').focus()
    }
  }
  dialog.addEventListener('keydown', event => {
    // Do not let Escape also close the inspector underneath the native modal.
    if (event.key === 'Escape') event.stopPropagation()
    if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229 && event.target instanceof HTMLInputElement) {
      event.preventDefault()
      if (event.target.closest('.draft-quick-phrase-add')) addPhrase()
      else event.target.blur()
    }
  })
  dialog.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest('button') : null
    if (!button) return
    if (button.dataset.settingsAction === 'close') dialog.close()
    if (button.dataset.settingsAction === 'reset') {
      closeSelectMenu({ restoreFocus: false })
      restoreDefaultPreferences()
      dialog.querySelector('[data-settings-controls]').innerHTML = settingsControls()
      refreshPhrases()
      render()
    }
    if (button.dataset.action === 'add-quick-phrase') addPhrase()
    if (button.dataset.action === 'remove-quick-phrase') {
      const index = Number(button.dataset.quickPhraseIndex)
      if (!Number.isInteger(index) || index < 0 || index >= state.quickPhrases.length) return
      state.quickPhrases.splice(index, 1)
      persistQuickPhrases()
      refreshPhrases()
      render()
      dialog.querySelector('.draft-quick-phrase-add input').focus()
    }
  })
  document.body.append(dialog)
  dialog.showModal()
  const info = dialog.querySelector('[data-plugin-info]')
  void api('/synapse/api/info', { signal: controller.signal }).then(data => {
    if (!info.isConnected) return
    info.textContent = typeof data.version === 'string'
      ? `已加载版本 ${data.version} · 构建 ${typeof data.build === 'string' ? data.build : '未标记'}`
      : '已加载版本暂不可用'
  }).catch(error => {
    if (error.name !== 'AbortError' && info.isConnected) info.textContent = '已加载版本暂不可用，请重启 DSH 后重试'
  })
}

const SUPPORT_PROMPT_KEY = 'dsh-synapse:support-prompt:v1'
const SUPPORT_REPOSITORY_URL = 'https://github.com/XVI99/dsh-threadweave'
let supportPromptHandled = false
let supportPromptTimer = 0

function hasDismissedSupportPrompt() {
  if (supportPromptHandled) return true
  try { return localStorage.getItem(SUPPORT_PROMPT_KEY) === 'dismissed' }
  catch { return false }
}

function rememberSupportPrompt() {
  supportPromptHandled = true
  // This remembers dismissal, not whether the visitor actually starred.
  try { localStorage.setItem(SUPPORT_PROMPT_KEY, 'dismissed') }
  catch { /* Keep the in-memory flag when storage is unavailable. */ }
}

function queueFirstUseSupportPrompt() {
  if (supportPromptTimer !== 0 || !state.mapVisible || document.hidden || hasDismissedSupportPrompt()) return
  // The host first lays out its iframe while the overlay is still invisible.
  // Wait for that transition, and recheck visibility before opening a modal.
  supportPromptTimer = window.setTimeout(() => {
    supportPromptTimer = 0
    openSupportPrompt()
  }, 600)
}

function openSupportPrompt() {
  if (!state.mapVisible || document.hidden || hasDismissedSupportPrompt()
    || document.querySelector('dialog[open]') || activeCanvasGesture !== null
    || state.dragging || isEditableTarget(document.activeElement)) return
  closeSelectMenu({ restoreFocus: false })
  closeCanvasMenu({ restoreFocus: false })
  const previous = document.activeElement
  const dialog = document.createElement('dialog')
  dialog.className = 'settings-dialog support-dialog'
  dialog.setAttribute('aria-labelledby', 'synapse-support-title')
  dialog.setAttribute('aria-describedby', 'synapse-support-copy')
  dialog.innerHTML = `<button class="support-close" type="button" data-support-action="dismiss" aria-label="关闭支持提示" title="关闭">×</button>
    <div class="support-body">
      <svg class="support-mark" viewBox="0 0 120 64" aria-hidden="true">
        <path class="support-mark-line" pathLength="1" d="M24 32h20c18 0 14-18 32-18h9M44 32c18 0 14 18 32 18h11"/>
        <circle class="support-mark-dot" cx="18" cy="32" r="6"/>
        <circle class="support-mark-dot" cx="93" cy="50" r="5"/>
        <path class="support-mark-star" d="m96 4 3.1 6.3 6.9 1-5 4.9 1.2 6.8-6.2-3.2-6.2 3.2 1.2-6.8-5-4.9 6.9-1Z"/>
      </svg>
      <h2 id="synapse-support-title">一颗 Star，一份支持</h2>
      <p class="support-copy" id="synapse-support-copy">如果会话织图对你有帮助，<br>欢迎在 GitHub 给这个二次开发版本点 Star。</p>
      <div class="support-actions">
        <a class="support-star" href="${SUPPORT_REPOSITORY_URL}" target="_blank" rel="noopener noreferrer" data-support-action="star" aria-label="去 GitHub 给会话织图点 Star（新窗口）">去点 Star</a>
        <button class="support-skip" type="button" data-support-action="dismiss" autofocus>先体验</button>
      </div>
    </div>`
  dialog.addEventListener('keydown', event => {
    // Let the native dialog handle Escape without closing the map underneath.
    if (event.key === 'Escape') event.stopPropagation()
  })
  dialog.addEventListener('click', event => {
    const action = event.target instanceof Element ? event.target.closest('[data-support-action]') : null
    // Keep the link's native navigation so browsers can open GitHub directly
    // from the visitor's click, including Ctrl/Cmd-click.
    if (action !== null) { rememberSupportPrompt(); dialog.close(); return }
    if (event.target !== dialog) return
    const bounds = dialog.getBoundingClientRect()
    if (event.clientX < bounds.left || event.clientX > bounds.right
      || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close()
  })
  dialog.addEventListener('close', () => {
    rememberSupportPrompt()
    dialog.remove()
    if (!state.mapVisible || document.hidden) return
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    else document.querySelector('.canvas-viewport')?.focus({ preventScroll: true })
  }, { once: true })
  // Stay outside #app so streamed updates cannot recreate the prompt.
  document.body.append(dialog)
  try {
    dialog.showModal()
    supportPromptHandled = true
  } catch {
    dialog.remove()
    // A support prompt must never make the map unusable.
  }
}

function draftPlacement(cards) {
  const draft = state.draft
  if (draft === null || draft.kind === 'new') return null
  if (draft.kind === 'merge') {
    const parents = draft.anchors.map(id => cards.find(card => card.id === id))
    const visible = parents.filter(Boolean)
    if (draft.mergePosition !== undefined) return { parent: visible[0], parents: visible, position: draft.mergePosition }
    if (visible.length !== 2) return null
    const origin = mergeLaneOrigin(visible, { x: 86, y: 82 })
    return { parent: visible[0], parents: visible, position: firstAvailableCardPosition(origin, cards.map(card => card.position)) }
  }
  const anchorId = draft.branchPreview?.anchorId ?? draft.anchorId
  const parent = anchorId === undefined
    ? cards.findLast(card => card.dshThreadId === draft.parentId)
    : cards.find(card => card.id === anchorId)
  if (parent === undefined) return null
  if (draft.kind === 'branch' && draft.branchPreview) return { parent, position: draft.branchPreview.position }
  const top = draft.kind === 'branch' ? parent.position.y + CARD_HEIGHT + CARD_GAP_Y : parent.position.y
  return { parent, position: firstAvailableCardPosition({ x: parent.position.x + 365, y: top }, cards.map(card => card.position)) }
}

function inspectorFollowupDraft(cardId = state.inspectorCardId) {
  const draft = state.draft
  return typeof cardId === 'string' && state.inspectorCardId === cardId
    && draft?.kind === 'continue' && draft.anchorId === cardId ? draft : null
}

function renderInspectorDraft(draft) {
  return `<section class="inspector-draft" data-morph-key="inspector-draft" aria-label="继续当前会话"><form class="draft-branch-form" data-draft>${draftQuickPhrases(draft)}<textarea maxlength="4000" aria-label="继续追问" placeholder="输入追问" ${draft.sending ? 'disabled' : ''}>${escapeHtml(draft.text)}</textarea>${draftActions(draft)}</form></section>`
}

function draftCard(cards) {
  const draft = state.draft
  if (draft === null && acceptedMergePreview?.position && acceptedMergePreview.workspaceId === state.workspace?.id
    && state.focusedThreadId === null && !state.archivedSessionIds?.has(acceptedMergePreview.sessionId)) {
    const { position, sessionId, text } = acceptedMergePreview
    if (!canvasGraphCache?.allCards.some(card => card.dshSessionId === sessionId)) {
      return `<article class="thread-card draft-card merge-card" style="left:${position.x}px;top:${position.y}px">
        <div class="thread-card-head"><span class="topic-dot"></span><strong>${escapeHtml(text.slice(0, 100))}</strong></div>
        <div class="thread-meta" role="status">正在同步合并会话…</div>
      </article>`
    }
    acceptedMergePreview = null
  }
  if (inspectorFollowupDraft() !== null) return ''
  if (draft?.kind === 'new') return `<article class="thread-card draft-card first-session-card" data-card-id="draft" style="left:86px;top:82px;--thread-color:#3478f6">
    <div class="thread-card-head"><span class="topic-dot"></span><strong>新会话</strong></div>
    <form class="draft-branch-form" data-draft><textarea maxlength="4000" placeholder="输入第一条消息" ${draft.sending ? 'disabled' : ''}>${escapeHtml(draft.text)}</textarea>${draftActions(draft)}</form>
  </article>`
  const placement = draftPlacement(cards)
  if (draft === null || placement === null) return ''
  const continuing = draft.kind === 'continue'
  const reopenReader = continuing && typeof draft.anchorId === 'string'
    ? '<button class="draft-reader-open" type="button" data-action="open-draft-reader">展开完整会话</button>' : ''
  return `<article class="thread-card draft-card${draft.kind === 'merge' ? ' merge-card' : ''}" data-card-id="draft" style="left:${placement.position.x}px;top:${placement.position.y}px;--thread-color:#3478f6">
    <div class="thread-card-head"><span class="topic-dot"></span><strong>${continuing ? '新的追问' : draft.kind === 'merge' ? '从两张卡片继续聊' : '新的分支'}</strong></div>
    <form class="draft-branch-form" data-draft>${reopenReader}${draft.kind === 'merge' ? '<p class="draft-merge-source">带入两边截至所选卡片的对话文字</p>' : draftQuickPhrases(draft)}<textarea maxlength="4000" placeholder="${continuing ? '输入追问' : draft.kind === 'merge' ? '输入新聊天的第一条消息' : '输入这个分支的新问题'}" ${draft.sending ? 'disabled' : ''}>${escapeHtml(draft.text)}</textarea>${draftActions(draft)}</form>
  </article>`
}

function selectionFollowupButton() {
  return `<button class="selection-followup" type="button" data-action="follow-selection" hidden aria-label="基于所选内容创建追问" title="基于所选内容追问"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 3.5h10v6.25H7.2L4 12.5V9.75H3Z"/><path d="M8 4.9v3.4M6.3 6.6h3.4"/></svg><span>追问</span></button>`
}

let canvasGraphRevision = 0
let canvasGraphCache = null
let regionTimer = 0
let regionWorkTimer = 0
let regionGeneration = 0
let regionView = null
const regionElements = new Map()
const regionDirtyCards = new Set()
let inspectorBodyTimer = 0

function invalidateCanvasGraph() { canvasGraphRevision++ }
function cancelRegionWork() {
  window.clearTimeout(regionTimer)
  window.clearTimeout(regionWorkTimer)
  window.clearTimeout(inspectorBodyTimer)
  regionTimer = regionWorkTimer = inspectorBodyTimer = 0
  regionGeneration++
  regionDirtyCards.clear()
}

function ensureCanvasGraph(threads) {
  const layoutDraft = ['branch', 'merge'].includes(state.draft?.kind) ? state.draft : null
  if (canvasGraphCache?.workspace === state.workspace && canvasGraphCache.revision === canvasGraphRevision
    && canvasGraphCache.focusedThreadId === state.focusedThreadId && canvasGraphCache.layoutDraft === layoutDraft) return
  // Lay out the complete workspace before filtering, so focusing never moves
  // automatically positioned cards or changes the saved drag coordinates.
  const draftTarget = layoutDraft?.kind === 'merge' ? layoutDraft.createdSession?.id : undefined
  // The send and projection notifications can race. Until this draft closes,
  // its own editor is the only card occupying its eventual merge lane.
  const allCards = conversationCards(draftTarget === undefined ? threads : threads.filter(thread => thread.dshSessionId !== draftTarget), layoutDraft)
  // Hide on the full graph so focusing a descendant cannot show it again.
  const hiddenIds = hiddenBranchCardIds(allCards)
  const scopedCards = scopedConversationCards(allCards, threads)
  const visibleScope = hiddenIds.size === 0 ? scopedCards : scopedCards.filter(card => !hiddenIds.has(card.id))
  const graph = conversationGraphView(visibleScope)
  const index = new SynapseCache.RegionIndex()
  const children = new Map()
  const byMessage = new Map()
  const latestByThread = new Map()
  const threadById = new Map(threads.map(thread => [thread.id, thread]))
  const mergeHeads = new Map()
  for (const card of allCards) {
    latestByThread.set(card.dshThreadId, card)
    if (card.merge) mergeHeads.set(card.dshThreadId, card.id)
  }
  for (const card of graph.cards) {
    index.set(card)
    if (card.parentId !== null) {
      if (!children.has(card.parentId)) children.set(card.parentId, [])
      children.get(card.parentId).push(card.id)
    }
    for (const message of [card.questionMessage, card.answer, card.error]) {
      if (Number.isInteger(message?.sourceSeq)) byMessage.set(`${card.dshThreadId}:${message.sourceSeq}`, card.id)
    }
  }
  canvasGraphCache = { workspace: state.workspace, revision: canvasGraphRevision, focusedThreadId: state.focusedThreadId, layoutDraft, graph, index, children, byMessage,
    allCards, hiddenIds, hasHiddenInScope: visibleScope.length < scopedCards.length,
    allById: new Map(allCards.map(card => [card.id, card])), scopeCardIds: new Set(visibleScope.map(card => card.id)), latestByThread,
    threadById, mergeHeads }
  state.canvasCards = graph.cards
  state.canvasCardsById = new Map(graph.cards.map(card => [card.id, card]))
  state.canvasGraph = graph
}

function hideCardBranch(cardId) {
  if (state.mode !== 'canvas' || !canvasGraphCache?.scopeCardIds.has(cardId)) return
  if (canvasGraphCache.allById.get(cardId)?.questionMessage?.pending) return
  const affected = hiddenBranchCardIds(canvasGraphCache.allCards, new Set([cardId]))
  const placement = draftPlacement(canvasGraphCache.allCards)
  const draftParents = placement?.parents ?? (placement ? [placement.parent] : [])
  if (draftParents.some(card => affected.has(card.id))) return setError('请先完成或取消这条分支中正在编辑的草稿')
  if (!window.confirm('隐藏此方框及其后续分支？只会从会话地图移除，不会归档或删除 DSH 聊天记录。')) return
  state.hiddenBranchRoots.add(cardId)
  try { localStorage.setItem(HIDDEN_BRANCH_ROOTS_KEY, JSON.stringify([...state.hiddenBranchRoots])) } catch { /* Storage may be disabled. */ }
  if (affected.has(state.selectedCardId)) state.selectedCardId = null
  if (affected.has(state.inspectorCardId)) {
    state.inspectorCardId = null
    state.inspectorOpening = false
  }
  state.error = ''
  invalidateCanvasGraph()
  render()
  document.querySelector('.canvas-viewport')?.focus({ preventScroll: true })
}

function canvasWorldBounds(margin = 0) {
  const viewport = document.querySelector('.canvas-viewport')
  if (!(viewport instanceof HTMLElement)) return null
  const width = viewport.clientWidth
  const height = viewport.clientHeight
  if (width === 0 || height === 0) return null
  return { left: -state.canvasCamera.x / state.zoom - margin,
    right: (width - state.canvasCamera.x) / state.zoom + margin,
    top: -state.canvasCamera.y / state.zoom - margin,
    bottom: (height - state.canvasCamera.y) / state.zoom + margin }
}

function cardIntersects(card, bounds) {
  return card.position.x + CARD_WIDTH >= bounds.left && card.position.x <= bounds.right
    && card.position.y + CARD_HEIGHT >= bounds.top && card.position.y <= bounds.bottom
}

// Throttle region planning independently of the camera's animation frame.
// Each pending plan reads the latest camera, so rapid panning drops old work.
function syncCanvasViewport({ immediate = false } = {}) {
  if (state.mode !== 'canvas' || !state.mapVisible || document.hidden || !canvasGraphCache) return
  if (immediate) {
    window.clearTimeout(regionTimer)
    regionTimer = 0
    planCanvasRegion()
  } else if (regionTimer === 0) {
    regionTimer = window.setTimeout(() => { regionTimer = 0; planCanvasRegion() }, REGION_TICK_MS)
  }
}

function planCanvasRegion() {
  if (state.mode !== 'canvas' || !state.mapVisible || document.hidden || state.dragging) return
  const bounds = canvasWorldBounds()
  const layer = document.querySelector('.cards-layer')
  if (!bounds || !(layer instanceof HTMLElement) || !canvasGraphCache) return
  const planKey = [canvasGraphCache.revision, state.zoom < OVERVIEW_ZOOM, state.selectedCardId, state.activeId,
    state.inspectorCardId, state.canvasGesture, state.draft?.kind, state.draft?.anchorId,
    ...['left', 'right', 'top', 'bottom'].map(side => Math.floor(bounds[side] / 128))].join('|')
  if (regionView?.planKey === planKey && regionDirtyCards.size === 0) {
    hydrateBodies()
    updateRegionStatus()
    return
  }
  window.clearTimeout(regionWorkTimer)
  regionWorkTimer = 0
  const generation = ++regionGeneration
  const expanded = { left: bounds.left - REGION_MARGIN, right: bounds.right + REGION_MARGIN,
    top: bounds.top - REGION_MARGIN, bottom: bounds.bottom + REGION_MARGIN }
  const nearby = canvasGraphCache.index.query(expanded)
  const cx = (bounds.left + bounds.right) / 2
  const cy = (bounds.top + bounds.bottom) / 2
  const distance = card => (card.position.x + CARD_WIDTH / 2 - cx) ** 2 + (card.position.y + CARD_HEIGHT / 2 - cy) ** 2
  nearby.sort((a, b) => Number(cardIntersects(b, bounds)) - Number(cardIntersects(a, bounds)) || distance(a) - distance(b))
  const overview = state.zoom < OVERVIEW_ZOOM
  const limit = overview ? MAP_OVERVIEW_CARDS : MAP_DETAIL_CARDS
  const wanted = nearby.slice(0, limit)
  const ids = new Set(wanted.map(card => card.id))
  regionView = { planKey, overview, cards: wanted, ids, bounds, total: nearby.length, queue: [], prefetch: [] }
  for (const [id, element] of regionElements) {
    if (!element.isConnected || !ids.has(id)) {
      element.remove()
      regionElements.delete(id)
      state.mountedCardIds.delete(id)
      regionDirtyCards.delete(id)
    }
  }
  // Reuse live DOM after shell renders and discard references from old views.
  for (const element of layer.querySelectorAll('.thread-card[data-thread]')) {
    const id = element.dataset.cardId
    if (!ids.has(id)) { element.remove(); state.mountedCardIds.delete(id); continue }
    regionElements.set(id, element)
    state.mountedCardIds.add(id)
  }
  for (const card of wanted) {
    const element = regionElements.get(card.id)
    if (element) {
      // New card contents can mount in batches, but move existing cards now
      // so the reflow and connector endpoints become visible together.
      const left = `${card.position.x}px`, top = `${card.position.y}px`
      if (element.style.left !== left) element.style.left = left
      if (element.style.top !== top) element.style.top = top
    }
    const stamp = `${canvasGraphCache.revision}:${overview}:${card.id === state.selectedCardId}`
    if (!element || element.dataset.regionStamp !== stamp || regionDirtyCards.has(card.id)) regionView.queue.push(card.id)
  }
  if (!overview && !state.canvasGesture) {
    const prefetchBounds = { left: bounds.left - REGION_PREFETCH_MARGIN, right: bounds.right + REGION_PREFETCH_MARGIN,
      top: bounds.top - REGION_PREFETCH_MARGIN, bottom: bounds.bottom + REGION_PREFETCH_MARGIN }
    regionView.prefetch = canvasGraphCache.index.query(prefetchBounds).filter(card => !ids.has(card.id))
      .sort((a, b) => distance(a) - distance(b)).slice(0, 12)
  }
  refreshRegionConnectors()
  hydrateBodies()
  updateRegionStatus()
  regionWorkTimer = window.setTimeout(() => mountRegionBatch(generation), 0)
}

function patchElementHtml(element, html) {
  const template = document.createElement('template')
  template.innerHTML = html
  const next = template.content.firstElementChild
  morphFrozenRoot = morphFrozenRootOfDocument()
  try { return morphNode(element, next) } finally { morphFrozenRoot = null }
}

function mountRegionBatch(generation) {
  if (generation !== regionGeneration || !regionView || state.mode !== 'canvas' || !state.mapVisible || document.hidden) return
  regionWorkTimer = 0
  const layer = document.querySelector('.cards-layer')
  if (!(layer instanceof HTMLElement)) return
  const started = performance.now()
  let count = 0
  while (regionView.queue.length > 0 && count < (regionView.overview ? 20 : 6)) {
    if (count > 0 && performance.now() - started >= 6) break
    const id = regionView.queue.shift()
    const card = state.canvasCardsById.get(id)
    if (!card) continue
    const html = conversationCard(card, state.canvasGraph, regionView.overview)
    let element = regionElements.get(id)
    if (element?.isConnected) {
      const scroll = element.querySelector('.thread-answer')?.scrollTop ?? 0
      element = patchElementHtml(element, html)
      const answer = element.querySelector('.thread-answer')
      if (answer) answer.scrollTop = scroll
    } else {
      const template = document.createElement('template')
      template.innerHTML = html
      element = template.content.firstElementChild
      layer.appendChild(element)
    }
    element.dataset.regionStamp = `${canvasGraphCache.revision}:${regionView.overview}:${card.id === state.selectedCardId}`
    regionElements.set(id, element)
    state.mountedCardIds.add(id)
    regionDirtyCards.delete(id)
    count++
  }
  updateRegionStatus()
  if (regionView.queue.length > 0) regionWorkTimer = window.setTimeout(() => mountRegionBatch(generation), 16)
}

function mergeConnectorMarkup(parents, targetId, position, { highlighted = false, draft = false, inView } = {}) {
  // Upper source enters the upper port, even when the user selected it last.
  const ordered = [...parents].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
  return ordered.map((parent, index) => {
    if (inView && !inView(parent)) return ''
    const port = ordered.length < 2 ? 0 : index === 0 ? -12 : 12
    return `<path data-morph-key="merge:${escapeHtml(parent.id)}:${escapeHtml(targetId)}" class="merge-connector${highlighted ? ' is-merge-highlighted' : ''}${draft ? ' draft-connector' : ''}" data-from="${escapeHtml(parent.id)}" data-to="${escapeHtml(targetId)}" data-merge-port="${port}" d="${connectorPath(parent.position, position, port)}"></path>`
  }).join('')
}

function regionMergeConnectorMarkup(region, byId, selectedId) {
  const inView = card => region.ids.has(card.id) && cardIntersects(card, region.bounds)
  const draw = (card, highlighted = false) => {
    if (!card?.merge || card.merge.detached || (!highlighted && !inView(card))) return ''
    const parents = card.merge.sourceIds.map(id => byId.get(id)).filter(Boolean)
    return mergeConnectorMarkup(parents, card.id, card.position, { highlighted, inView: highlighted ? undefined : inView })
  }
  // Don't draw long cross-map connectors by default. Selection emphasizes
  // just this merge's two inputs, even when a source needs a pan to reach it.
  return region.cards.filter(card => card.id !== selectedId).map(card => draw(card)).join('') + draw(byId.get(selectedId), true)
}

function refreshRegionConnectors() {
  const svg = document.querySelector('.connectors')
  if (!svg || !regionView) return
  const placement = inspectorFollowupDraft() === null ? draftPlacement(state.canvasCards) : null
  const draftParents = placement?.parents ?? (placement ? [placement.parent] : [])
  const linksKey = JSON.stringify([canvasGraphCache.revision, regionView.planKey, state.activeId, state.selectedCardId,
    typeof connectorCardWidth === 'function' ? connectorCardWidth() : CARD_WIDTH, [...regionView.ids],
    draftParents.map(card => [card.id, card.position.x, card.position.y]), placement?.position])
  if (svg.dataset.regionLinksKey === linksKey) return
  svg.dataset.regionLinksKey = linksKey
  const edges = new Set()
  const links = []
  const add = id => {
    if (edges.has(id) || links.length >= 640) return
    edges.add(id)
    const card = state.canvasCardsById.get(id)
    const parent = state.canvasCardsById.get(card?.parentId)
    if (!card || !parent) return
    const active = card.dshThreadId === state.activeId && parent.dshThreadId === state.activeId
    links.push(`<path data-morph-key="${escapeHtml(card.id)}" class="${active ? 'active-connector' : ''}" data-from="${escapeHtml(parent.id)}" data-to="${escapeHtml(card.id)}" d="${connectorPath(parent.position, card.position)}"></path>`)
  }
  for (const card of regionView.cards) {
    add(card.id)
    for (const child of canvasGraphCache.children.get(card.id) ?? []) {
      if (regionView.ids.has(child)) add(child)
      if (links.length >= 640) break
    }
  }
  links.push(regionMergeConnectorMarkup(regionView, state.canvasCardsById, state.selectedCardId))
  if (placement?.parents) links.push(mergeConnectorMarkup(draftParents, 'draft', placement.position, { highlighted: true, draft: true }))
  else for (const parent of draftParents) links.push(`<path class="draft-connector" data-from="${escapeHtml(parent.id)}" data-to="draft" d="${connectorPath(parent.position, placement.position)}"></path>`)
  // SVG parsing needs the SVG namespace, which a bare HTML template lacks.
  const template = document.createElement('template')
  template.innerHTML = `<svg>${links.join('')}</svg>`
  morphChildren(svg, template.content.firstElementChild)
  cacheCardConnectors()
}

function updateCardActivitySessions(field, sessionIds) {
  if (!Array.isArray(sessionIds) || !state.mapVisible || document.hidden) return
  const previous = state[field]
  const next = new Set(sessionIds.filter(id => typeof id === 'string' && id !== ''))
  if (previous.size === next.size && [...next].every(id => previous.has(id))) return
  state[field] = next
  if (state.mode !== 'canvas' || !canvasGraphCache) return
  let changed = false
  for (const card of canvasGraphCache.latestByThread.values()) {
    if (regionElements.has(card.id) && previous.has(card.dshSessionId) !== next.has(card.dshSessionId)) {
      regionDirtyCards.add(card.id)
      changed = true
    }
  }
  // Refresh the affected faces in place, leaving the reader/draft/camera alone.
  if (changed) syncCanvasViewport()
}

function updateRegionStatus() {
  const status = document.querySelector('.region-status')
  if (!status) return
  if (!regionView || state.inspectorCardId !== null) {
    status.hidden = true
    return
  }
  // Mounting and prefetch are routine during pan, zoom, and projection. Only
  // surface notices that explain a limit or give the user a recovery action.
  let unavailable = false
  for (const entry of bodyLoader.wanted.values()) {
    if (entry.priority === 2 || !bodyLoader.unavailable(entry.threadId, entry.seq, entry.revision)) continue
    if (bodyCache.get(entry.threadId, entry.seq, entry.revision) === undefined) { unavailable = true; break }
  }
  const limited = regionView.total > regionView.cards.length
  const message = unavailable ? '部分正文暂未加载，当前显示预览'
    : limited ? `当前区域显示 ${regionView.cards.length} 张卡片，请放大查看` : ''
  status.hidden = message === ''
  const label = status.querySelector('span')
  if (label.textContent !== message) label.textContent = message
  status.querySelector('button').hidden = !unavailable
}

function syncCanvasDraft() {
  const layer = document.querySelector('.cards-layer')
  if (!layer) return
  const previous = layer.querySelector('.draft-card')
  const inlineDraft = inspectorFollowupDraft()
  const inline = inlineDraft === null ? null : document.querySelector('.card-inspector > .inspector-draft')
  const effortHadFocus = document.activeElement?.matches('.draft-effort-select') && (inline ?? previous)?.contains(document.activeElement)
  let container = layer
  if (inline) {
    previous?.remove()
    // Patch just the composer, never the adjacent transcript/scroll owner.
    container = patchElementHtml(inline, renderInspectorDraft(inlineDraft))
  } else {
    const html = draftCard(state.canvasCards ?? [])
    if (!html) { previous?.remove(); return }
    if (previous) patchElementHtml(previous, html)
    else {
      const template = document.createElement('template')
      template.innerHTML = html
      layer.appendChild(template.content)
    }
  }
  const selection = state.draft?.modelSelection
  const select = container.querySelector('.draft-model-select')
  const value = draftModelValue(selection)
  if (select instanceof HTMLSelectElement && select.value !== value) select.value = value
  // Updating an existing option's selected attribute need not reset the
  // browser's live value after an earlier manual choice.
  const effortSelect = container.querySelector('.draft-effort-select')
  const effort = selection?.reasoningEffort ?? ''
  if (effortSelect instanceof HTMLSelectElement) {
    if (effortSelect.value !== effort) effortSelect.value = effort
  } else if (effortHadFocus && select instanceof HTMLSelectElement) {
    select.focus({ preventScroll: true })
  }
}

function canvasScopeControls(threads) {
  const focused = state.focusedThreadId !== null
  const canFocus = threads.some(thread => thread.id === state.activeId)
  return `<div class="canvas-control-group canvas-scope-controls" role="group" aria-label="地图显示范围"><button type="button" data-action="show-workspace" aria-pressed="${!focused}" ${state.draft !== null ? 'disabled' : ''}>全工作区</button><button type="button" data-action="focus-thread" aria-pressed="${focused}" title="只显示选中会话及其派生分支" ${!canFocus || state.draft !== null ? 'disabled' : ''}>聚焦会话</button></div>`
}

function canvasBottomControls() {
  return `<div class="canvas-bottom-controls" data-morph-key="canvas-bottom-controls">
    <div class="canvas-controls canvas-control-group canvas-tool-controls" role="group" aria-label="画布工具">
      <button type="button" data-action="canvas-tool" data-canvas-tool="select" aria-pressed="${canvasTool === 'select'}" aria-label="选择与阅读" title="选择与阅读（V）"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m3 2 10 6-4.5 1L7 13Z"/></svg></button>
      <button type="button" data-action="canvas-tool" data-canvas-tool="pan" aria-pressed="${canvasTool === 'pan'}" aria-label="平移画布" title="平移画布（H）"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M5.5 8V4a1 1 0 0 1 2 0v3M7.5 7V2.5a1 1 0 0 1 2 0V7M9.5 7V3.5a1 1 0 0 1 2 0V8M11.5 7a1 1 0 0 1 2 0v3c0 2.5-1.5 4-4 4h-1c-1.3 0-2.3-.7-3-1.7L2.7 9a1 1 0 0 1 1.5-1.3L5.5 9"/></svg></button>
    </div>
    <div class="canvas-controls canvas-control-group canvas-view-controls" role="group" aria-label="定位与缩放">
      <button type="button" data-action="focus-active" title="居中选中卡片或当前会话（F）" aria-label="定位选中卡片或当前会话"><svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="8" cy="8" r="3.2"/><path d="M8 1.5v2.6M8 11.9v2.6M1.5 8h2.6M11.9 8h2.6"/></svg></button>
      <span class="canvas-control-divider" aria-hidden="true"></span>
      <button type="button" data-action="zoom-out" aria-label="缩小" title="缩小（−）"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 8h9"/></svg></button>
      <button type="button" data-morph-key="canvas-zoom-menu" data-canvas-menu="zoom" class="canvas-zoom-label" title="缩放与适配" aria-label="缩放 ${Math.round(state.zoom * 100)}%，打开缩放与适配菜单" aria-haspopup="menu" aria-controls="synapse-canvas-zoom-menu" aria-expanded="${activeCanvasMenu?.kind === 'zoom'}"><span data-canvas-zoom-value>${Math.round(state.zoom * 100)}%</span><svg class="canvas-menu-chevron" aria-hidden="true" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4"/></svg></button>
      <button type="button" data-action="zoom-in" aria-label="放大" title="放大（+）"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9"/></svg></button>
    </div>
  </div>`
}

function renderCanvas() {
  const threads = visibleThreads(state.workspace?.threads ?? [])
  if (threads.length === 0 && state.draft?.kind !== 'new') {
    clearViewCaches()
    state.inspectorCardId = null
    state.inspectorOpening = false
    return `<section class="empty-canvas"><strong>当前工作目录还没有 DSH 对话。</strong><p>点击新会话，在画布中输入第一条消息。</p><div><button class="primary" type="button" data-action="create-session">新建会话</button></div></section>`
  }
  ensureCanvasGraph(threads)
  const cards = state.canvasCards
  if (state.inspectorCardId !== null && !canvasGraphCache.scopeCardIds.has(state.inspectorCardId)) {
    state.inspectorCardId = null
    state.inspectorOpening = false
  }
  if (!state.canvasViewInitialized) {
    state.canvasCamera = initialCanvasCamera(cards)
    state.canvasViewInitialized = true
    // The viewport is not laid out yet while renderCanvas builds its HTML;
    // center the focused card once the DOM is mounted (render tail).
    state.canvasNeedsCenter = true
  }
  const inspector = state.inspectorCardId === null ? '' : renderCardInspector(canvasGraphCache.allById.get(state.inspectorCardId))
  const inspectorDivider = inspector === '' ? '' : '<div class="card-inspector-divider" data-morph-key="card-inspector-divider" role="separator" tabindex="0" aria-orientation="vertical" aria-label="阅读面板宽度" title="拖动或按左右方向键调整阅读面板宽度"></div>'
  const focusedThread = threads.find(thread => thread.id === state.focusedThreadId)
  const focusLabel = focusedThread === undefined ? '' : `<div class="canvas-focus-label" title="${escapeHtml(threadListTitle(focusedThread))}"><strong>聚焦：${escapeHtml(threadListTitle(focusedThread))}</strong><span>含派生分支</span></div>`
  const focusEmpty = cards.length !== 0 || state.draft !== null ? ''
    : canvasGraphCache.hasHiddenInScope ? '<div class="canvas-focus-empty" role="status">当前范围的对话方框已隐藏，DSH 中的记录仍保留。</div>'
    : focusedThread === undefined ? '' : '<div class="canvas-focus-empty">该会话及其分支还没有可显示的对话。</div>'
  const locateMergeDraft = state.draft?.kind === 'merge' ? `<div class="canvas-control-group"><button type="button" data-action="locate-merge-draft">定位合并草稿</button><button type="button" data-action="cancel-draft" ${state.draft.sending ? 'disabled' : ''}>取消</button></div>` : ''
  const canvasTopControls = `<div class="canvas-controls canvas-top-controls" data-morph-key="canvas-top-controls">${canvasScopeControls(threads)}${typeof mergePickPrompt === 'function' ? mergePickPrompt() : ''}${locateMergeDraft}
    <button type="button" class="canvas-more-button" data-morph-key="canvas-more-menu" data-canvas-menu="more" title="更多画布操作" aria-label="更多画布操作" aria-haspopup="menu" aria-controls="synapse-canvas-more-menu" aria-expanded="${activeCanvasMenu?.kind === 'more'}"><svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="3" cy="8" r=".8"/><circle cx="8" cy="8" r=".8"/><circle cx="13" cy="8" r=".8"/></svg></button></div>`
  return `<section class="canvas-view" data-morph-key="canvas">${canvasTopControls}<div class="canvas-viewport" tabindex="0" role="region" aria-label="会话地图，按问号查看快捷键"><div class="canvas-content" style="transform:translate(${state.canvasCamera.x}px, ${state.canvasCamera.y}px) scale(${state.zoom})"><svg class="connectors" data-morph-key="links:${escapeHtml(state.workspace?.id ?? '')}" data-region-layer></svg><div class="cards-layer" data-morph-key="cards:${escapeHtml(state.workspace?.id ?? '')}" data-region-layer></div></div></div>${focusLabel}${focusEmpty}<div class="drag-merge-status" data-drag-merge-status data-morph-key="drag-merge-status" role="status" aria-live="polite" aria-atomic="true"></div><div class="region-status" hidden><span role="status"></span><button type="button" data-action="retry-bodies" hidden>重试</button></div>${canvasBottomControls()}${inspectorDivider}${inspector}</section>`
}

function isProcessMessage(message) {
  if (message.kind === 'tool' || message.kind === 'tool-result') return true
  return message.kind === 'assistant' && /(?:^|\n)\s*(?:bash|pwsh|powershell|web_search|web_fetch|browser|read_file|write_file)\s*\n\s*\{/.test(message.text)
}

function processSummary(text) {
  return text.replace(/\s+/g, ' ').trim().slice(0, 140) || '工具调用记录'
}

function bodyNotice(thread, message) {
  if (bodyLoader.unavailable(thread.id, message.sourceSeq, bodyRevision(message))) return '<p class="body-notice">当前显示预览。<button type="button" data-action="retry-bodies">重新加载正文</button></p>'
  if (message.previewOnly && !message.hydrated) return '<p class="body-notice">正在加载正文，当前显示预览。</p>'
  if ((message.hydrated && message.truncated) || message.processTruncated || message.process?.length > 12) return '<p class="body-notice">内容较长，已显示部分正文或工具记录。请在 DSH 中查看完整内容。</p>'
  return ''
}

function threadMessage(thread, message) {
  const isUser = message.kind === 'user'
  const label = isUser ? '你' : message.kind === 'assistant' ? 'DSH' : message.kind === 'error' ? '错误' : '记录'
  const branch = message.kind === 'assistant' && Number.isInteger(message.sourceSeq)
    ? `<button class="message-branch" data-action="open-branch" data-thread="${thread.id}" data-seq="${message.sourceSeq}" title="从此回答创建分支"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M4.5 3v6a2.5 2.5 0 0 0 2.5 2.5H12"/><circle cx="4.5" cy="3" r="1.5"/><circle cx="11.5" cy="12" r="1.5"/></svg>分支</button>`
    : ''
  const messageId = `${thread.id}:${message.sourceSeq ?? `${message.kind}:${message.at}`}`
  const collapsible = isProcessMessage(message)
  const expanded = state.expandedMessageIds.has(messageId)
  const fold = collapsible ? `<button class="message-fold" data-action="toggle-message" data-message="${escapeHtml(messageId)}" aria-label="${expanded ? '收起过程记录' : '展开过程记录'}" title="${expanded ? '收起' : '展开'}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5"/></svg></button>` : ''
  const process = Array.isArray(message.process) && message.process.length > 0 ? message.process : null
  const body = message.pending && message.text === '' ? '<p class="message-streaming"><span class="streaming-dot"></span>正在回复</p>'
    : `${collapsible && !expanded ? `<p class="message-summary">${escapeHtml(processSummary(message.text))}</p>` : renderMarkdown(message.text, !message.pending)}${message.pending ? '<p class="message-streaming"><span class="streaming-dot"></span>正在回复</p>' : ''}${process === null ? '' : processRecords(process, messageId)}${bodyNotice(thread, message)}`
  const avatar = isUser ? '' : '<span class="message-avatar" aria-hidden="true"></span>'
  return `<article class="message message-${message.kind}${message.pending ? ' message-pending' : ''}${collapsible ? ' message-collapsible' : ''}${expanded ? ' expanded' : ''}" data-message-seq="${Number.isInteger(message.sourceSeq) ? message.sourceSeq : ''}"><header>${avatar}<span class="message-role">${label}</span><time>${formatTime(message.at)}</time>${branch}${fold}</header><div class="message-body">${body}</div></article>`
}

/**
 * Stored process entries carry a `status` (`pending` / `done` / `failed`);
 * records folded in from a v3-era message still carry `error` / `result`. Read
 * both shapes, otherwise a finished tool renders as a failure only because the
 * newer shape has no `error` key at all (`undefined !== null`).
 */
function processState(entry) {
  if (entry.status === 'failed') return 'failed'
  if (entry.status === 'pending') return 'pending'
  if (entry.status === 'done') return 'done'
  if (typeof entry.error === 'string') return entry.error === '' ? (entry.result === null || entry.result === undefined ? 'pending' : 'done') : 'failed'
  if (entry.error !== null && entry.error !== undefined) return 'failed'
  return entry.result === null || entry.result === undefined ? 'pending' : 'done'
}

function processRecords(process, messageId) {
  const key = `${messageId}:process`
  const expanded = state.expandedMessageIds.has(key)
  const entries = expanded ? process.slice(0, 12).map((entry, index) => {
    const entryKey = `${key}:${index}`
    const entryExpanded = state.expandedMessageIds.has(entryKey)
    const state_ = processState(entry)
    const status = state_ === 'failed' ? '失败' : state_ === 'pending' ? '等待结果' : '完成'
    const statusClass = state_ === 'failed' ? ' process-status-error' : state_ === 'pending' ? ' process-status-pending' : ' process-status-done'
    const argumentsHtml = entryExpanded && typeof entry.arguments === 'string' && entry.arguments !== '' ? `<pre class="process-args">${escapeHtml(entry.arguments.slice(0, 8192))}</pre>` : ''
    const outcomeHtml = !entryExpanded ? '' : state_ === 'failed' && typeof entry.error === 'string' && entry.error !== ''
      ? `<pre class="process-error">${escapeHtml(entry.error.slice(0, 8192))}</pre>`
      : typeof entry.result === 'string' && entry.result !== '' ? `<pre class="process-result">${escapeHtml(entry.result.slice(0, 8192))}</pre>` : ''
    const truncated = entry.truncated || ['arguments', 'result', 'error'].some(field => typeof entry[field] === 'string' && entry[field].length > 8192)
    return `<div class="process-entry${entryExpanded ? ' expanded' : ''}"><button class="process-entry-fold" data-action="toggle-message" data-message="${escapeHtml(entryKey)}"><span class="process-entry-name">${escapeHtml(entry.name)}</span><span class="process-status${statusClass}">${status}</span></button>${entryExpanded ? `<div class="process-entry-body">${argumentsHtml}${outcomeHtml}${truncated ? '<p class="body-notice">工具内容已截断，请在 DSH 中查看完整记录。</p>' : ''}</div>` : ''}</div>`
  }).join('') : ''
  return `<section class="process-records${expanded ? ' expanded' : ''}"><button class="process-records-fold" data-action="toggle-message" data-message="${escapeHtml(key)}"><span>${expanded ? '收起过程记录' : '过程记录'}</span><span class="process-count">${process.length}</span></button>${expanded ? entries : ''}</section>`
}

function messagesForCard(card) {
  const thread = canvasGraphCache?.threadById.get(card.dshThreadId) ?? state.workspace?.threads.find(item => item.id === card.dshThreadId)
  if (thread === undefined) return { thread: null, messages: [] }
  if (card.turnMessages) return { thread, messages: card.turnMessages.map(message => hydratedMessage(thread, message)) }
  const messages = messagesFor(thread, false)
  let turnIndex = -1
  let start = -1
  for (let index = 0; index < messages.length; index++) {
    if (messages[index].kind !== 'user') continue
    turnIndex += 1
    if (turnIndex === card.turnIndex) {
      start = index
      break
    }
  }
  if (start === -1) return { thread, messages: [] }
  const end = messages.findIndex((message, index) => index > start && message.kind === 'user')
  return { thread, messages: messages.slice(start, end === -1 ? undefined : end).map(message => hydratedMessage(thread, message)) }
}

function inspectorProcessEntries(messages) {
  const entries = []
  for (const message of messages) {
    if (entries.length >= 12) break
    if (Array.isArray(message.process)) {
      entries.push(...message.process.slice(0, 12 - entries.length).map(entry => ({ ...entry })))
      continue
    }
    if (message.kind === 'tool') {
      entries.push({ name: processSummary(message.text), arguments: message.text, status: 'pending' })
      continue
    }
    if (message.kind === 'tool-result') {
      const previous = entries.at(-1)
      if (previous !== undefined && processState(previous) === 'pending') {
        previous.status = 'done'
        previous.result = message.text
      } else entries.push({ name: '工具结果', arguments: null, status: 'done', result: message.text })
    }
  }
  return entries
}

const transcriptCursor = /^\d{1,16}:\d{1,16}:\d{1,16}$/
let activeTranscriptReader = null

function renderTranscriptToolbar(thread) {
  return `<div class="transcript-toolbar" data-transcript-toolbar data-morph-key="transcript-toolbar:${escapeHtml(thread.id)}"><div class="transcript-status"><span role="status">正在加载最新消息…</span><button type="button" hidden>重试</button></div><nav class="transcript-navigation" aria-label="会话跳转"><button type="button" data-transcript-edge="start">跳到开头</button><button type="button" data-transcript-edge="latest">跳到最新</button></nav></div>`
}

function renderTranscriptReader(thread, card = null, selection = 0) {
  const question = card?.questionMessage?.sourceSeq
  const answer = (card?.answer ?? card?.error)?.sourceSeq
  const target = card === null ? '' : `${selection}:${card.id}`
  return `<div class="transcript-reader" data-morph-key="transcript:${escapeHtml(thread.id)}" data-transcript-owned data-transcript-thread="${escapeHtml(thread.id)}" data-transcript-session="${escapeHtml(thread.dshSessionId)}" data-transcript-selection="${escapeHtml(target)}" data-transcript-question="${Number.isSafeInteger(question) && question >= 0 ? question : ''}" data-transcript-answer="${Number.isSafeInteger(answer) && answer >= 0 ? answer : ''}"><div class="transcript-flow" aria-label="完整对话"></div><div class="transcript-live" hidden></div></div>`
}

function releaseTranscriptReader() {
  const reader = activeTranscriptReader
  activeTranscriptReader = null
  reader?.controller?.abort()
  reader?.resize?.disconnect()
  reader?.listeners.abort()
  if (reader?.frame) window.cancelAnimationFrame(reader.frame)
  if (reader?.liveFrame) window.cancelAnimationFrame(reader.liveFrame)
}

function queueTranscriptLive(sessionId) {
  const reader = activeTranscriptReader
  if (reader?.thread.dshSessionId !== sessionId || reader.liveFrame) return
  reader.liveFrame = window.requestAnimationFrame(() => {
    reader.liveFrame = 0
    if (activeTranscriptReader === reader && reader.element.isConnected) syncTranscriptLive(reader)
  })
}

function transcriptSelection(reader) {
  const { transcriptQuestion, transcriptAnswer } = reader.element.dataset
  return [transcriptQuestion, transcriptAnswer].filter(value => value !== '')
}

function syncTranscriptSelection(reader) {
  const selected = transcriptSelection(reader)
  for (const node of reader.selected) node.classList.remove('transcript-selected')
  reader.selected = []
  for (const seq of selected) {
    const node = reader.flow.querySelector(`[data-message-seq="${CSS.escape(seq)}"]`)
    if (node) { node.classList.add('transcript-selected'); reader.selected.push(node) }
  }
}

function appendTranscriptParts(reader, parts, { prepend = false } = {}) {
  const fragment = document.createDocumentFragment()
  let lastSeq = prepend ? null : reader.lastSeq
  let lastBody = prepend ? null : reader.lastBody
  for (const part of parts) {
    if (lastSeq !== part.seq) {
      const article = document.createElement('article')
      article.className = `message message-${part.kind}${part.inherited ? ' transcript-inherited' : ''}`
      article.dataset.messageSeq = String(part.seq)
      const label = part.kind === 'user' ? '你' : part.kind === 'assistant' ? 'DSH' : '记录'
      // The right panel's footer acts on the selected card. The standalone
      // detail view keeps per-reply branching, including earlier replies.
      const branch = reader.branchControls && part.kind === 'assistant' && Number.isSafeInteger(part.seq)
        ? `<button type="button" class="message-branch" data-action="open-branch" data-thread="${escapeHtml(reader.thread.id)}" data-seq="${part.seq}">分支</button>` : ''
      article.innerHTML = `<header><span class="message-role">${label}</span>${part.inherited ? '<span class="transcript-inherited-label">继承</span>' : ''}${part.at === null ? '' : `<time>${escapeHtml(formatTime(part.at))}</time>`}${branch}</header><div class="message-body"></div>`
      lastBody = article.lastElementChild
      lastSeq = part.seq
      fragment.append(article)
    }
    if (part.continued && lastBody.lastElementChild?.classList.contains('transcript-verbatim')) {
      lastBody.lastElementChild.append(document.createTextNode(part.text))
      continue
    }
    const block = document.createElement('div')
    if (part.attachment !== undefined) {
      block.className = 'transcript-attachment'
      block.textContent = part.attachment === 'image' ? '图片附件 · 在 DSH 中查看' : '文件附件 · 在 DSH 中查看'
    } else if (part.verbatim || part.kind === 'error') {
      block.className = 'transcript-verbatim'
      block.textContent = part.text
    } else block.innerHTML = renderMarkdown(part.text, false)
    if (part.continued) block.dataset.transcriptContinuation = 'true'
    lastBody.append(block)
  }
  if (prepend) {
    const first = reader.flow.firstElementChild
    if (first && Number(first.dataset.messageSeq) === lastSeq) {
      // Keep the existing row if the page boundary falls inside its message.
      const body = first.lastElementChild
      const firstBlock = body.firstElementChild
      const lastBlock = lastBody.lastElementChild
      if (firstBlock?.dataset.transcriptContinuation && lastBlock?.classList.contains('transcript-verbatim')) {
        firstBlock.prepend(...lastBlock.childNodes)
        if (!lastBlock.dataset.transcriptContinuation) delete firstBlock.dataset.transcriptContinuation
        lastBlock.remove()
      }
      body.prepend(...lastBody.children)
      fragment.lastElementChild.remove()
    }
    reader.flow.prepend(fragment)
    if (reader.lastSeq === null) { reader.lastSeq = lastSeq; reader.lastBody = lastBody }
  } else {
    reader.flow.append(fragment)
    reader.lastSeq = lastSeq
    reader.lastBody = lastBody
  }
  syncTranscriptSelection(reader)
}

function setTranscriptStatus(reader, message, retry = false) {
  if (reader.statusText.textContent !== message) reader.statusText.textContent = message
  reader.retry.hidden = !retry
}

function needsTranscriptTail(reader) {
  return reader.checkedTailRevision !== reader.tailRevision
    || reader.refreshTo > Math.max(reader.through ?? -1, reader.checkedProjectionSeq)
}

function invalidateTranscriptTail(sessionId) {
  const reader = activeTranscriptReader
  if (reader?.thread.dshSessionId !== sessionId) return
  // A terminal status can be present in the log without creating a new map
  // card or advancing the map's message sequence.
  reader.tailRevision += 1
  scheduleTranscriptPage(reader)
}

function transcriptRemaining(reader) {
  // The inspector may show a separate tool log below the conversation.
  // Jump to the end of the messages, not the end of that tool log.
  return reader.element.getBoundingClientRect().bottom - reader.scroll.getBoundingClientRect().top
    - reader.scroll.clientTop - reader.scroll.clientHeight
}

function setTranscriptScroll(reader, top) {
  reader.scroll.scrollTop = Math.max(0, top)
  reader.scrollTop = reader.scroll.scrollTop
}

function scrollTranscriptEnd(reader) {
  setTranscriptScroll(reader, reader.scroll.scrollTop + transcriptRemaining(reader))
}

function locateTranscriptQuestion(reader) {
  const row = reader.flow.querySelector(`[data-message-seq="${CSS.escape(reader.anchor)}"]`)
  if (!row) return
  // Align within this scrollport only; scrollIntoView can also move the map.
  const offset = row.getBoundingClientRect().top - reader.scroll.getBoundingClientRect().top - reader.scroll.clientTop
  setTranscriptScroll(reader, reader.scroll.scrollTop + offset - 8)
}

function transcriptFlowEnd(reader) {
  return reader.flow.getBoundingClientRect().bottom - reader.scroll.getBoundingClientRect().top + reader.scroll.scrollTop
}

function nearTranscriptEnd(reader) {
  const remaining = transcriptRemaining(reader)
  // Short conversations already fit without scrolling. Do not follow once
  // the reader has scrolled beyond the transcript into the inspector's tools.
  return remaining <= 48 && (remaining >= -48 || reader.scroll.scrollTop === 0)
}

function syncTranscriptLive(reader) {
  const thread = reader.thread
  const show = reader.through !== null && reader.next === null && !reader.error && !needsTranscriptTail(reader)
  const pending = show && state.pendingReplies.has(thread.dshSessionId)
    ? messagesFor(thread, false).filter(message => message.pending) : []
  const live = show ? state.liveReplies.get(thread.dshSessionId) : undefined
  if (live?.running && !pending.some(message => message.kind === 'assistant')) pending.push({ kind: 'assistant', text: live.text, pending: true })
  const html = pending.map(message => {
    // Partial model streams are not a durable transcript page. Keep transient
    // rendering small; settlement restores the original text from the reader.
    const text = message.text?.slice(0, 8192) ?? ''
    const progress = message.kind === 'assistant' ? '<p class="message-streaming">正在回复…</p>' : ''
    return `<article class="message message-${message.kind} message-pending"><header><span class="message-role">${message.kind === 'user' ? '你' : 'DSH'}</span></header><div class="message-body">${renderMarkdown(text, false)}${progress}</div></article>`
  }).join('')
  if (reader.liveHtml !== html) {
    const stick = reader.through !== null && reader.followLatest && nearTranscriptEnd(reader)
    reader.liveHtml = html
    morphInto(reader.live, html)
    reader.live.hidden = html === ''
    if (stick) scrollTranscriptEnd(reader)
  }
}

function scheduleTranscriptPage(reader) {
  if (reader.frame || reader.error || reader.controller || !reader.element.isConnected) return
  if (reader.through !== null && reader.prev === null && reader.next === null && !needsTranscriptTail(reader)) return
  reader.frame = window.requestAnimationFrame(() => {
    reader.frame = 0
    if (activeTranscriptReader !== reader || !state.mapVisible || document.hidden || !reader.element.isConnected) return
    if (reader.scroll.closest('.card-inspector.is-closing')) return
    if (reader.through === null) {
      void loadTranscriptPage(reader, reader.mode === 'anchor' ? 'anchor' : reader.mode === 'start' ? 'forward' : 'backward')
      return
    }
    if (reader.scroll.clientHeight === 0) return
    const remaining = transcriptRemaining(reader)
    // Keep a newly located turn still. Fill only if the loaded content cannot
    // be scrolled down at all, or once the reader moves down on purpose.
    const allowForward = reader.mode !== 'anchor' || reader.anchorCanPageForward || remaining <= 0
    if (allowForward && (reader.next !== null || needsTranscriptTail(reader)) && remaining <= reader.scroll.clientHeight + 240) {
      void loadTranscriptPage(reader, 'forward')
    } else if (reader.prev !== null && reader.scroll.scrollTop <= 180) void loadTranscriptPage(reader, 'backward')
  })
}

async function loadTranscriptPage(reader, direction) {
  if (reader.controller || reader.error || activeTranscriptReader !== reader) return
  const initial = reader.through === null
  const backward = direction === 'backward'
  const anchored = direction === 'anchor'
  const pinnedThrough = backward ? reader.historyThrough : reader.next !== null ? reader.through : null
  const anticipatedSeq = reader.refreshTo
  const anticipatedTailRevision = reader.tailRevision
  const cursor = anchored ? null : backward ? reader.prev : reader.next ?? (initial ? '0:0:0' : `${reader.through + 1}:0:0`)
  const url = new URL('../api/synapse/transcript', document.baseURI)
  url.searchParams.set('sessionId', reader.thread.dshSessionId)
  if (anchored) url.searchParams.set('anchor', reader.anchor)
  if (backward) url.searchParams.set('direction', 'backward')
  if (cursor !== null) url.searchParams.set('cursor', cursor)
  if (pinnedThrough !== null) url.searchParams.set('through', String(pinnedThrough))
  const controller = new AbortController()
  reader.controller = controller
  const isCurrent = () => activeTranscriptReader === reader && reader.controller === controller && reader.element.isConnected
  const timer = window.setTimeout(() => controller.abort(), 20_000)
  setTranscriptStatus(reader, anchored ? '正在定位所选问答…' : backward ? initial ? '正在加载最新消息…' : '正在加载更早消息…' : '正在加载对话消息…')
  try {
    // Same-origin iframe requests use Connection's existing HttpOnly cookie.
    // Resolve above /synapse/ to preserve a proxy's mount prefix.
    const response = await fetch(url, { signal: controller.signal, credentials: 'same-origin', cache: 'no-store' })
    const page = await response.json().catch(() => null)
    if (!isCurrent()) return
    if (response.status === 401 || response.status === 403) throw new Error('请从已登录的 DSH 页面打开 Synapse 后重试。')
    if (anchored && response.status === 409) {
      resetTranscriptWindow(reader, 'latest')
      reader.anchorUnavailable = true
      scheduleTranscriptPage(reader)
      return
    }
    if (!response.ok) throw Object.assign(new Error(page?.error ?? '无法加载 DSH 会话。'), { status: response.status })
    const continuations = anchored ? [page?.prev, page?.next] : [backward ? page?.prev : page?.next]
    if (!Array.isArray(page?.parts) || !Number.isSafeInteger(page.through) || page.through < -1
      || (pinnedThrough !== null && page.through !== pinnedThrough)
      || continuations.some(value => value !== null && (typeof value !== 'string' || !transcriptCursor.test(value) || value === cursor))
      || (anchored && !page.parts.some(part => part.kind === 'user' && String(part.seq) === reader.anchor))) {
      throw new Error('会话读取返回了无效的记录。')
    }
    const empty = reader.lastSeq === null
    const stayAtEnd = !initial && !backward && reader.followLatest && nearTranscriptEnd(reader)
    const scrollTopBefore = reader.scroll.scrollTop
    const flowEndBefore = backward && !empty ? transcriptFlowEnd(reader) : 0
    appendTranscriptParts(reader, page.parts, { prepend: backward })
    if (anchored) {
      reader.through = reader.historyThrough = page.through
      reader.prev = page.prev
      reader.next = page.next
    } else if (backward) {
      reader.prev = page.prev
      if (initial) reader.through = reader.historyThrough = page.through
    } else {
      // A stale projection must not trigger an endless empty tail request.
      if (pinnedThrough === null && reader.through === page.through) reader.checkedProjectionSeq = anticipatedSeq
      reader.next = page.next
      reader.through = page.through
    }
    if (pinnedThrough === null) reader.checkedTailRevision = anticipatedTailRevision
    syncTranscriptLive(reader)
    const status = reader.anchorUnavailable ? '未找到所选问答，已显示会话消息。'
      : reader.selectionKey && !reader.anchor ? '所选提问尚无可定位的记录。'
      : reader.next !== null && reader.prev !== null ? '上下滚动可阅读其他消息'
      : reader.next !== null ? '向下滚动可继续阅读'
      : reader.prev !== null ? '向上滚动可查看更早消息'
      : reader.lastSeq === null ? '暂无对话消息' : ''
    setTranscriptStatus(reader, status)
    if (anchored) locateTranscriptQuestion(reader)
    else if ((backward && empty) || stayAtEnd) scrollTranscriptEnd(reader)
    else if (backward) {
      // Preserve the same text inside the scroll area even if the toolbar's
      // status changes height and moves the whole scroll area on screen.
      setTranscriptScroll(reader, scrollTopBefore + transcriptFlowEnd(reader) - flowEndBefore)
    }
  } catch (error) {
    if (!isCurrent()) return
    reader.error = direction
    reader.restart = error?.status === 409
    setTranscriptStatus(reader, controller.signal.aborted ? '会话读取超时。' : (error?.message || '会话读取失败。'), true)
  } finally {
    window.clearTimeout(timer)
    if (reader.controller === controller) {
      reader.controller = null
      if (activeTranscriptReader === reader) scheduleTranscriptPage(reader)
    }
  }
}

function resetTranscriptWindow(reader, mode) {
  reader.controller?.abort()
  reader.controller = null
  if (reader.frame) window.cancelAnimationFrame(reader.frame)
  reader.frame = 0
  reader.mode = mode
  reader.anchorUnavailable = false
  reader.anchorCanPageForward = false
  reader.followLatest = mode === 'latest'
  reader.error = reader.restart = false
  reader.through = reader.historyThrough = reader.next = reader.prev = reader.lastSeq = reader.lastBody = null
  reader.checkedProjectionSeq = -1
  reader.tailRevision = reader.checkedTailRevision = 0
  reader.selected = []
  reader.flow.replaceChildren()
  reader.live.replaceChildren()
  reader.liveHtml = ''
  reader.live.hidden = true
  setTranscriptScroll(reader, 0)
  setTranscriptStatus(reader, mode === 'anchor' ? '正在定位所选问答…' : mode === 'latest' ? '正在加载最新消息…' : '正在加载会话开头…')
}

function jumpTranscript(reader, mode) {
  if (reader.through !== null && !reader.error) {
    if (mode === 'start' && reader.prev === null) {
      reader.mode = 'start'
      reader.followLatest = false
      setTranscriptScroll(reader, 0)
      scheduleTranscriptPage(reader)
      return
    }
    if (mode === 'latest' && reader.next === null && !needsTranscriptTail(reader)) {
      reader.mode = 'latest'
      reader.followLatest = true
      scrollTranscriptEnd(reader)
      return
    }
  }
  resetTranscriptWindow(reader, mode)
  scheduleTranscriptPage(reader)
}

function syncTranscriptReader() {
  const element = state.mapVisible && !document.hidden ? document.querySelector('[data-transcript-owned]') : null
  const thread = element && state.workspace?.threads.find(item => item.id === element.dataset.transcriptThread && item.dshSessionId === element.dataset.transcriptSession)
  const scroll = element?.closest('.card-inspector-scroll, .detail-scroll')
  const toolbar = scroll?.previousElementSibling
  const status = toolbar?.querySelector('.transcript-status')
  if (!thread || !status) { releaseTranscriptReader(); return }
  if (activeTranscriptReader?.element !== element || activeTranscriptReader.toolbar !== toolbar) {
    releaseTranscriptReader()
    const reader = { element, thread, scroll, toolbar, statusText: status.querySelector('span'), retry: status.querySelector('button'),
      flow: element.querySelector('.transcript-flow'), live: element.querySelector('.transcript-live'),
      branchControls: state.mode === 'thread', selectionKey: null, listeners: new AbortController() }
    const events = { signal: reader.listeners.signal }
    reader.scroll.addEventListener('scroll', () => {
      const top = reader.scroll.scrollTop
      const movedDown = top > reader.scrollTop
      reader.scrollTop = top
      if (movedDown) reader.anchorCanPageForward = true
      if (!nearTranscriptEnd(reader)) reader.followLatest = false
      else if (movedDown && reader.through !== null && reader.next === null) reader.followLatest = true
      scheduleTranscriptPage(reader)
    }, { ...events, passive: true })
    toolbar.querySelector('[data-transcript-edge="start"]')?.addEventListener('click', () => jumpTranscript(reader, 'start'), events)
    toolbar.querySelector('[data-transcript-edge="latest"]')?.addEventListener('click', () => jumpTranscript(reader, 'latest'), events)
    reader.retry.addEventListener('click', () => {
      if (document.activeElement === reader.retry) reader.scroll.focus({ preventScroll: true })
      if (reader.restart) {
        resetTranscriptWindow(reader, reader.mode)
        scheduleTranscriptPage(reader)
        return
      }
      const direction = reader.error
      reader.error = false
      if (direction) void loadTranscriptPage(reader, direction)
    }, events)
    if (typeof ResizeObserver !== 'undefined') {
      reader.resize = new ResizeObserver(() => scheduleTranscriptPage(reader))
      reader.resize.observe(scroll)
    }
    activeTranscriptReader = reader
  }
  const reader = activeTranscriptReader
  reader.thread = thread
  const selectionKey = element.dataset.transcriptSelection ?? ''
  if (reader.selectionKey !== selectionKey) {
    reader.selectionKey = selectionKey
    reader.anchor = selectionKey ? element.dataset.transcriptQuestion : ''
    resetTranscriptWindow(reader, reader.anchor ? 'anchor' : 'latest')
  }
  reader.refreshTo = (thread.messages ?? []).findLast(message => Number.isSafeInteger(message.sourceSeq))?.sourceSeq ?? -1
  syncTranscriptSelection(reader)
  syncTranscriptLive(reader)
  scheduleTranscriptPage(reader)
}

function renderCardInspector(card) {
  if (card === undefined) return ''
  card = hydratedCard(card)
  const { thread, messages } = messagesForCard(card)
  if (thread === null) return ''
  const process = inspectorProcessEntries(messages)
  const processRecordsHtml = process.length === 0 ? '' : processRecords(process, `${thread.id}:${card.id}:inspector`)
  const isDsh = Boolean(thread.dshSessionId)
  const legacyError = !isDsh && card.error !== null ? `<section class="card-inspector-error" role="alert"><strong>本轮未完成</strong><p>${escapeHtml(card.error.text)}</p></section>` : ''
  const legacyAnswer = isDsh ? '' : card.answer !== null
    ? `<article class="card-inspector-answer">${renderMarkdown(card.answer.text, !card.answer.pending)}${card.answer.pending ? '<p class="card-inspector-pending">正在回复</p>' : ''}</article>`
    : card.error === null ? '<p class="card-inspector-pending">等待助手回复</p>' : ''
  const conversation = isDsh ? renderTranscriptReader(thread, card, state.inspectorSelection) : `${legacyError}${legacyAnswer}${messages.map(message => bodyNotice(thread, message)).find(Boolean) ?? ''}`
  const inlineDraft = inspectorFollowupDraft(card.id)
  const composer = inlineDraft === null ? '' : renderInspectorDraft(inlineDraft)
  const continueAction = card.canContinue === true && inlineDraft === null ? `<button type="button" data-action="open-continue" data-thread="${thread.id}" data-card="${escapeHtml(card.id)}"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 3.5h11v7h-6l-3.5 2.5v-2.5h-1.5Z"/><path d="M8 5.5v3M6.5 7h3"/></svg>继续追问</button>` : ''
  const branch = Number.isInteger(card.answer?.sourceSeq)
    ? `<button type="button" data-action="open-branch" data-thread="${thread.id}" data-card="${escapeHtml(card.id)}" data-seq="${card.answer.sourceSeq}"><svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="4" cy="3.5" r="1.5"/><circle cx="12" cy="3.5" r="1.5"/><circle cx="12" cy="12.5" r="1.5"/><path d="M5.5 3.5h2A2.5 2.5 0 0 1 10 6v5"/></svg>创建分支</button>`
    : ''
  const openDshAction = `<button class="primary" type="button" data-action="open-dsh" data-thread="${thread.id}" data-seq="${Number.isInteger(card.answer?.sourceSeq) ? card.answer.sourceSeq : ''}"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M7 3.5H4.5A1.5 1.5 0 0 0 3 5v6.5A1.5 1.5 0 0 0 4.5 13H11a1.5 1.5 0 0 0 1.5-1.5V9"/><path d="M9.5 3.5h3v3M12.4 3.6 7.5 8.5"/></svg>在 DSH 中打开</button>`
  const hideBranch = card.questionMessage?.pending ? '' : `<button type="button" data-action="hide-card-branch" data-card="${escapeHtml(card.id)}" title="只从地图隐藏此方框及其后续分支"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2 2l12 12M6.3 4.1A7.6 7.6 0 0 1 8 3.9c3.5 0 5.9 2.8 6.5 4.1a8.3 8.3 0 0 1-2.4 2.7M9.8 11.8a7.5 7.5 0 0 1-1.8.3c-3.5 0-5.9-2.8-6.5-4.1a9.5 9.5 0 0 1 2.3-2.7"/></svg>隐藏分支</button>`
  const mergeActions = typeof mergeCardActions === 'function' ? mergeCardActions(card) : ''
  return `<aside class="card-inspector${state.inspectorOpening ? ' is-opening' : ''}" aria-label="会话阅读区" data-inspector-card="${escapeHtml(card.id)}"><header class="card-inspector-head"><div><div class="card-inspector-meta"><span>${isDsh ? '完整会话 · ' : ''}所选第 ${card.turnIndex + 1} 轮</span>${card.error === null ? '' : '<span class="card-inspector-error-status">失败</span>'}${process.length > 0 ? `<span>工具 ${process.length}</span>` : ''}</div><h2 title="${escapeHtml(card.question)}">${escapeHtml(card.question)}</h2></div><button class="card-inspector-close" type="button" data-action="close-card-inspector" aria-label="关闭会话阅读区" title="关闭"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 4.5 7 7m0-7-7 7"/></svg></button></header>${isDsh ? renderTranscriptToolbar(thread) : ''}<div class="card-inspector-scroll" tabindex="0" aria-label="会话消息">${conversation}${processRecordsHtml}</div>${composer}<footer class="card-inspector-actions">${hideBranch}${continueAction}${branch}${mergeActions}${openDshAction}</footer></aside>`
}

function detailPage(thread) {
  const all = messagesFor(thread, false)
  const lastStart = Math.max(0, Math.floor((all.length - 1) / DETAIL_PAGE_MESSAGES) * DETAIL_PAGE_MESSAGES)
  const target = state.detailTargetCardId
  if (target?.startsWith(`${thread.id}:turn:`)) {
    const seq = Number(target.slice(target.lastIndexOf(':') + 1))
    const index = all.findIndex(message => message.sourceSeq === seq)
    if (index !== -1) state.detailPageByThread.set(thread.id, Math.floor(index / DETAIL_PAGE_MESSAGES) * DETAIL_PAGE_MESSAGES)
  }
  const saved = state.detailPageByThread.get(thread.id)
  const start = saved === null || saved === undefined ? lastStart : Math.min(saved, lastStart)
  return { messages: all.slice(start, start + DETAIL_PAGE_MESSAGES).map(message => hydratedMessage(thread, message)), start, total: all.length, lastStart }
}

function changeDetailPage(thread, direction) {
  const page = detailPage(thread)
  const start = Math.max(0, Math.min(page.lastStart, page.start + direction * DETAIL_PAGE_MESSAGES))
  state.detailPageByThread.set(thread.id, start === page.lastStart ? null : start)
  state.detailTargetCardId = null
  state.detailScrollByThread.set(thread.id, 0)
  state.detailThreadId = null
  render()
}

function findDetailCard(thread) {
  const cardId = state.detailTargetCardId ?? state.detailReadingAnchor
  if (!cardId?.startsWith(`${thread.id}:turn:`)) return null
  const card = canvasGraphCache?.allById.get(cardId) ?? conversationCards([thread]).find(card => card.id === cardId)
  return card ?? null
}

function renderThread() {
  const thread = currentThread()
  if (thread === null) return renderCanvas()
  // Non-DSH legacy rows retain their local pages. The DSH transcript reader
  // opens at the chosen turn when provided, otherwise at the latest message.
  const page = thread.dshSessionId ? null : detailPage(thread)
  const messages = page?.messages ?? []
  const waiting = state.pendingReplies.has(thread.dshSessionId)
  const latestAssistantSeq = (page === null ? thread.messages ?? [] : messages).findLast(message => message.kind === 'assistant' && Number.isInteger(message.sourceSeq))?.sourceSeq
  const pager = page === null ? '' : `<nav class="detail-pages" aria-label="会话历史翻页"><button data-action="detail-prev" data-thread="${thread.id}" ${page.start === 0 ? 'disabled' : ''}>上一页</button><span>${page.total === 0 ? '暂无消息' : `${page.start + 1}–${page.start + messages.length} / ${page.total} 条消息`}</span><button data-action="detail-next" data-thread="${thread.id}" ${page.start >= page.lastStart ? 'disabled' : ''}>下一页</button></nav>`
  const selectedCard = page === null && typeof findDetailCard === 'function' ? findDetailCard(thread) : null
  const conversation = page === null ? renderTranscriptReader(thread, selectedCard)
    : messages.map(message => threadMessage(thread, message)).join('') || '<div class="note-empty">等待这条会话的第一条消息。</div>'
  return `<section class="detail-view">
    <header class="detail-head">
      <div class="detail-head-title">
        <div class="detail-head-meta"><span class="detail-badge">${thread.parentId === null ? '会话' : '分支'}</span>${thread.dshSessionTitle ?? thread.title ? `<span class="detail-subtitle">${escapeHtml(thread.dshSessionTitle ?? thread.title)}</span>` : ''}</div>
        <h1 title="${escapeHtml(questionFor(thread))}">${escapeHtml(questionFor(thread))}</h1>
      </div>
      <div class="detail-head-actions">
        <button type="button" data-action="open-dsh" data-thread="${thread.id}" data-seq="${Number.isInteger(latestAssistantSeq) ? latestAssistantSeq : ''}" title="在原生对话中打开此会话"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M7 3.5H4.5A1.5 1.5 0 0 0 3 5v6.5A1.5 1.5 0 0 0 4.5 13H11a1.5 1.5 0 0 0 1.5-1.5V9"/><path d="M9.5 3.5h3v3M12.4 3.6 7.5 8.5"/></svg>在 DSH 中打开</button>
        <button type="button" data-action="open-branch" data-thread="${thread.id}" title="基于最新回答创建分支"><svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="4" cy="3.5" r="1.5"/><circle cx="12" cy="3.5" r="1.5"/><circle cx="12" cy="12.5" r="1.5"/><path d="M5.5 3.5h2A2.5 2.5 0 0 1 10 6v5"/></svg>创建分支</button>
        <button type="button" class="primary" data-action="show-canvas"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m6.5 3.5-4 4.5 4 4.5M3 8h10"/></svg>返回画布</button>
      </div>
    </header>
    ${page === null ? renderTranscriptToolbar(thread) : pager}
    <div class="detail-scroll" tabindex="0" aria-label="会话消息">${conversation}</div>
    <form class="message-composer" data-compose="${thread.id}"><textarea maxlength="4000" aria-label="继续当前会话" placeholder="继续当前会话…" ${waiting ? 'disabled' : ''}></textarea><button class="primary" type="submit" ${waiting ? 'disabled' : ''}>${waiting ? '等待回复' : '发送'}</button></form>
  </section>`
}

function render() {
  if (!state.mapVisible || document.hidden) return
  // Remember the departing thread's scroll position per thread id, so
  // switching sessions restores each conversation's own place instead of
  // smearing one session's position onto another.
  if (state.mode === 'thread' && state.detailThreadId !== null) {
    const detail = document.querySelector('.detail-scroll')
    if (detail instanceof HTMLElement) state.detailScrollByThread.set(state.detailThreadId, detail.scrollTop)
  }
  if (state.mode === 'canvas' && state.inspectorCardId !== null) {
    const inspector = document.querySelector('.card-inspector-scroll')
    const renderedCard = inspector?.closest('[data-inspector-card]')?.dataset.inspectorCard
    if (inspector instanceof HTMLElement && renderedCard) state.inspectorScrollByCard.set(renderedCard, inspector.scrollTop)
  }
  state.detailThreadId = state.mode === 'thread' ? state.activeId : null
  const detailScrollTop = state.detailThreadId === null ? null : state.detailScrollByThread.get(state.detailThreadId) ?? null
  const inspectorScrollTop = state.mode === 'canvas' && state.inspectorCardId !== null ? state.inspectorScrollByCard.get(state.inspectorCardId) ?? null : null
  const cardScrollTops = new Map()
  if (state.mode === 'canvas') {
    // Key by the unique card id: every card of a session shares data-thread,
    // so keying on it would clobber sibling cards' scroll positions. Only
    // scrollable answers have a position worth preserving; reading the two
    // height properties shares the same forced layout as the scrollTop read.
    for (const answer of document.querySelectorAll('.thread-card[data-thread] .thread-answer')) {
      if (answer.scrollHeight <= answer.clientHeight) continue
      const card = answer.closest('.thread-card')
      if (card instanceof HTMLElement && typeof card.dataset.cardId === 'string') cardScrollTops.set(card.dataset.cardId, answer.scrollTop)
    }
  }
  const workspace = state.workspace
  const threads = visibleThreads(workspace?.threads ?? [])
  const view = state.mode === 'thread' ? renderThread() : renderCanvas()
  const choices = workspaceChoices()
  const selectedWorkspaceId = state.selectedDshWorkspaceId ?? workspace?.id
  const detailAvailable = currentThread() !== null
  const canvasTabs = `<nav class="canvas-tabs" aria-label="会话地图视图"><button class="${state.mode === 'canvas' ? 'active' : ''}" data-action="show-canvas">地图</button><button class="${state.mode === 'thread' ? 'active' : ''}" data-action="show-thread" data-thread="${state.activeId ?? ''}" ${detailAvailable ? '' : 'disabled'}>详情</button></nav>`
  morphInto(app, `<main class="synapse-shell ${state.sidebarCollapsed ? 'sidebar-collapsed' : ''}">
    <aside class="sidebar">
      <div class="sidebar-brand-row"><div class="brand" aria-label="会话织图"><svg class="brand-mark" aria-hidden="true" viewBox="0 0 32 32" fill="none"><path d="M9 10.5 16 7l7 3.5M9 10.5v8L16 22m0-15v15m7-11.5v8L16 22"/><circle cx="9" cy="10" r="2.5"/><circle cx="23" cy="10" r="2.5"/><circle cx="16" cy="23" r="2.5"/></svg><strong>会话织图</strong></div>${state.hostToggleVisible ? '' : `<button class="sidebar-toggle" type="button" data-action="toggle-host-sidebar" aria-label="${state.sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}" title="${state.sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.75" y="1.75" width="12.5" height="12.5" rx="2.25"/><path d="M6 2v12"/></svg></button>`}</div>
      <button class="new-workspace" type="button" data-action="create-session" ${state.draft !== null ? 'disabled' : ''}><svg class="new-session-icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.25"/><path d="M8 4.75v6.5M4.75 8h6.5"/></svg><span>新会话</span></button>
      <div class="workspace-label"><span>工作区</span><span class="workspace-select"><svg class="workspace-folder-icon" aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 4.75h3l1.2 1.5h6.8v5.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z"/></svg>${styledSelect({ id: 'synapse-workspace-select', label: '选择工作区', value: selectedWorkspaceId, disabled: state.draft !== null, attributes: 'data-action="select-workspace"', options: choices.map(item => ({ value: item.id, label: item.title, title: item.path ?? item.title })) })}</span></div>
      <div class="sidebar-heading"><span>会话</span></div>
      <nav class="thread-tree">${threads.map(thread => `<button class="tree-row ${thread.id === state.activeId ? 'active' : ''}" data-action="select-thread" data-thread="${thread.id}" style="--thread-color:#374151"><span class="tree-dot"></span><span>${escapeHtml(threadListTitle(thread))}</span>${thread.parentId === null ? '' : '<i>分支</i>'}</button>`).join('') || '<p class="tree-empty">暂未同步会话</p>'}</nav>
      <footer class="sidebar-footer">${settingsButton()}</footer>
    </aside>
    <header class="topbar" aria-hidden="true"></header><section class="main-stage">${state.error ? `<div class="status-message" role="alert"><span>${escapeHtml(state.error)}</span><button data-action="dismiss-error" aria-label="关闭" title="关闭">×</button></div>` : ''}${canvasTabs}${view}${selectionFollowupButton()}</section>
  </main>`)
  syncSelectControls(app)
  syncCardInspectorLayout()
  syncCanvasMenus()
  if (state.mode === 'canvas' && document.querySelector('.cards-layer')) {
    syncCanvasDraft()
    syncCanvasViewport({ immediate: true })
  } else {
    cancelRegionWork()
    regionView = null
    regionElements.clear()
    state.mountedCardIds.clear()
  }
  syncCanvasInteraction()
  // The initial camera from renderCanvas is inset (viewport not laid out yet);
  // center it on the focused card once the canvas DOM is mounted.
  if (state.canvasNeedsCenter) {
    state.canvasNeedsCenter = false
    queueActiveCardFocus()
  }
  for (const [cardId, scrollTop] of cardScrollTops) {
    const answer = app.querySelector(`.thread-card[data-card-id="${CSS.escape(cardId)}"] .thread-answer`)
    if (answer instanceof HTMLElement) answer.scrollTop = scrollTop
  }
  if (detailScrollTop !== null) window.requestAnimationFrame(() => {
    const nextDetail = document.querySelector('.detail-scroll')
    if (nextDetail instanceof HTMLElement && !nextDetail.querySelector('[data-transcript-owned]')) nextDetail.scrollTop = detailScrollTop
  })
  if (inspectorScrollTop !== null) window.requestAnimationFrame(() => {
    const inspector = document.querySelector('.card-inspector-scroll')
    if (inspector instanceof HTMLElement && !inspector.querySelector('[data-transcript-owned]')) inspector.scrollTop = inspectorScrollTop
  })
  if (state.inspectorOpening) window.requestAnimationFrame(() => {
    document.querySelector('.card-inspector')?.classList.remove('is-opening')
    state.inspectorOpening = false
  })
  // Legacy details still jump in the local page; the native transcript
  // seeks its persistent card target through the transcript endpoint.
  const targetCardId = state.detailTargetCardId
  state.detailTargetCardId = null
  if (targetCardId !== null && !app.querySelector('[data-transcript-owned]')) {
    const match = /:turn:(\d+)$/.exec(targetCardId)
    const seq = match === null ? null : match[1]
    if (seq !== null) window.requestAnimationFrame(() => {
      const target = app.querySelector(`[data-message-seq="${CSS.escape(seq)}"]`)
      if (target instanceof HTMLElement) target.scrollIntoView({ block: 'start' })
    })
  }
  // The Session transcript has its own owner-only page stream, independent
  // of viewport hydration for previews on card faces.
  syncTranscriptReader()
  if (state.mode !== 'canvas') hydrateBodies()
}

/**
 * Ask the Host for the bodies of the messages currently on screen. The
 * workspace payload carries previews only, so each newly mounted card and each
 * opened detail view hydrates from the DSH session log.
 */
function hydrateBodies() {
  if (!state.mapVisible || document.hidden || state.workspaceLoadBusy) {
    bodyLoader.pause(); return
  }
  const wanted = []
  const add = (threadId, message, priority = 1) => {
    if (threadId === undefined || message === null || message === undefined) return
    if (!Number.isInteger(message.sourceSeq)) return
    wanted.push({ threadId, seq: message.sourceSeq, revision: bodyRevision(message), priority })
  }
  const addCard = (card, priority = 1) => {
    if (card === undefined) return
    add(card.dshThreadId, card.questionMessage, priority)
    add(card.dshThreadId, card.answer, priority)
    add(card.dshThreadId, card.error, priority)
  }
  // An inspector wins admission when an unusually large canvas viewport
  // contains more than the bounded wanted-message set.
  if (state.mode === 'canvas' && state.inspectorCardId !== null) addCard(canvasGraphCache?.allById.get(state.inspectorCardId), 0)
  if (state.mode === 'thread' && state.activeId !== null) {
    const thread = currentThread()
    if (thread !== null && !thread.dshSessionId) {
      for (const message of detailPage(thread).messages) add(thread.id, message)
    }
  } else if (state.mode === 'canvas' && regionView && !regionView.overview) {
    for (const card of regionView.cards) addCard(card)
    for (const card of regionView.prefetch) addCard(card, 2)
  }
  const detail = state.mode === 'thread' ? currentThread() : null
  const viewKey = state.mode === 'thread'
    ? `thread:${state.activeId}:${detail === null || detail.dshSessionId ? 0 : detailPage(detail).start}`
    : `canvas:${state.focusedThreadId ?? ''}:${state.inspectorCardId ?? ''}`
  bodyLoader.sync(wanted, viewKey)
}

function refreshLoadedBodies(entries = []) {
  const inspectorCard = canvasGraphCache?.allById.get(state.inspectorCardId)
  let inspectorChanged = false
  for (const entry of entries) {
    const id = canvasGraphCache?.byMessage.get(`${entry.threadId}:${entry.seq}`)
    if (id && regionElements.has(id)) regionDirtyCards.add(id)
    if (inspectorCard?.dshThreadId === entry.threadId
      && [inspectorCard.questionMessage, inspectorCard.answer, inspectorCard.error].some(message => message?.sourceSeq === entry.seq)) inspectorChanged = true
  }
  if (inspectorChanged && inspectorBodyTimer === 0) {
    inspectorBodyTimer = window.setTimeout(() => { inspectorBodyTimer = 0; refreshCardInspector() }, 100)
  }
  if (regionDirtyCards.size > 0) syncCanvasViewport()
  updateRegionStatus()
}

function refreshCardInspector() {
  if (!state.mapVisible || document.hidden || state.mode !== 'canvas' || state.inspectorCardId === null) return
  const inspector = document.querySelector('.card-inspector')
  // Loading must not undo a user's in-progress close animation.
  if (!(inspector instanceof HTMLElement) || inspector.classList.contains('is-closing')) return
  if (state.dragging || state.canvasGesture) {
    if (inspectorBodyTimer === 0) inspectorBodyTimer = window.setTimeout(() => { inspectorBodyTimer = 0; refreshCardInspector() }, 100)
    return
  }
  const card = canvasGraphCache?.allById.get(state.inspectorCardId)
  if (!card) return
  const scroll = inspector.querySelector('.card-inspector-scroll')?.scrollTop ?? 0
  const next = patchElementHtml(inspector, renderCardInspector(card))
  const body = next.querySelector('.card-inspector-scroll')
  if (body) body.scrollTop = scroll
  syncTranscriptReader()
}

function renderPreservingDetailScroll() {
  render()
}

let inspectorCloseTimer = 0
function openCardInspector(cardId) {
  if (inspectorCloseTimer !== 0) {
    window.clearTimeout(inspectorCloseTimer)
    inspectorCloseTimer = 0
  }
  state.inspectorOpening = state.inspectorCardId === null
  state.inspectorCardId = cardId
  state.inspectorSelection = (state.inspectorSelection ?? 0) + 1
}

function closeCardInspector({ animate = true } = {}) {
  if (state.inspectorCardId === null) return
  if (inspectorCloseTimer !== 0) window.clearTimeout(inspectorCloseTimer)
  const cardId = state.inspectorCardId
  const inspector = document.querySelector('.card-inspector')
  const close = () => {
    inspectorCloseTimer = 0
    if (state.inspectorCardId !== cardId) return
    const draft = inspectorFollowupDraft(cardId)
    state.inspectorCardId = null
    state.inspectorOpening = false
    if (draft !== null && !state.canvasCardsById?.has(cardId) && canvasGraphCache?.allById.has(cardId)) {
      // A folded ancestor may hide the source on the map but not in the
      // reader. Reveal its path before transferring the active draft back.
      revealConversationThread(canvasGraphCache.allCards, draft.parentId)
    }
    render()
    if (draft !== null && state.mode === 'canvas') {
      focusActiveCard()
      window.setTimeout(() => {
        if (state.draft === draft && !draft.sending && state.inspectorCardId === null) focusDraftInput()
      }, 0)
    }
  }
  if (!animate || !(inspector instanceof HTMLElement)) { close(); return }
  inspector.classList.add('is-closing')
  inspectorCloseTimer = window.setTimeout(close, 180)
}

function applyCanvasTransform() {
  const content = document.querySelector('.canvas-content')
  if (content instanceof HTMLElement) content.style.transform = `translate(${state.canvasCamera.x}px, ${state.canvasCamera.y}px) scale(${state.zoom})`
}

// --- DOM morphing ---------------------------------------------------------
// The canvas re-renders on every projection tick and on every streamed chunk.
// Assigning `app.innerHTML` destroys the exact node the user is pressing, and a
// click is only dispatched when mousedown and mouseup share a target, so a
// rebuild in between silently swallows the click (W3C uievents #141). Morph the
// new markup into the live tree instead: matching nodes are patched in place and
// whatever sits under the pointer stays alive.

const MORPH_KEY_ATTRIBUTES = ['data-morph-key', 'data-card-id', 'data-inspector-card', 'data-thread', 'id']

function morphKeyOf(node) {
  if (!(node instanceof Element)) return null
  for (const attribute of MORPH_KEY_ATTRIBUTES) {
    const value = node.getAttribute(attribute)
    if (value !== null && value !== '') return `${node.tagName}|${attribute}|${value}|${node.getAttribute('data-action') ?? ''}`
  }
  return null
}

// Only the node that actually owns the caret/selection is frozen — never its
// ancestors. Freezing every ancestor of the anchor froze the entire shell (a
// caret in a card's answer made `.canvas-view` and `main` un-morphable), so the
// inspector never appeared and the sidebar never refreshed after a switch.
let morphFrozenRoot = null

function morphFrozenRootOfDocument() {
  if (typeof window.getSelection !== 'function') return null
  const selection = window.getSelection()
  if (selection === null || selection.rangeCount === 0) return null
  const anchor = selection.anchorNode
  if (anchor === null) return null
  const element = anchor.nodeType === 1 ? anchor : anchor.parentElement
  if (element === null) return null
  // Preserve the draft input, not its whole form: the model picker and
  // send controls must update while the user is editing the draft.
  return element.closest('.thread-answer, .card-inspector-answer, .message-body, input, textarea, [contenteditable="true"]')
}

/** Elements whose children must survive a render: they own the caret, or a selection. */
function morphKeepsChildren(node) {
  if (!(node instanceof Element)) return false
  if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) return true
  if (node.isContentEditable === true) return true
  // Regional canvas layers and the reader own incremental DOM; the toolbar
  // likewise owns the active request status and focused jump/retry buttons.
  if (node.hasAttribute('data-region-layer') || node.hasAttribute('data-transcript-owned') || node.hasAttribute('data-transcript-toolbar')) return true
  return node === morphFrozenRoot
}

function morphNode(from, to) {
  if (from.nodeType !== to.nodeType) return replaceMorphed(from, to)
  if (from.nodeType === Node.TEXT_NODE || from.nodeType === Node.COMMENT_NODE) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue
    return from
  }
  if (!(from instanceof Element) || !(to instanceof Element) || from.tagName !== to.tagName) {
    return replaceMorphed(from, to)
  }
  // Attributes are always patched, even on the node the user just clicked: a
  // pressed button becomes document.activeElement, and treating that as "owns
  // the caret" used to freeze its whole subtree — the clicked sidebar row never
  // received its `active` class, so no row looked selected after a switch.
  for (const attribute of [...from.attributes]) {
    if (!to.hasAttribute(attribute.name)) from.removeAttribute(attribute.name)
  }
  for (const attribute of [...to.attributes]) {
    if (from.getAttribute(attribute.name) !== attribute.value) from.setAttribute(attribute.name, attribute.value)
  }
  if (!morphKeepsChildren(from)) morphChildren(from, to)
  return from
}

/** Swap one node for a copy of another and hand back the node now in the tree. */
function replaceMorphed(from, to) {
  const next = to.cloneNode(true)
  from.replaceWith(next)
  return next
}

function morphChildren(from, to) {
  const keyed = new Map()
  for (const child of [...from.childNodes]) {
    const key = morphKeyOf(child)
    if (key !== null) {
      if (!keyed.has(key)) keyed.set(key, [])
      keyed.get(key).push(child)
    }
  }
  const matched = new Set()
  let cursor = from.firstChild
  for (const next of [...to.childNodes]) {
    const key = morphKeyOf(next)
    let match = key === null ? null : keyed.get(key)?.shift() ?? null
    if (match === null && cursor !== null && morphKeyOf(cursor) === null) match = cursor
    if (match === null) {
      const inserted = next.cloneNode(true)
      from.insertBefore(inserted, cursor)
      matched.add(inserted)
      continue
    }
    if (match !== cursor) from.insertBefore(match, cursor)
    matched.add(morphNode(match, next))
    cursor = match.nextSibling
  }
  for (const child of [...from.childNodes]) {
    if (!matched.has(child)) from.removeChild(child)
  }
}

/** Patch `container`'s children to match `html` without discarding live nodes. */
function morphInto(container, html) {
  const template = document.createElement('template')
  template.innerHTML = html
  // Computed once per pass: the one subtree that must not be rebuilt because the
  // caret/selection lives in it. Everything else (inspector, sidebar rows, cards)
  // keeps updating normally.
  morphFrozenRoot = morphFrozenRootOfDocument()
  try {
    morphChildren(container, template.content)
  } finally {
    morphFrozenRoot = null
  }
}

const DRAG_THRESHOLD = 5 // Screen pixels, independent of canvas zoom.
let canvasTool = 'select'
let spacePan = false
let activeCanvasGesture = null
let suppressCanvasClick = false
let preferredCardInspectorWidth = null
let activeCardInspectorResize = null

function syncCanvasInteraction() {
  const viewport = document.querySelector('.canvas-viewport')
  if (viewport instanceof HTMLElement) viewport.classList.toggle('pan-tool', canvasTool === 'pan' || spacePan)
  for (const button of app.querySelectorAll('[data-canvas-tool]')) {
    button.setAttribute('aria-pressed', String(button.dataset.canvasTool === canvasTool))
  }
}

function resetCanvasInteraction() {
  activeCanvasGesture?.stop(true)
  activeCardInspectorResize?.stop(true)
  spacePan = false
  closeCanvasMenu({ restoreFocus: false })
  syncCanvasInteraction()
}

function applyCardInspectorWidth(view) {
  if (preferredCardInspectorWidth === null) view.style.removeProperty('--card-inspector-preferred-width')
  else view.style.setProperty('--card-inspector-preferred-width', `${preferredCardInspectorWidth}px`)
  view.classList.toggle('is-resizing-inspector', activeCardInspectorResize?.view === view)
}

function syncCardInspectorLayout() {
  if (preferredCardInspectorWidth === null && activeCardInspectorResize === null) return
  const view = document.querySelector('.canvas-view')
  const resize = activeCardInspectorResize
  if (resize !== null && (resize.view !== view || !resize.divider.isConnected
    || window.getComputedStyle(resize.divider).display === 'none')) resize.stop()
  if (view instanceof HTMLElement) applyCardInspectorWidth(view)
}

function keyboardCardInspectorResize(event) {
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key) || event.target?.closest?.('.card-inspector-divider') == null
    || activeCardInspectorResize !== null || state.mode !== 'canvas' || !state.mapVisible) return false
  const divider = event.target.closest('.card-inspector-divider')
  const view = divider.closest('.canvas-view')
  const panel = divider.nextElementSibling
  const style = window.getComputedStyle(divider)
  const min = Number.parseFloat(style.getPropertyValue('--card-inspector-min-width'))
  const max = (view?.clientWidth ?? 0) - Number.parseFloat(style.getPropertyValue('--card-inspector-canvas-space'))
  if (panel == null || style.display === 'none' || style.visibility === 'hidden' || !Number.isFinite(min) || !(max >= min)) return false
  const delta = event.key === 'ArrowLeft' ? 24 : -24
  preferredCardInspectorWidth = Math.round(Math.min(max, Math.max(min, panel.getBoundingClientRect().width + delta)))
  event.preventDefault()
  applyCardInspectorWidth(view)
  return true
}

function beginCardInspectorResize(event, divider) {
  if (event.button !== 0 || event.isPrimary === false || state.mode !== 'canvas' || !state.mapVisible
    || activeCardInspectorResize !== null || activeCanvasGesture !== null) return
  const view = divider.closest('.canvas-view')
  const inspector = divider.nextElementSibling
  if (!(view instanceof HTMLElement) || !(inspector instanceof HTMLElement)) return
  const style = window.getComputedStyle(divider)
  if (style.display === 'none' || style.visibility === 'hidden') return
  const minWidth = Number.parseFloat(style.getPropertyValue('--card-inspector-min-width'))
  const canvasSpace = Number.parseFloat(style.getPropertyValue('--card-inspector-canvas-space'))
  if (!Number.isFinite(minWidth) || !Number.isFinite(canvasSpace)) return
  const originWidth = inspector.getBoundingClientRect().width
  const originalPreference = preferredCardInspectorWidth
  const pointerId = event.pointerId
  const originX = event.clientX
  let clientX = originX
  let frame = 0
  const apply = () => {
    frame = 0
    const maxWidth = view.clientWidth - canvasSpace
    if (maxWidth < minWidth) return
    preferredCardInspectorWidth = clientX === originX ? originalPreference
      : Math.round(Math.min(maxWidth, Math.max(minWidth, originWidth + originX - clientX)))
    applyCardInspectorWidth(view)
  }
  const move = next => {
    if (next.pointerId !== pointerId || next.clientX === clientX) return
    clientX = next.clientX
    if (frame === 0) frame = window.requestAnimationFrame(apply)
  }
  const stop = (cancelled = false) => {
    if (activeCardInspectorResize?.stop !== stop) return
    document.removeEventListener('pointermove', move)
    document.removeEventListener('pointerup', up)
    document.removeEventListener('pointercancel', lost)
    divider.removeEventListener('lostpointercapture', lost)
    if (frame !== 0) {
      window.cancelAnimationFrame(frame)
      if (!cancelled && divider.isConnected && window.getComputedStyle(divider).display !== 'none') apply()
    }
    if (cancelled) preferredCardInspectorWidth = originalPreference
    activeCardInspectorResize = null
    applyCardInspectorWidth(view)
    if (divider.hasPointerCapture(pointerId)) divider.releasePointerCapture(pointerId)
  }
  const up = next => {
    if (next.pointerId !== pointerId) return
    move(next)
    stop()
  }
  const lost = next => { if (next.pointerId === pointerId) stop() }
  event.preventDefault()
  cancelCanvasZoom()
  activeCardInspectorResize = { view, divider, stop }
  applyCardInspectorWidth(view)
  document.addEventListener('pointermove', move)
  document.addEventListener('pointerup', up)
  document.addEventListener('pointercancel', lost)
  divider.addEventListener('lostpointercapture', lost)
  try { divider.setPointerCapture(pointerId) } catch { /* Document listeners still handle release inside the pane. */ }
}

function setCanvasTool(tool) {
  if (activeCanvasGesture !== null || !['select', 'pan'].includes(tool)) return
  canvasTool = tool
  syncCanvasInteraction()
}

const DRAG_MERGE_HOLD_MS = 750

function createDragMergeHover(viewport, card, fromId) {
  if (card === null || state.draft !== null) return null
  const workspaceId = state.workspace?.id
  const sourceFor = id => mergeCardSource(state.canvasCardsById?.get(id))
  const source = sourceFor(fromId)
  if (source === null) return null

  const status = viewport.closest('.canvas-view')?.querySelector('[data-drag-merge-status]')
  const announce = phase => {
    if (!status) return
    if (phase === '') status.removeAttribute('data-drag-merge-phase')
    else status.setAttribute('data-drag-merge-phase', phase)
    status.textContent = phase === 'ready' ? '松开以合并 · Esc 取消' : phase === 'holding' ? '停留片刻以合并 · Esc 取消' : ''
  }
  const hitAt = (x, y) => {
    if (!card.isConnected || state.mode !== 'canvas' || !state.mapVisible || state.draft !== null
      || state.workspace?.id !== workspaceId) return null
    // Pointer capture retargets events to the dragged card. Hit-test the
    // rendered stack and ignore that card, but not overlays above the map.
    const hit = document.elementsFromPoint(x, y).find(element => !card.contains(element))
    if (!hit || !viewport.contains(hit)) return null
    const target = hit.closest('.thread-card')
    return target?.dataset.cardId === fromId ? null : target
  }
  const eligible = target => {
    const to = target && sourceFor(target.dataset.cardId)
    return to !== null && (source.sessionId !== to.sessionId || source.atSeq !== to.atSeq)
  }
  const sourceUnchanged = () => {
    const current = sourceFor(fromId)
    return current?.sessionId === source.sessionId && current.atSeq === source.atSeq
  }

  let lastHit = null
  let candidate = null
  let x, y
  const clear = () => {
    if (candidate === null) return
    window.clearTimeout(candidate.timer)
    card.classList.remove('drag-merge-source')
    candidate.target.classList.remove('drag-merge-target', 'is-merge-ready')
    candidate = null
    announce('')
  }
  const trackPoint = (clientX, clientY) => {
    if (x === clientX && y === clientY) return
    x = clientX
    y = clientY
    const target = hitAt(x, y)
    if (target === lastHit) return
    lastHit = target
    clear()
    if (!eligible(target)) return

    const since = performance.now()
    candidate = { target, since, timer: window.setTimeout(() => {
      if (hitAt(x, y) !== target || !sourceUnchanged() || !eligible(target)) {
        clear()
        lastHit = null
        return
      }
      target.classList.add('drag-merge-target', 'is-merge-ready')
      announce('ready')
    }, DRAG_MERGE_HOLD_MS) }
    card.classList.add('drag-merge-source')
    target.classList.add('drag-merge-target')
    announce('holding')
  }
  return {
    clear,
    pending: () => candidate !== null,
    track(event) {
      // A leave/re-enter must reset the hold even when the pointer samples
      // arrived within one browser frame.
      for (const sample of event.getCoalescedEvents?.() ?? []) trackPoint(sample.clientX, sample.clientY)
      trackPoint(event.clientX, event.clientY)
    },
    drop(event) {
      const target = hitAt(event.clientX, event.clientY)
      if (!eligible(target) || !sourceUnchanged()) return null
      // Allow a release after the full hold even if the event loop has not
      // run the readiness timer yet. The timer itself never opens a draft.
      const ready = candidate?.target === target && performance.now() - candidate.since >= DRAG_MERGE_HOLD_MS
      return { id: target.dataset.cardId, ready }
    },
  }
}

// One owner per pointer gesture; capture only after the threshold so a title
// click retains its original target. No per-card listeners or polling renders.
function beginCanvasGesture(event, viewport, card = null) {
  if (activeCanvasGesture !== null) return
  cancelCanvasZoom()
  const owner = card ?? viewport
  const cardId = card?.dataset.cardId
  const dataCard = cardId === undefined ? undefined : state.canvasCardsById?.get(cardId)
  const original = card === null ? { ...state.canvasCamera }
    : { x: Number.parseFloat(card.style.left), y: Number.parseFloat(card.style.top) }
  if (!Number.isFinite(original.x) || !Number.isFinite(original.y)) return
  const origin = { x: event.clientX, y: event.clientY, zoom: state.zoom }
  let position = original
  let moved = false
  let frame = 0
  let stopped = false
  let mergeHover = null
  state.dragging = card !== null
  state.canvasGesture = card === null
  const apply = () => {
    frame = 0
    if (card === null) {
      state.canvasCamera = position
      applyCanvasTransform()
      syncCanvasViewport()
    } else {
      if (dataCard !== undefined) dataCard.position = { ...position }
      card.style.left = `${position.x}px`
      card.style.top = `${position.y}px`
      refreshCardConnectors(cardId)
    }
  }
  const move = next => {
    if (next.pointerId !== event.pointerId) return
    const dx = next.clientX - origin.x
    const dy = next.clientY - origin.y
    if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
    if (!moved) {
      moved = true
      suppressCanvasClick = true
      if (next.type !== 'pointerup') owner.setPointerCapture(event.pointerId)
      viewport.classList.add(card === null ? 'is-panning' : 'is-card-dragging')
      mergeHover = createDragMergeHover(viewport, card, cardId)
    }
    const scale = card === null ? 1 : origin.zoom
    position = { x: original.x + dx / scale, y: original.y + dy / scale }
    if (next.type !== 'pointerup') mergeHover?.track(next)
    if (frame === 0) frame = window.requestAnimationFrame(apply)
  }
  const stop = (cancelled = mergeHover?.pending() === true) => {
    if (stopped) return
    stopped = true
    mergeHover?.clear()
    if (cancelled) suppressCanvasClick = true
    document.removeEventListener('pointermove', move)
    document.removeEventListener('pointerup', up)
    document.removeEventListener('pointercancel', cancel)
    owner.removeEventListener('lostpointercapture', lost)
    if (frame !== 0) window.cancelAnimationFrame(frame)
    if (moved) {
      if (cancelled) position = original
      apply()
      if (card !== null) {
        if (!cancelled) {
          const aliases = card.dataset.positionKey === undefined ? [] : [card.dataset.positionKey]
          rememberCardPosition(cardId, position, aliases)
          if (dataCard !== undefined) dataCard.positionLocked = true
        }
        if (dataCard !== undefined) canvasGraphCache?.index.set(dataCard)
        if (regionView) regionView.planKey = null
      }
    }
    if (owner.hasPointerCapture(event.pointerId)) owner.releasePointerCapture(event.pointerId)
    viewport.classList.remove('is-panning', 'is-card-dragging')
    activeCanvasGesture = null
    state.dragging = false
    state.canvasGesture = false
    deferCanvasRefresh(120)
    if (moved && card !== null && !cancelled && canvasGraphCache && state.workspace != null) {
      // Only reflow after committing a drag, never while tracking the pointer
      // or while snapping back from a merge gesture.
      invalidateCanvasGraph()
      ensureCanvasGraph(visibleThreads(state.workspace.threads))
      if (state.draft !== null) syncCanvasDraft()
    }
    syncCanvasViewport({ immediate: true })
  }
  const up = next => {
    if (next.pointerId !== event.pointerId) return
    move(next) // Include the final sample, even if no rAF ran before release.
    const drop = mergeHover?.drop(next) ?? null
    stop(drop !== null) // Never stack the dragged card on an eligible drop target.
    if (drop?.ready) openCardMergeDraft(cardId, drop.id)
  }
  // Browser-initiated capture loss still commits ordinary moves but never
  // opens a merge draft. An interrupted hold restores the dragged card.
  const cancel = next => { if (next.pointerId === event.pointerId) stop() }
  const lost = next => { if (next.pointerId === event.pointerId) stop() }
  activeCanvasGesture = { stop }
  document.addEventListener('pointermove', move)
  document.addEventListener('pointerup', up)
  document.addEventListener('pointercancel', cancel)
  owner.addEventListener('lostpointercapture', lost)
}

function canvasViewport(target) {
  return target instanceof Element ? target.closest('.canvas-viewport') : null
}

function syncCanvasZoomLabel() {
  const button = document.querySelector('.canvas-zoom-label')
  if (button === null) return
  const value = `${Math.round(state.zoom * 100)}%`
  const label = button.querySelector('[data-canvas-zoom-value]')
  if (label !== null) label.textContent = value
  button.setAttribute('aria-label', `缩放 ${value}，打开缩放与适配菜单`)
}

function zoomCanvas(viewport, nextZoom, clientX, clientY, anchor = null) {
  // 20% keeps a whole map readable as an overview; 400% is the detail ceiling.
  // Keep full precision internally; only the displayed percentage is rounded.
  const zoom = Math.min(4, Math.max(.2, nextZoom))
  if (zoom === state.zoom) return
  if (anchor === null) {
    const bounds = viewport.getBoundingClientRect()
    const localX = clientX - bounds.left
    const localY = clientY - bounds.top
    anchor = { localX, localY,
      worldX: (localX - state.canvasCamera.x) / state.zoom,
      worldY: (localY - state.canvasCamera.y) / state.zoom }
  }
  const { localX, localY, worldX, worldY } = anchor
  state.zoom = zoom
  state.canvasCamera = { x: localX - worldX * zoom, y: localY - worldY * zoom }
  // CSS promotes the canvas only during panning. Zoom does not retain a
  // will-change raster or toggle compositing on every wheel event.
  applyCanvasTransform()
  syncCanvasViewport()
  syncCanvasZoomLabel()
}

function zoomCanvasAtCenter(delta) {
  cancelCanvasZoom()
  const viewport = document.querySelector('.canvas-viewport')
  if (!(viewport instanceof HTMLElement)) return
  const bounds = viewport.getBoundingClientRect()
  zoomCanvas(viewport, state.zoom + delta, bounds.left + bounds.width / 2, bounds.top + bounds.height / 2)
}

const WHEEL_ZOOM_RATE = .0015
const WHEEL_LINE_PIXELS = 16
const ZOOM_SMOOTHING_MS = 65
let canvasZoomFrame = 0
let canvasZoomAnimation = null
let canvasPanFrame = 0
let pendingWheelPan = null

function cancelCanvasZoom() {
  if (canvasZoomFrame !== 0) window.cancelAnimationFrame(canvasZoomFrame)
  canvasZoomFrame = 0
  canvasZoomAnimation = null
  if (canvasPanFrame !== 0) window.cancelAnimationFrame(canvasPanFrame)
  canvasPanFrame = 0
  pendingWheelPan = null
}

function queueWheelPan(viewport, event) {
  if (state.dragging || state.canvasGesture) return
  const mode = event.deltaMode
  const unitX = mode === 1 ? WHEEL_LINE_PIXELS : mode === 2 ? Math.max(1, viewport.clientWidth) : 1
  const unitY = mode === 1 ? WHEEL_LINE_PIXELS : mode === 2 ? Math.max(1, viewport.clientHeight) : 1
  let dx = Number.isFinite(event.deltaX) ? event.deltaX * unitX : 0
  let dy = Number.isFinite(event.deltaY) ? event.deltaY * unitY : 0
  // Some browsers already translate Shift+wheel to deltaX.
  if (event.shiftKey && dx === 0) { dx = dy; dy = 0 }
  if (dx === 0 && dy === 0) return
  if (canvasZoomAnimation !== null || pendingWheelPan?.viewport !== viewport) cancelCanvasZoom()
  pendingWheelPan ??= { viewport, dx: 0, dy: 0, workspaceId: state.workspace?.id, focusRevision: state.canvasFocusRevision }
  pendingWheelPan.dx += dx
  pendingWheelPan.dy += dy
  deferCanvasRefresh(120)
  if (canvasPanFrame === 0) canvasPanFrame = window.requestAnimationFrame(() => {
    canvasPanFrame = 0
    const pan = pendingWheelPan
    pendingWheelPan = null
    if (pan === null || !pan.viewport.isConnected || document.hidden || !state.mapVisible || state.mode !== 'canvas'
      || state.dragging || state.canvasGesture || state.workspace?.id !== pan.workspaceId
      || state.canvasFocusRevision !== pan.focusRevision) return
    state.canvasCamera = { x: state.canvasCamera.x - pan.dx, y: state.canvasCamera.y - pan.dy }
    applyCanvasTransform()
    syncCanvasViewport()
  })
}

function wheelZoomDelta(event, viewport) {
  // Read deltaMode first: browsers may adapt deltaY's units when it is read.
  const mode = event.deltaMode
  const delta = event.deltaY
  const unit = mode === 1 ? WHEEL_LINE_PIXELS : mode === 2 ? Math.max(1, viewport.clientHeight) : 1
  const pixels = delta * unit
  return Number.isFinite(pixels) ? pixels : 0
}

function handleReadingWheel(event) {
  if (!(event.target instanceof Element)) return
  const surface = event.target.closest('.card-inspector, .detail-view')
  if (!(surface instanceof HTMLElement) || isEditableTarget(event.target)) return
  const delta = wheelZoomDelta(event, surface)
  if (delta === 0) return
  // Even at the limit, do not let this gesture fall through to page zoom.
  event.preventDefault()
  setReadingScale(Math.min(1.75, Math.max(.8, readingScale * Math.exp(-delta * .001))))
}

function queueWheelZoom(viewport, event) {
  if (state.dragging || state.canvasGesture) return
  const delta = wheelZoomDelta(event, viewport)
  if (delta === 0) return
  if (pendingWheelPan !== null) cancelCanvasZoom()
  if (canvasZoomAnimation !== null && canvasZoomAnimation.viewport !== viewport) cancelCanvasZoom()
  // Accumulate against the pending target, so high-rate input is not lost
  // between frames. Multiplicative zoom feels consistent at every scale.
  const base = canvasZoomAnimation?.targetZoom ?? state.zoom
  const targetZoom = Math.min(4, Math.max(.2, base * Math.exp(-delta * WHEEL_ZOOM_RATE * ZOOM_SPEED_FACTORS[preferences.zoomSpeed])))
  if (targetZoom === state.zoom) { cancelCanvasZoom(); return }
  const bounds = viewport.getBoundingClientRect()
  const localX = event.clientX - bounds.left
  const localY = event.clientY - bounds.top
  const anchor = { localX, localY,
    worldX: (localX - state.canvasCamera.x) / state.zoom,
    worldY: (localY - state.canvasCamera.y) / state.zoom }
  deferCanvasRefresh(120)
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
    cancelCanvasZoom()
    zoomCanvas(viewport, targetZoom, event.clientX, event.clientY, anchor)
    return
  }
  canvasZoomAnimation = { viewport, targetZoom, anchor,
    lastTime: canvasZoomAnimation?.lastTime ?? performance.now(),
    workspaceId: state.workspace?.id, focusRevision: state.canvasFocusRevision }
  if (canvasZoomFrame === 0) canvasZoomFrame = window.requestAnimationFrame(advanceCanvasZoom)
}

function advanceCanvasZoom(time) {
  canvasZoomFrame = 0
  const animation = canvasZoomAnimation
  if (animation === null) return
  if (!animation.viewport.isConnected || document.hidden || !state.mapVisible || state.mode !== 'canvas'
    || state.dragging || state.canvasGesture || state.workspace?.id !== animation.workspaceId
    || state.canvasFocusRevision !== animation.focusRevision) {
    cancelCanvasZoom()
    return
  }
  // Ease in log space using elapsed time rather than a fixed amount per frame.
  // A long frame is capped so resuming does not produce a sudden large jump.
  const elapsed = Math.min(64, Math.max(0, time - animation.lastTime))
  const distance = Math.log(animation.targetZoom / state.zoom)
  const nextZoom = Math.abs(distance) < .001 ? animation.targetZoom
    : state.zoom * Math.exp(distance * (1 - Math.exp(-elapsed / ZOOM_SMOOTHING_MS)))
  animation.lastTime = time
  deferCanvasRefresh(120)
  zoomCanvas(animation.viewport, nextZoom, 0, 0, animation.anchor)
  if (nextZoom === animation.targetZoom) {
    cancelCanvasZoom()
    syncCanvasViewport({ immediate: true })
  } else canvasZoomFrame = window.requestAnimationFrame(advanceCanvasZoom)
}

function setCanvasFocus(threadId) {
  if (threadId === state.focusedThreadId) return false
  if (threadId !== null && !visibleThreads(state.workspace?.threads ?? []).some(thread => thread.id === threadId)) return false
  resetCanvasInteraction()
  cancelCanvasZoom()
  // Both scopes share the current camera and zoom. Switching only changes
  // visibility; invalidate queued centering from earlier navigation as well.
  state.focusedThreadId = threadId
  state.canvasFocusRevision++
  state.canvasNeedsCenter = false
  state.selectedCardId = null
  state.inspectorCardId = null
  state.inspectorOpening = false
  cancelRegionWork()
  regionView = null
  bodyLoader.pause()
  invalidateCanvasGraph()
  return true
}

function reconcileCanvasFocus(threads, switched = false) {
  if (switched) {
    // A different workspace starts in its own all-conversation view.
    state.focusedThreadId = null
    state.canvasFocusRevision++
    state.canvasNeedsCenter = false
  } else if (state.focusedThreadId !== null && state.focusedThreadId !== undefined
    && !threads.some(thread => thread.id === state.focusedThreadId)) {
    setCanvasFocus(null)
  }
}

function queueActiveCardFocus() {
  const revision = state.canvasFocusRevision
  const workspaceId = state.workspace?.id
  const activeId = state.activeId
  window.requestAnimationFrame(() => {
    if (state.mode === 'canvas' && state.canvasFocusRevision === revision
      && state.workspace?.id === workspaceId && state.activeId === activeId) focusActiveCard()
  })
}

function focusActiveCard({ preferSelection = false } = {}) {
  const viewport = document.querySelector('.canvas-viewport')
  if (!(viewport instanceof HTMLElement)) return
  cancelCanvasZoom()
  const cards = state.canvasCards
  if (cards === undefined) return
  // Drafts win over the active conversation's latest turn; fall back to the
  // first card. Cards may be unmounted (outside the viewport), so the focus
  // target comes from the data model, never from DOM queries.
  const draft = state.draft === null ? undefined
    : state.draft.kind === 'new' ? { position: { x: 86, y: 82 } } : draftPlacement(cards)
  const activeCards = state.activeId === null || state.activeId === undefined ? [] : cards.filter(card => card.dshThreadId === state.activeId)
  const selected = preferSelection ? cards.find(card => card.id === state.selectedCardId) : undefined
  let card = selected ?? draft ?? activeCards.at(-1)
  if (card === undefined) {
    const latestId = canvasGraphCache?.latestByThread.get(state.activeId)?.id
    if (canvasGraphCache?.hiddenIds.has(latestId) && !canvasGraphCache.allCards.some(candidate =>
      candidate.dshThreadId === state.activeId && !canvasGraphCache.hiddenIds.has(candidate.id))) return
    card = cards[0]
  }
  if (card === undefined) return
  const { x: left, y: top } = card.position
  const bounds = viewport.getBoundingClientRect()
  state.canvasCamera = {
    x: bounds.width / 2 - (left + CARD_WIDTH / 2) * state.zoom,
    y: bounds.height / 2 - (top + CARD_HEIGHT / 2) * state.zoom,
  }
  applyCanvasTransform()
  syncCanvasViewport()
}

function fitCanvasCards(selectedOnly = false) {
  const viewport = document.querySelector('.canvas-viewport')
  if (!(viewport instanceof HTMLElement)) return
  const cards = selectedOnly ? (state.canvasCards ?? []).filter(card => card.id === state.selectedCardId) : state.canvasCards ?? []
  if (cards.length === 0) return
  // Read all cards in the current scope, including virtualized offscreen ones.
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const card of cards) {
    left = Math.min(left, card.position.x)
    top = Math.min(top, card.position.y)
    right = Math.max(right, card.position.x + CARD_WIDTH)
    bottom = Math.max(bottom, card.position.y + CARD_HEIGHT)
  }
  const bounds = viewport.getBoundingClientRect()
  const zoom = Math.min(4, Math.max(.2, Math.min(Math.max(1, bounds.width - 96) / (right - left), Math.max(1, bounds.height - 96) / (bottom - top))))
  cancelCanvasZoom()
  state.zoom = zoom
  state.canvasCamera = { x: bounds.width / 2 - (left + right) / 2 * zoom, y: bounds.height / 2 - (top + bottom) / 2 * zoom }
  applyCanvasTransform()
  syncCanvasViewport({ immediate: true })
  syncCanvasZoomLabel()
}

function openShortcutHelp() {
  if (document.querySelector('dialog[open]')) return
  resetCanvasInteraction()
  cancelCanvasZoom()
  const previous = document.activeElement
  const dialog = document.createElement('dialog')
  dialog.className = 'settings-dialog shortcut-dialog'
  dialog.setAttribute('aria-labelledby', 'synapse-shortcuts-title')
  const rows = [
    ['V / H', '选择阅读 / 持续平移模式'],
    ['Space + 左键拖动', '临时平移画布'],
    ['中键拖动 / 空白处拖动', '平移画布'],
    ['滚轮 / Shift + 滚轮', '纵向 / 横向平移（默认）'],
    ['Ctrl / ⌘ + 滚轮', '以鼠标位置缩放；触控板捏合也可缩放'],
    ['标题拖动 / 标题双击', '移动卡片 / 打开完整会话'],
    ['拖到另一张卡，看到「松开以合并」再松手', '合并两个已有回答的卡片（停留 0.75 秒）；移开或按 Esc 取消'],
    ['+ / − / 0', '中心缩放 / 恢复 100%'],
    ['Shift + 1 / Shift + 2', '适配当前范围 / 适配选中卡片'],
    ['F', '居中选中卡片或当前会话末轮，保持缩放'],
    ['Esc', '取消手势 → 关闭菜单或弹窗 → 输入框失焦 → 关闭阅读面板'],
    ['Ctrl / ⌘ + Enter', '发送消息（默认 Enter 换行）'],
    ['?', '打开此快捷键帮助'],
  ]
  dialog.innerHTML = `<header class="settings-head"><h2 id="synapse-shortcuts-title">操作与快捷键</h2><button type="button" aria-label="关闭快捷键帮助" autofocus>×</button></header><div class="settings-body"><table class="shortcut-table"><tbody>${rows.map(([keys, label]) => `<tr><th scope="row"><kbd>${escapeHtml(keys)}</kbd></th><td>${escapeHtml(label)}</td></tr>`).join('')}</tbody></table><p>地图快捷键仅在地图获得焦点时生效。正文可拖选文字、双击选词；单击卡片打开阅读面板。滚轮和发送方式可在设置中调整。离开地图请点击顶部「对话」。</p></div>`
  dialog.querySelector('button').addEventListener('click', () => dialog.close())
  dialog.addEventListener('close', () => {
    dialog.remove()
    if (state.mapVisible && previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
  }, { once: true })
  document.body.append(dialog)
  dialog.showModal()
}

let selectionFollowup = null
let selectionFollowupFrame = 0

function hideSelectionFollowup() {
  if (selectionFollowupFrame !== 0) {
    window.cancelAnimationFrame(selectionFollowupFrame)
    selectionFollowupFrame = 0
  }
  selectionFollowup = null
  const button = app.querySelector('.selection-followup')
  if (button instanceof HTMLButtonElement) button.hidden = true
}

function selectionFollowupTarget(range) {
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement
  const end = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement
  if (!(start instanceof Element) || !(end instanceof Element)) return null
  const answer = start.closest('.thread-answer')
  if (answer instanceof HTMLElement && answer.contains(end)) {
    const card = answer.closest('.thread-card[data-thread]:not(.draft-card)')
    if (card instanceof HTMLElement && card.dataset.thread !== undefined) return { threadId: card.dataset.thread }
  }
  const messageBody = start.closest('.message-assistant .message-body')
  const thread = currentThread()
  if (messageBody instanceof HTMLElement && messageBody.contains(end) && thread !== null) return { threadId: thread.id }
  return null
}

function updateSelectionFollowup() {
  selectionFollowupFrame = 0
  const button = app.querySelector('.selection-followup')
  const selection = window.getSelection()
  if (!(button instanceof HTMLButtonElement) || state.draft !== null || selection === null || selection.rangeCount !== 1 || selection.isCollapsed) return hideSelectionFollowup()
  const text = selection.toString().trim()
  const range = selection.getRangeAt(0)
  const target = text === '' || text.length > 4000 ? null : selectionFollowupTarget(range)
  const rect = range.getBoundingClientRect()
  if (target === null || rect.width === 0 || rect.height === 0) return hideSelectionFollowup()
  selectionFollowup = { ...target, text }
  button.dataset.thread = target.threadId
  button.style.left = `${Math.min(window.innerWidth - 12, Math.max(76, rect.right))}px`
  button.style.top = `${Math.min(window.innerHeight - 38, Math.max(8, rect.bottom + 8))}px`
  button.hidden = false
}

function queueSelectionFollowup() {
  if (selectionFollowupFrame !== 0) return
  selectionFollowupFrame = window.requestAnimationFrame(updateSelectionFollowup)
}

app.addEventListener('pointerdown', event => {
  const viewport = canvasViewport(event.target)
  const divider = event.target instanceof Element ? event.target.closest('.card-inspector-divider') : null
  if (divider instanceof HTMLElement) { beginCardInspectorResize(event, divider); return }
  if (!(viewport instanceof HTMLElement) || !(event.target instanceof Element) || state.mode !== 'canvas'
    || event.isPrimary === false || ![0, 1].includes(event.button) || activeCanvasGesture !== null || activeCardInspectorResize !== null) return
  const target = event.target
  if (isEditableTarget(target) || target.closest('form')) return
  const card = target.closest('.thread-card')
  const dragArea = target.closest('[data-drag-card], [data-card-drag-title]')
  const control = target.closest('button, a, select, [role="button"]')
  const pan = event.button === 1 || (event.button === 0 && (spacePan || canvasTool === 'pan'))
    || (event.button === 0 && card === null && control === null)
  if (pan || dragArea !== null) {
    event.preventDefault()
    viewport.focus({ preventScroll: true })
    beginCanvasGesture(event, viewport, pan ? null : card)
  } else if (control === null) viewport.focus({ preventScroll: true })
})

app.addEventListener('wheel', event => {
  const viewport = canvasViewport(event.target)
  if (!(viewport instanceof HTMLElement)) {
    if (event.ctrlKey && !event.defaultPrevented) handleReadingWheel(event)
    return
  }
  if (event.ctrlKey || event.metaKey) {
    event.preventDefault()
    queueWheelZoom(viewport, event)
    return
  }
  const card = event.target instanceof Element ? event.target.closest('.thread-card') : null
  if (card instanceof HTMLElement) {
    cancelCanvasZoom()
    // Over a card the wheel scrolls that card's own answer with the browser's
    // native wheel (OS-smooth, never a page jump per notch); the answer's
    // overscroll-behavior: contain stops the scroll chaining into the canvas.
    const scroller = event.target.closest('.thread-answer, textarea, .draft-quick-editor')
    if (scroller instanceof HTMLElement && scroller.scrollHeight > scroller.clientHeight) {
      deferCanvasRefresh()
      return
    }
    // A card with no scrollable answer swallows the wheel instead of zooming.
    event.preventDefault()
    deferCanvasRefresh()
    return
  }
  event.preventDefault()
  if (preferences.wheelBehavior === 'zoom' && !event.shiftKey) queueWheelZoom(viewport, event)
  else queueWheelPan(viewport, event)
}, { passive: false })

// Track pointer-down so the card click handler can tell a plain click from a
// text-selection or drag gesture; acting on the latter would re-render and
// wipe the user's selection.
let pointerDownPosition = null
app.addEventListener('pointerdown', event => {
  if (activeCanvasGesture !== null) return
  pointerDownPosition = { x: event.clientX, y: event.clientY }
  suppressCanvasClick = false
}, true)
app.addEventListener('pointerdown', event => {
  const button = event.target instanceof Element ? event.target.closest('.selection-followup') : null
  if (button instanceof HTMLButtonElement) event.preventDefault()
  else hideSelectionFollowup()
})
app.addEventListener('pointerup', queueSelectionFollowup)
app.addEventListener('scroll', hideSelectionFollowup, true)
document.addEventListener('selectionchange', queueSelectionFollowup)
function isEditableTarget(target) {
  return target instanceof Element && (target.closest('input, textarea, select') !== null || target.closest('[contenteditable]:not([contenteditable="false"])') !== null)
}

function handleMapEscape() {
  if (!state.mapVisible) return false
  if (activeCanvasGesture !== null || activeCardInspectorResize !== null) { resetCanvasInteraction(); return true }
  if (canvasZoomAnimation !== null || pendingWheelPan !== null) { cancelCanvasZoom(); return true }
  if (spacePan) { spacePan = false; syncCanvasInteraction(); return true }
  if (activeCanvasMenu !== null) { closeCanvasMenu(); return true }
  if (activeSelectMenu !== null) { closeSelectMenu(); return true }
  if (state.draft === null && typeof mergeFirst !== 'undefined' && mergeFirst !== null) {
    mergeFirst = null
    render()
    return true
  }
  const dialog = document.querySelector('dialog[open]')
  if (dialog instanceof HTMLDialogElement) { dialog.close(); return true }
  const input = document.activeElement
  if (isEditableTarget(input)) {
    input.blur()
    document.querySelector('.canvas-viewport')?.focus({ preventScroll: true })
    return true
  }
  if (state.mode === 'canvas' && state.inspectorCardId !== null) {
    closeCardInspector({ animate: false })
    document.querySelector('.canvas-viewport')?.focus({ preventScroll: true })
    return true
  }
  return false
}

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || !state.mapVisible) return
  if (event.key === 'Escape') {
    if (handleMapEscape()) event.preventDefault()
    return
  }
  const target = event.target
  if (document.querySelector('dialog[open]') || activeSelectMenu !== null || activeCanvasMenu !== null || isEditableTarget(target)) return
  if (typeof keyboardCardInspectorResize === 'function' && keyboardCardInspectorResize(event)) return
  const focused = document.activeElement
  if (state.mode !== 'canvas' || !(focused instanceof Element) || focused.closest('.canvas-viewport, .canvas-controls') === null) return
  // Space activates focused buttons; temporary panning belongs to the map.
  if (event.key === ' ' && focused.closest('button, [role="button"]') !== null) return
  if (event.ctrlKey || event.metaKey || event.altKey || activeCanvasGesture !== null) return
  const key = event.key.toLowerCase()
  if (key === ' ' && !event.repeat) { event.preventDefault(); spacePan = true; syncCanvasInteraction(); return }
  if (key === ' ') { event.preventDefault(); return }
  if (key === 'v' || key === 'h') { event.preventDefault(); setCanvasTool(key === 'v' ? 'select' : 'pan'); return }
  if (key === '+' || key === '=' || key === '-' || key === '_') {
    event.preventDefault()
    zoomCanvasAtCenter(key === '+' || key === '=' ? .1 : -.1)
  } else if (key === '0' && !event.shiftKey) {
    event.preventDefault()
    zoomCanvasAtCenter(1 - state.zoom)
  } else if (event.shiftKey && (event.code === 'Digit1' || event.code === 'Digit2')) {
    event.preventDefault()
    fitCanvasCards(event.code === 'Digit2')
  } else if (key === 'f') {
    event.preventDefault()
    focusActiveCard({ preferSelection: true })
  } else if (key === '?') { event.preventDefault(); openShortcutHelp() }
})
document.addEventListener('keyup', event => {
  if (event.code === 'Space' || event.key === ' ') { spacePan = false; syncCanvasInteraction() }
})
document.addEventListener('focusin', event => {
  if (isEditableTarget(event.target)) { spacePan = false; syncCanvasInteraction() }
})
window.addEventListener('blur', () => {
  // A release can move focus out of the iframe while a drag is still active.
  // Finish the gesture at its current position; Escape and a hidden window
  // still go through resetCanvasInteraction() and restore the original one.
  activeCardInspectorResize?.stop()
  if (activeCanvasGesture !== null) {
    activeCanvasGesture.stop()
    resetCanvasInteraction()
    return
  }
  resetCanvasInteraction()
})
document.addEventListener('visibilitychange', () => { if (document.hidden) resetCanvasInteraction() })

// Sending reuses the form submit path and its existing in-flight guard.
const composingInputs = new WeakSet()
app.addEventListener('compositionstart', event => { if (event.target instanceof HTMLTextAreaElement) composingInputs.add(event.target) })
app.addEventListener('compositionend', event => { if (event.target instanceof HTMLTextAreaElement) composingInputs.delete(event.target) })
app.addEventListener('keydown', event => {
  const input = event.target
  if (!(input instanceof HTMLTextAreaElement) || event.key !== 'Enter' || event.isComposing || event.keyCode === 229
    || composingInputs.has(input) || input.disabled) return
  const form = input.closest('form[data-draft], form[data-compose]')
  if (!(form instanceof HTMLFormElement)) return
  const modifierSend = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey
  const enterSend = preferences.sendShortcut === 'enter' && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey
  if (!modifierSend && !enterSend) return
  event.preventDefault()
  if (!event.repeat && input.value.trim() !== '') form.requestSubmit()
})

app.addEventListener('dblclick', event => {
  if (suppressCanvasClick || canvasTool === 'pan' || spacePan || state.mode !== 'canvas') return
  const title = event.target instanceof Element ? event.target.closest('.thread-title[data-action="select-card"]') : null
  if (!(title instanceof HTMLElement)) return
  const thread = state.workspace?.threads.find(item => item.id === title.dataset.thread)
  if (thread === undefined) return
  event.preventDefault()
  cancelCanvasZoom()
  state.activeId = thread.id
  state.mode = 'thread'
  state.detailTargetCardId = title.dataset.card ?? null
  state.detailReadingAnchor = state.detailTargetCardId
  render()
  void loadThreadHistory(thread)
})

app.addEventListener('auxclick', event => {
  if (event.button === 1 && canvasViewport(event.target) !== null) event.preventDefault()
})

app.addEventListener('click', async event => {
  if (event.target instanceof Element && canvasViewport(event.target) !== null && event.detail > 0
    && (suppressCanvasClick || (event.target.closest('.thread-card:not(.draft-card)') !== null && (spacePan || canvasTool === 'pan')))) return
  const button = event.target.closest('[data-action]')
  if (!(button instanceof HTMLElement) || button.dataset.action === 'select-card') {
    const card = event.target instanceof Element ? event.target.closest('.thread-card[data-thread]:not(.draft-card)') : null
    if (!(card instanceof HTMLElement)) {
      // Draft input/submit clicks are not empty-canvas clicks. Even an
      // intentional blank click deselects the map without closing the reader.
      if (event.target.closest('.draft-card, form[data-draft]')) return
      const viewport = canvasViewport(event.target)
      if (viewport instanceof HTMLElement && state.mode === 'canvas' && event.detail <= 1) {
        state.selectedCardId = null
        render()
      }
      return
    }
    if (event.target instanceof Element && event.target.closest('.node-handle, textarea, select, form, a')) return
    // A double-click selects a word and a drag selects a range; neither is a
    // select-click, so leave the selection intact instead of re-rendering.
    if (event.detail > 1) return
    if (event.detail > 0 && pointerDownPosition !== null
      && Math.hypot(event.clientX - pointerDownPosition.x, event.clientY - pointerDownPosition.y) >= DRAG_THRESHOLD) return
    const thread = state.workspace?.threads.find(item => item.id === card.dataset.thread)
    if (thread === undefined) return
    const cardId = card.dataset.cardId
    if (cardId === undefined) return
    if (state.draft === null && typeof mergeFirst !== 'undefined' && mergeFirst !== null && mergeFirst.workspaceId === state.workspace?.id) {
      pickMergeCard(cardId)
      return
    }
    state.activeId = thread.id
    state.selectedCardId = cardId
    openCardInspector(cardId)
    state.error = ''
    render()
    void loadThreadHistory(thread)
    // Bidirectional current-session sync: switch DSH's current session
    // without closing the map; the client confirms via synapse:current-session.
    if (thread.dshSessionId !== null) {
      if (thread.dshSessionId !== state.currentDsh?.id) state.mapCardSessionSwitches.add(thread.dshSessionId)
      post('synapse:activate-session', { sessionId: thread.dshSessionId })
    }
    return
  }
  const thread = state.workspace?.threads.find(item => item.id === button.dataset.thread)
  try {
    if (button.dataset.action === 'open-settings') { openSettings(); return }
    if (button.dataset.action === 'pick-merge-card') { pickMergeCard(button.dataset.card); return }
    if (button.dataset.action === 'unlink-merge-card') { unlinkMergeCard(button.dataset.card); return }
    if (button.dataset.action === 'cancel-merge-pick') { mergeFirst = null; render(); return }
    if (button.dataset.action === 'locate-merge-draft' && state.draft?.kind === 'merge') {
      closeCardInspector({ animate: false })
      focusActiveCard()
      if (!state.draft.sending) focusDraftInput()
      return
    }
    if (button.dataset.action === 'retry-draft-models') {
      if (state.draft !== null && !state.draft.sending) void loadDraftModels(state.draft, state.draft.modelSessionId ?? null)
      return
    }
    if (performCanvasAction(button.dataset.action)) return
    if (button.dataset.action === 'canvas-tool') { setCanvasTool(button.dataset.canvasTool); return }
    if (button.dataset.action === 'follow-selection') {
      const followup = selectionFollowup
      hideSelectionFollowup()
      if (followup !== null && thread !== undefined && thread.id === followup.threadId && state.draft === null) openContinue(thread, undefined, followup.text)
      return
    }
    if (button.dataset.action === 'insert-quick-phrase' && button.dataset.quickPhrase !== undefined) insertQuickPhrase(button.dataset.quickPhrase)
    if (button.dataset.action === 'open-quick-phrase-editor') { state.quickPhraseEditorOpen = true; render() }
    if (button.dataset.action === 'close-quick-phrase-editor') { state.quickPhraseEditorOpen = false; render() }
    if (button.dataset.action === 'add-quick-phrase') {
      const editor = button.closest('.draft-quick-phrase-add')
      const input = editor?.querySelector('input')
      if (input instanceof HTMLInputElement && addQuickPhrase(input.value)) {
        render()
        window.setTimeout(() => document.querySelector('.draft-quick-phrase-add input')?.focus(), 0)
      }
    }
    if (button.dataset.action === 'remove-quick-phrase') {
      const index = Number(button.dataset.quickPhraseIndex)
      if (Number.isInteger(index) && index >= 0 && index < state.quickPhrases.length) {
        state.quickPhrases.splice(index, 1)
        persistQuickPhrases()
        render()
      }
    }
    if (button.dataset.action === 'close') post('synapse:close')
    if (button.dataset.action === 'close-card-inspector') { closeCardInspector(); return }
    if (button.dataset.action === 'open-draft-reader') {
      const draft = state.draft
      if (draft?.kind !== 'continue' || !canvasGraphCache?.scopeCardIds.has(draft.anchorId)) return
      state.selectedCardId = draft.anchorId
      openCardInspector(draft.anchorId)
      render()
      if (!draft.sending) window.setTimeout(focusDraftInput, 0)
      return
    }
    if (button.dataset.action === 'hide-card-branch') { hideCardBranch(button.dataset.card); return }
    if (button.dataset.action === 'retry-bodies') {
      bodyLoader.retry()
      refreshCardInspector()
      updateRegionStatus()
      return
    }
    if (button.dataset.action === 'toggle-host-sidebar') { post('synapse:toggle-host-sidebar'); return }
    if (button.dataset.action === 'create-session') openNewSession()
    if (button.dataset.action === 'open-current' && state.currentDsh !== null) post('synapse:open-session', { sessionId: state.currentDsh.id })
    if (button.dataset.action === 'select-thread' && thread !== undefined) {
      if (state.focusedThreadId !== null && state.draft !== null) return setError('请先完成或取消正在编辑的追问或分支')
      state.mapCardSessionSwitches.clear()
      state.activeId = thread.id
      state.selectedCardId = null
      state.inspectorCardId = null
      state.inspectorOpening = false
      state.error = ''
      if (state.focusedThreadId !== null) setCanvasFocus(thread.id)
      else if (state.workspace !== null) revealConversationThread(conversationCards(state.workspace.threads), thread.id)
      render()
      // The state switch is instant, so the map has to show it: without this the
      // camera stayed on the previous conversation's cards (often thousands of
      // pixels away), and a click that worked looked like a dead button.
      queueActiveCardFocus()
      void loadThreadHistory(thread)
      // Bidirectional current-session sync: switch DSH's current session
      // without closing the map; the client confirms via synapse:current-session.
      if (thread.dshSessionId !== null) {
        if (thread.dshSessionId !== state.currentDsh?.id) state.mapCardSessionSwitches.add(thread.dshSessionId)
        post('synapse:activate-session', { sessionId: thread.dshSessionId })
      }
    }
    if (button.dataset.action === 'detail-prev' && thread !== undefined) changeDetailPage(thread, -1)
    if (button.dataset.action === 'detail-next' && thread !== undefined) changeDetailPage(thread, 1)
    if (button.dataset.action === 'show-thread' && thread !== undefined) { cancelCanvasZoom(); state.activeId = thread.id; state.mode = 'thread'; state.detailTargetCardId = button.dataset.card ?? null; state.detailReadingAnchor = state.detailTargetCardId; render(); void loadThreadHistory(thread) }
    if (button.dataset.action === 'show-canvas') { state.mode = 'canvas'; render() }
    if (button.dataset.action === 'toggle-card-children' && button.dataset.card !== undefined) {
      const cardId = button.dataset.card
      const collapsing = !state.collapsedCardIds.has(cardId)
      if (collapsing && state.workspace !== null) {
        const allCards = conversationCards(state.workspace.threads)
        const nextCollapsed = new Set(state.collapsedCardIds).add(cardId)
        const visibleCards = conversationGraphView(scopedConversationCards(allCards, visibleThreads(state.workspace.threads)), nextCollapsed).cards
        const visibleIds = new Set(visibleCards.map(card => card.id))
        const placement = draftPlacement(allCards)
        const parents = placement?.parents ?? (placement ? [placement.parent] : [])
        if (parents.some(card => !visibleIds.has(card.id))) return setError('请先完成或取消正在编辑的追问或分支')
        // The active session may be hidden too; only an unfinished draft
        // requires its source card to remain visible.
      }
      collapsing ? state.collapsedCardIds.add(cardId) : state.collapsedCardIds.delete(cardId)
      persistCollapsedCards()
      // Keep the viewport exactly where it is: folding is about hiding a
      // subtree, not about re-framing the canvas (moving the camera on every
      // fold is disorienting). Focus the handle without scrolling for a11y.
      render()
      window.setTimeout(() => document.querySelector(`[data-action="toggle-card-children"][data-card="${selectorValue(cardId)}"]`)?.focus({ preventScroll: true }), 0)
    }
    if (button.dataset.action === 'open-continue' && thread !== undefined) openContinue(thread, button.dataset.card)
    if (button.dataset.action === 'open-branch' && thread !== undefined) {
      const requestedSeq = Number(button.dataset.seq)
      if (button.dataset.card !== undefined && !Number.isInteger(requestedSeq)) return setError('请等待这张卡片的最终回答后再创建分支')
      const fallbackSeq = latestMessage(thread, 'assistant')?.sourceSeq
      openBranch(thread, Number.isInteger(requestedSeq) ? requestedSeq : fallbackSeq, button.dataset.card)
    }
    if (button.dataset.action === 'cancel-draft' && state.draft?.sending === false) {
      const readerCardId = inspectorFollowupDraft()?.anchorId
      state.draft = null
      state.quickPhraseEditorOpen = false
      render()
      if (readerCardId !== undefined) focusInspectorFollowup(readerCardId)
    }
    if (button.dataset.action === 'toggle-message' && button.dataset.message !== undefined) { state.expandedMessageIds.has(button.dataset.message) ? state.expandedMessageIds.delete(button.dataset.message) : state.expandedMessageIds.add(button.dataset.message); renderPreservingDetailScroll() }
    if (button.dataset.action === 'open-dsh' && thread?.dshSessionId !== null) post('synapse:open-session', { sessionId: thread.dshSessionId, seq: Number.isInteger(Number(button.dataset.seq)) ? Number(button.dataset.seq) : undefined })
    if (button.dataset.action === 'archive-thread' && thread !== undefined) await archiveThread(thread)
    if (button.dataset.action === 'focus-thread' || button.dataset.action === 'show-workspace') {
      if (state.draft !== null) return setError('请先完成或取消正在编辑的追问或分支')
      if (button.dataset.action === 'focus-thread' && state.focusedThreadId !== null) return
      if (setCanvasFocus(button.dataset.action === 'show-workspace' ? null : state.activeId)) render()
    }
    if (button.dataset.action === 'dismiss-error') { state.error = ''; render() }
  } catch (error) { setError(error) }
})

app.addEventListener('change', event => {
  const quickPhrase = event.target instanceof Element ? event.target.closest('[data-quick-phrase-index]') : null
  if (quickPhrase instanceof HTMLInputElement) {
    updateQuickPhrase(Number(quickPhrase.dataset.quickPhraseIndex), quickPhrase.value)
    return
  }
  const modelSelect = event.target.closest('[data-action="select-draft-model"]')
  if (modelSelect instanceof HTMLSelectElement) {
    const draft = state.draft
    if (draft !== null && !draft.sending && !modelSelect.disabled && modelSelect.value !== draftModelValue(draft.modelSelection)) {
      if (modelSelect.value === '') draft.modelSelection = undefined
      else {
        const [provider, model] = JSON.parse(modelSelect.value)
        draft.modelSelection = { provider, model }
      }
      // Efforts belong to the exact provider/model, even when two adapters
      // expose a model with the same ID. Do not carry an effort across routes.
      syncCanvasDraft()
    }
    return
  }
  const effortSelect = event.target.closest('[data-action="select-draft-effort"]')
  if (effortSelect instanceof HTMLSelectElement) {
    const draft = state.draft
    const selection = draft?.modelSelection
    if (selection === undefined || draft.sending || effortSelect.disabled) return
    const { provider, model } = selection
    const effort = effortSelect.value
    if (effort === '') draft.modelSelection = { provider, model }
    else if (draftModelEntry(draft)?.reasoning?.efforts.some(item => item.id === effort)) {
      draft.modelSelection = { provider, model, reasoningEffort: effort }
    }
    syncCanvasDraft()
    return
  }
  const select = event.target.closest('[data-action="select-workspace"]')
  if (!(select instanceof HTMLSelectElement)) return
  const choice = workspaceChoices().find(item => item.id === select.value)
  state.inspectorCardId = null
  state.inspectorOpening = false
  if (choice?.source === 'dsh') {
    // Map → native sync: switching workspaces moves DSH's current session to
    // the workspace's most recently updated session, keeping both sides in step.
    void openDshWorkspace(choice.id, { userInitiated: true }).then(opened => {
      if (!opened) return
      const threads = state.workspace?.threads ?? []
      const latest = threads
        .filter(thread => thread.dshSessionId !== null)
        .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))[0]
      const sessionId = latest?.dshSessionId ?? choice.sessionIds[0]
      if (sessionId !== undefined) post('synapse:activate-session', { sessionId })
    }).catch(setError)
  } else if (choice !== undefined) { state.selectedDshWorkspaceId = null; void openWorkspace(choice.id).catch(setError) }
})
app.addEventListener('input', event => { const input = event.target; if (input instanceof HTMLTextAreaElement && input.closest('[data-draft]') && state.draft !== null) state.draft.text = input.value })
app.addEventListener('submit', event => {
  const form = event.target
  if (!(form instanceof HTMLFormElement)) return
  if (form.matches('[data-draft]')) { event.preventDefault(); void submitDraft(); return }
  const thread = state.workspace?.threads.find(item => item.id === form.dataset.compose)
  const input = form.querySelector('textarea')
  if (thread === undefined || !(input instanceof HTMLTextAreaElement) || input.value.trim() === '') return
  event.preventDefault()
  const text = input.value.trim()
  input.value = ''
  void sendMessage(thread, text).catch(setError)
})

window.addEventListener('message', event => {
  if (event.source !== window.parent || event.origin !== window.location.origin || event.data?.source !== 'dsh-synapse') return
  const data = event.data
  if (data.type === 'synapse:escape') handleMapEscape()
  if (data.type === 'synapse:host-sidebar') {
    const next = data.collapsed === true
    if (state.sidebarCollapsed !== next) { state.sidebarCollapsed = next; render() }
    return
  }
  if (data.type === 'synapse:host-chrome') {
    const visible = data.hostToggleVisible !== false
    if (state.hostToggleVisible !== visible) { state.hostToggleVisible = visible; render() }
    return
  }
  if (data.type === 'synapse:map-opened') {
    state.mapVisible = true
    // Do NOT reset the camera here: toggling dialog<->map for the same
    // session must keep the user's viewport. A fresh canvas (canvasView
    // not initialized) still centers via renderCanvas; a real session switch
    // re-centers in the current-session handler below.
    state.mode = 'canvas'
    render()
    document.querySelector('.canvas-viewport')?.focus({ preventScroll: true })
    window.requestAnimationFrame(() => { post('synapse:map-ready'); queueFirstUseSupportPrompt() })
  }
  if (data.type === 'synapse:map-closed') pauseMapBodies()
  if (data.type === 'synapse:map-visible') { state.mapVisible = true; render(); queueFirstUseSupportPrompt() }
  if (data.type === 'synapse:theme') {
    hostTheme = data.dark === true ? 'dark' : 'light'
    applyPreferences()
  }
  if (data.type === 'synapse:workspaces') {
    const nextWorkspaces = Array.isArray(data.workspaces) ? data.workspaces.filter(workspace => typeof workspace?.id === 'string' && typeof workspace.title === 'string' && Array.isArray(workspace.sessionIds)) : []
    // DSH owns the archive set; mirror it so an archived session stops drawing
    // cards here too (issue #21 / #19).
    const nextArchived = new Set(Array.isArray(data.archivedSessionIds) ? data.archivedSessionIds.filter(id => typeof id === 'string') : [])
    // The parent re-sends this on every session-list change, i.e. on every
    // streamed chunk. Acting on an unchanged payload re-ran a whole workspace
    // load and rebuilt the canvas several times a second, which is what made
    // clicking feel unresponsive and switching workspaces feel stalled.
    const signature = JSON.stringify([nextWorkspaces, [...nextArchived].sort()])
    if (signature === state.workspacesSignature) return
    state.workspacesSignature = signature
    state.dshWorkspaces = nextWorkspaces
    state.archivedSessionIds = nextArchived
    pruneWorkspaceCaches()
    const current = currentDshWorkspace()
    if (current !== undefined && current.id !== state.selectedDshWorkspaceId) void openDshWorkspace(current.id).catch(setError)
    else if (state.selectedDshWorkspaceId !== null) void openDshWorkspace(state.selectedDshWorkspaceId).catch(setError)
    else if (canReplaceView()) render()
  }
  if (data.type === 'synapse:current-session') {
    const previousId = state.currentDsh?.id
    const previousSignature = sessionSignature(state.currentDsh)
    state.currentDsh = data.session
    const nextSignature = sessionSignature(data.session)
    const preserveCanvasCamera = previousId !== data.session?.id && state.mapCardSessionSwitches.delete(data.session?.id)
    const thread = currentDshThread()
    // A status update for the old host session can arrive while a map click is
    // opening another session. Only actual navigation reconciles selection.
    if (thread !== undefined && previousId !== data.session?.id) {
      const preserveSelectedCard = state.activeId === thread.id
      state.activeId = thread.id
      if (!preserveSelectedCard) {
        state.selectedCardId = null
        state.inspectorCardId = null
        state.inspectorOpening = false
      }
      if (state.focusedThreadId !== null) {
        const scope = conversationThreadScope(visibleThreads(state.workspace?.threads ?? []), state.focusedThreadId)
        if (!preserveCanvasCamera && state.draft === null && !scope.has(thread.id)) setCanvasFocus(thread.id)
      } else if (state.workspace !== null) revealConversationThread(conversationCards(state.workspace.threads), thread.id)
    }
    if (previousId !== data.session?.id) {
      // A real session switch: re-center on the new session's latest turn,
      // whether it lives in the same workspace (openCurrentWorkspace returns
      // false) or a different one (it resets the camera itself).
      void openCurrentWorkspace({ preserveCanvasCamera }).then(opened => {
        if (!opened && canReplaceView()) {
          render()
          if (!preserveCanvasCamera) focusActiveCard()
        }
      }).catch(setError)
    }
    // Only the fields the canvas draws matter here: the parent re-sends this
    // message for every streamed chunk, and re-rendering on each one queued a
    // full rebuild behind every click.
    else if (previousSignature !== nextSignature && canReplaceView()) render()
  }
  if (data.type === 'synapse:answer-waiting') updateCardActivitySessions('answerWaitingSessions', data.sessionIds)
  if (data.type === 'synapse:running-sessions') updateCardActivitySessions('runningSessions', data.sessionIds)
  if (data.type === 'synapse:live-reply' && typeof data.sessionId === 'string') {
    const thread = state.workspace?.threads.find(item => item.dshSessionId === data.sessionId)
    if (thread !== undefined) {
      if (data.running === true && state.mapVisible && !document.hidden) {
        state.liveReplies.set(data.sessionId, { running: true, text: typeof data.text === 'string' ? data.text : '' })
        // Streaming: patch the live card's answer in place instead of
        // rebuilding the whole canvas on every chunk; a full render reconciles
        // at stream end. The detail view is single-thread, so keep its cheap
        // throttled full render.
        if (state.mode === 'canvas') { queueTranscriptLive(data.sessionId); scheduleLiveCardUpdate(data.sessionId) }
        else if (canReplaceView()) scheduleLiveRender()
      } else {
        const wasRunning = state.liveReplies.delete(data.sessionId)
        if (wasRunning && data.running === false) invalidateTranscriptTail(data.sessionId)
        invalidateCanvasGraph()
        if (canReplaceView() || state.pendingReplies.has(data.sessionId)) renderPreservingDetailScroll()
      }
    }
  }
  if (data.type === 'synapse:forked-session' || data.type === 'synapse:created-session' || data.type === 'synapse:message-sent') settleRpc(data.requestId, data.session ?? data)
  if (data.type === 'synapse:archived-session' || data.type === 'synapse:models' || data.type === 'synapse:merge-checked') settleRpc(data.requestId, data)
  if (data.type === 'synapse:bridge-error') { settleRpc(data.requestId, undefined, new Error(data.message)); if (data.requestId === undefined) setError(data.message) }
})

post('synapse:request-current')
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearViewCaches()
    state.liveReplies.clear()
    state.answerWaitingSessions.clear()
    state.runningSessions.clear()
    hideSelectionFollowup()
    releaseRenderedBodies()
  }
  else if (state.mapVisible) { post('synapse:request-current'); render(); queueFirstUseSupportPrompt() }
})
window.addEventListener('pagehide', pauseMapBodies)
window.addEventListener('pageshow', event => {
  if (event.persisted && window.parent === window) { state.mapVisible = true; render(); queueFirstUseSupportPrompt() }
})
let polling = false
let projectionPollFailures = 0
let projectionPollAfter = 0
let projectionPollWorkspaceId = null
let projectionPollError = ''
let liveRenderTimer = 0
let liveCardFrame = 0
let liveCardSessionId = null
function scheduleLiveCardUpdate(sessionId) {
  // Coalesce streaming chunks to one DOM patch per animation frame.
  liveCardSessionId = sessionId
  if (liveCardFrame !== 0) return
  liveCardFrame = window.requestAnimationFrame(() => {
    liveCardFrame = 0
    if (liveCardSessionId === null) return
    const id = liveCardSessionId
    liveCardSessionId = null
    applyLiveReplyToCard(id)
  })
}
function applyLiveReplyToCard(sessionId) {
  if (state.mode !== 'canvas') return
  // Never patch cards mid-gesture: the reflow would compete with the drag or
  // pan frame; the next live-reply chunk re-applies after the gesture ends.
  if (state.dragging || state.canvasGesture) return
  const thread = state.workspace?.threads.find(item => item.dshSessionId === sessionId)
  if (thread === undefined) return
  const live = state.liveReplies.get(sessionId)
  if (live?.running !== true) return
  const dataCard = canvasGraphCache?.latestByThread.get(thread.id)
  if (!dataCard || dataCard.answer !== null && !dataCard.answer.pending) return
  dataCard.answer = { kind: 'assistant', text: live.text, pending: true }
  if (dataCard.id === state.inspectorCardId && inspectorBodyTimer === 0) {
    inspectorBodyTimer = window.setTimeout(() => { inspectorBodyTimer = 0; refreshCardInspector() }, 100)
  }
  // Overview cards use previews and never parse a full streamed response.
  if (regionView?.overview) return
  if (regionElements.has(dataCard.id)) {
    regionDirtyCards.add(dataCard.id)
    syncCanvasViewport()
  }
}
function scheduleLiveRender() {
  if (liveRenderTimer !== 0 || !canReplaceView()) return
  liveRenderTimer = window.setTimeout(() => {
    liveRenderTimer = 0
    if (canReplaceView()) renderPreservingDetailScroll()
  }, 120)
}
async function pollProjection() {
  if (polling || !state.mapVisible || document.hidden || state.workspaceLoadBusy || !canReplaceView()) return
  const targetWorkspaceId = () => state.selectedDshWorkspaceId ?? currentDshWorkspace()?.id ?? state.workspace?.id ?? state.dshWorkspaces[0]?.id ?? null
  const workspaceId = targetWorkspaceId()
  if (workspaceId !== projectionPollWorkspaceId) {
    projectionPollWorkspaceId = workspaceId
    projectionPollFailures = 0
    projectionPollAfter = 0
  }
  if (Date.now() < projectionPollAfter) return
  polling = true
  try {
    await refreshProjection()
    projectionPollFailures = 0
    projectionPollAfter = 0
    if (projectionPollError !== '' && state.error === projectionPollError) {
      state.error = ''
      if (canReplaceView()) render()
    }
    projectionPollError = ''
  } catch (error) {
    projectionPollFailures += 1
    projectionPollAfter = Date.now() + Math.min(30_000, 1_000 * 2 ** Math.min(projectionPollFailures, 5))
    // An old workspace request cannot put an error over a newer user choice.
    if (workspaceId === targetWorkspaceId()) {
      const message = `自动刷新失败：${error instanceof Error ? error.message : String(error)}`
      if (projectionPollError !== message) {
        const mayShowError = state.error === '' || state.error === projectionPollError
        projectionPollError = message
        if (mayShowError) {
          state.error = message
          if (canReplaceView()) render()
        }
      }
    }
  } finally { polling = false }
}
void pollProjection().then(queueFirstUseSupportPrompt)
window.setInterval(() => { void pollProjection() }, 1_000)
window.addEventListener('resize', () => {
  syncCardInspectorLayout()
  syncCanvasViewport({ immediate: true })
})
