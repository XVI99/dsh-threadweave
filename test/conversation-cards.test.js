import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const CARD_WIDTH = 310
const CARD_HEIGHT = 276
const CARD_GAP_Y = 42
const TURN_PITCH = 365

async function loadConversationCards() {
  const source = await readFile(new URL('../app.js', import.meta.url), 'utf8')
  const cacheSource = await readFile(new URL('../browser-cache.js', import.meta.url), 'utf8')
  const start = source.indexOf('function overlapsCard')
  const end = source.indexOf('function canvasConnectors')
  const context = { globalThis: {}, CARD_WIDTH, CARD_HEIGHT, CARD_GAP_Y, CAMERA_INSET_X: 56, CAMERA_INSET_Y: 56, MAP_FACE_TEXT: 300,
    messagesFor: thread => thread.messages, renderMarkdown: String, escapeHtml: String, hydratedCard: card => card,
    state: { branchAnchors: new Map(), cardPositions: new Map(), liveReplies: new Map(), collapsedCardIds: new Set(), answerWaitingSessions: new Set(), runningSessions: new Set() } }
  vm.createContext(context)
  const face = source.slice(source.indexOf('function conversationCard('), source.indexOf('function draftModelValue('))
  vm.runInContext(`${cacheSource}\n${source.slice(start, end)}\n${face};globalThis.conversationCards = conversationCards;globalThis.conversationGraphView = conversationGraphView;globalThis.initialCanvasCamera = initialCanvasCamera`, context)
  return { conversationCards: context.globalThis.conversationCards, conversationGraphView: context.globalThis.conversationGraphView, initialCanvasCamera: context.globalThis.initialCanvasCamera, conversationCard: context.conversationCard, connectorPath: context.connectorPath, state: context.state }
}

test('a lower merge link crosses the row gap rather than a following card on the source row', async () => {
  const { connectorPath } = await loadConversationCards()
  const from = { x: 86, y: 82 }
  const merge = { x: from.x + TURN_PITCH * 2, y: from.y + CARD_HEIGHT + CARD_GAP_Y }
  const path = connectorPath(from, merge, -12)
  const bottom = from.y + CARD_HEIGHT
  const through = bottom + CARD_GAP_Y / 2
  assert.match(path, new RegExp(`^M \\d+ ${bottom} C.*L \\d+ ${through} C`))
  assert.ok(!connectorPath(from, merge).includes(' L '), 'regular follow-up connectors are unchanged')
})

test('projects each user question in one DSH session as a connected canvas card', async () => {
  const { conversationCards } = await loadConversationCards()
  const cards = conversationCards([{
    id: 'session-1', parentId: null, position: { x: 86, y: 82 },
    messages: [
      { kind: 'user', text: '第一个问题', sourceSeq: 1 },
      { kind: 'assistant', text: '第一个回答草稿', sourceSeq: 2 },
      { kind: 'assistant', text: '第一个最终回答', sourceSeq: 3 },
      { kind: 'user', text: '第二个问题', sourceSeq: 4 },
      { kind: 'assistant', text: '第二个最终回答', sourceSeq: 5 },
    ],
  }])

  assert.equal(cards.length, 2)
  assert.equal(cards[0].question, '第一个问题')
  assert.equal(cards[0].answer.text, '第一个最终回答')
  assert.equal(cards[1].question, '第二个问题')
  assert.equal(cards[1].parentId, cards[0].id)
  assert.equal(cards[1].position.x, cards[0].position.x + 365)
  assert.equal(cards[0].canContinue, undefined)
  assert.equal(cards[1].canContinue, true)
})

test('marks only the latest running card, with native questions taking precedence in both zoom views', async () => {
  const { conversationCards, conversationCard, state } = await loadConversationCards()
  const threads = [
    { id: 'thread-a', dshSessionId: 'session-a', parentId: null, messages: [
      { kind: 'user', text: 'Earlier', sourceSeq: 1 },
      { kind: 'assistant', text: 'A normal question?', sourceSeq: 2 },
      { kind: 'user', text: 'Current', sourceSeq: 3 },
      { kind: 'assistant', text: 'Partial answer', pending: true },
    ] },
    { id: 'thread-b', dshSessionId: 'session-b', parentId: null, messages: [{ kind: 'user', text: 'Other', sourceSeq: 1 }] },
  ]
  const cards = conversationCards(threads)
  const graph = { childCounts: new Map() }
  state.runningSessions.add('session-a')
  state.selectedCardId = cards[1].id
  for (const overview of [false, true]) {
    const html = cards.map(card => conversationCard(card, graph, overview))
    assert.doesNotMatch(html[0] + html[2], /running-card|运行中|awaiting-answer|等待你回答/)
    assert.match(html[1], /selected.*running-card/)
    assert.match(html[1], /class="card-running-badge card-activity-badge"><svg aria-hidden="true".*<\/svg>运行中<\/span>/)
    state.answerWaitingSessions.add('session-a')
    const waiting = conversationCard(cards[1], graph, overview)
    assert.match(waiting, /selected.*awaiting-answer/)
    assert.match(waiting, /class="answer-wait-badge card-activity-badge" data-action="open-dsh" data-thread="thread-a" title=/)
    assert.match(waiting, /<svg aria-hidden="true"[^\n]*<\/svg>等待你回答<\/button>/)
    assert.doesNotMatch(waiting, /running-card|运行中|正在回复/)
    state.answerWaitingSessions.clear()
    assert.match(conversationCard(cards[1], graph, overview), /运行中/)
  }
  threads[0].messages[3] = { kind: 'assistant', text: 'Completed answer', sourceSeq: 4 }
  threads[0].messages.push({ kind: 'user', text: 'New turn with no partial text', sourceSeq: 5 })
  const [, previous, latest] = conversationCards(threads)
  assert.doesNotMatch(conversationCard(previous, graph), /running-card|运行中/)
  assert.match(conversationCard(latest, graph), /running-card.*运行中/s)
  state.runningSessions.clear()
  assert.doesNotMatch(conversationCard(latest, graph), /running-card|运行中|awaiting-answer|等待你回答/)
})

test('keeps a failed turn visible when Harness produces no assistant message', async () => {
  const { conversationCards } = await loadConversationCards()
  const [card] = conversationCards([{
    id: 'session-error', parentId: null, position: { x: 86, y: 82 },
    messages: [
      { kind: 'user', text: '调用搜索', sourceSeq: 1 },
      { kind: 'error', text: 'QuotaExceeded: INSUFFICIENT_BALANCE: 余额不足', sourceSeq: 2 },
    ],
  }])

  assert.equal(card.answer, null)
  assert.equal(card.error.text, 'QuotaExceeded: INSUFFICIENT_BALANCE: 余额不足')
  assert.equal(card.canContinue, true)
})

test('connects a restored fork to its DSH seed boundary, not its canvas position', async () => {
  const { conversationCards } = await loadConversationCards()
  const cards = conversationCards([
    {
      id: 'parent', parentId: null, position: { x: 86, y: 82 },
      messages: [
        { kind: 'user', text: '第一轮', sourceSeq: 1 },
        { kind: 'assistant', text: '第一轮回答', sourceSeq: 2 },
        { kind: 'user', text: '第二轮', sourceSeq: 5 },
        { kind: 'assistant', text: '第二轮回答', sourceSeq: 6 },
        { kind: 'user', text: '第三轮', sourceSeq: 9 },
        { kind: 'assistant', text: '第三轮回答', sourceSeq: 10 },
      ],
    },
    {
      id: 'child', parentId: 'parent', sourceSeedLength: 8, position: { x: 9999, y: -9999 },
      messages: [
        { kind: 'user', text: '分支问题', sourceSeq: 9 },
        { kind: 'assistant', text: '分支回答', sourceSeq: 10 },
      ],
    },
  ])

  const parentTurns = cards.filter(card => card.dshThreadId === 'parent')
  const childTurn = cards.find(card => card.dshThreadId === 'child')
  assert.equal(childTurn.parentId, parentTurns[1].id)
})

test('uses a restored child message sequence to reconnect a legacy fork at its user turn', async () => {
  const { conversationCards } = await loadConversationCards()
  const cards = conversationCards([
    {
      id: 'parent', parentId: null, position: { x: 86, y: 82 },
      messages: [
        { kind: 'user', text: '你好', sourceSeq: 7 },
        { kind: 'assistant', text: '你好，我是助手。', sourceSeq: 111 },
        { kind: 'user', text: '你是谁', sourceSeq: 118 },
        { kind: 'assistant', text: '我是 DSH。', sourceSeq: 278 },
      ],
    },
    {
      id: 'child', parentId: 'parent', sourceSeedLength: null, position: { x: 1200, y: 900 },
      messages: [
        { kind: 'user', text: '代码是什么', sourceSeq: 121 },
        { kind: 'assistant', text: '代码是指令。', sourceSeq: 569 },
      ],
    },
  ])

  const parentTurns = cards.filter(card => card.dshThreadId === 'parent')
  const childTurn = cards.find(card => card.dshThreadId === 'child')
  assert.equal(childTurn.parentId, parentTurns[1].id)
})

test('places a fork beside the exact parent turn while avoiding overlap', async () => {
  const { conversationCards } = await loadConversationCards()
  const cards = conversationCards([
    {
      id: 'parent', parentId: null, position: { x: 86, y: 82 },
      messages: [
        { kind: 'user', text: '第一轮', sourceSeq: 1 },
        { kind: 'assistant', text: '第一轮回答', sourceSeq: 2 },
        { kind: 'user', text: '第二轮', sourceSeq: 5 },
        { kind: 'assistant', text: '第二轮回答', sourceSeq: 6 },
        { kind: 'user', text: '第三轮', sourceSeq: 9 },
        { kind: 'assistant', text: '第三轮回答', sourceSeq: 10 },
      ],
    },
    {
      id: 'child', parentId: 'parent', sourceSeedLength: 8, position: { x: 86, y: 900 },
      messages: [
        { kind: 'user', text: '第二轮分支', sourceSeq: 9 },
        { kind: 'assistant', text: '分支回答', sourceSeq: 10 },
      ],
    },
  ])

  const parentTurns = cards.filter(card => card.dshThreadId === 'parent')
  const childTurn = cards.find(card => card.dshThreadId === 'child')
  assert.equal(childTurn.parentId, parentTurns[1].id)
  assert.equal(childTurn.position.x, parentTurns[1].position.x + 365)
  assert.ok(childTurn.position.y > parentTurns[1].position.y)
})

test('keeps every turn of one branch on the same horizontal lane', async () => {
  const { conversationCards } = await loadConversationCards()
  const cards = conversationCards([
    {
      id: 'parent', parentId: null, position: { x: 86, y: 82 },
      messages: [
        { kind: 'user', text: '第一轮', sourceSeq: 1 },
        { kind: 'assistant', text: '第一轮回答', sourceSeq: 2 },
        { kind: 'user', text: '第二轮', sourceSeq: 5 },
        { kind: 'assistant', text: '第二轮回答', sourceSeq: 6 },
      ],
    },
    {
      id: 'child', parentId: 'parent', sourceSeedLength: 7, position: { x: 999, y: 999 },
      messages: [
        { kind: 'user', text: '分支第一轮', sourceSeq: 7 },
        { kind: 'assistant', text: '分支第一轮回答', sourceSeq: 8 },
        { kind: 'user', text: '分支第二轮', sourceSeq: 9 },
        { kind: 'assistant', text: '分支第二轮回答', sourceSeq: 10 },
        { kind: 'user', text: '分支第三轮', sourceSeq: 11 },
        { kind: 'assistant', text: '分支第三轮回答', sourceSeq: 12 },
      ],
    },
  ])

  const childTurns = cards.filter(card => card.dshThreadId === 'child')
  assert.equal(new Set(childTurns.map(card => card.position.y)).size, 1)
  assert.equal(childTurns[1].position.x, childTurns[0].position.x + 365)
  assert.equal(childTurns[2].position.x, childTurns[1].position.x + 365)
})

function layoutThread(id, sourceSeqs, parentId = null, sourceSeedLength) {
  return {
    id, dshSessionId: id, parentId, sourceSeedLength,
    messages: sourceSeqs.map(sourceSeq => ({ kind: 'user', text: `${id} ${sourceSeq}`, sourceSeq })),
  }
}

function autoLane(cards, threadId, count) {
  const lane = cards.filter(card => card.dshThreadId === threadId && !card.positionLocked)
  assert.equal(lane.length, count, `${threadId} automatic turn count`)
  for (const card of lane) {
    assert.equal(card.position.y, lane[0].position.y, `${card.id} stays in its session's lane`)
    assert.equal(card.position.x - lane[0].position.x, (card.turnIndex - lane[0].turnIndex) * TURN_PITCH,
      `${card.id} keeps its horizontal turn slot`)
  }
  return lane
}

function cardCoordinates(cards) {
  return Object.fromEntries(Array.from(cards, ({ id, position }) => [id, { ...position }]))
}

function assertNoCardOverlaps(cards) {
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const a = cards[i]
      const b = cards[j]
      assert.ok(Math.abs(a.position.x - b.position.x) >= CARD_WIDTH || Math.abs(a.position.y - b.position.y) >= CARD_HEIGHT,
        `${a.id} overlaps ${b.id} at ${JSON.stringify([a.position, b.position])}`)
    }
  }
}

test('lays out exact pairwise diamond and chained merges after their sources without displacing ordinary lanes', async () => {
  const { conversationCards, conversationCard, state } = await loadConversationCards()
  const withAnswers = (id, seqs, parentId, seedLength) => {
    const thread = layoutThread(id, seqs, parentId, seedLength)
    thread.messages = thread.messages.flatMap(row => [row, { kind: 'assistant', text: `${id} answer`, sourceSeq: row.sourceSeq + 1 }])
    return thread
  }
  const src = (sessionId, atSeq) => ({ sessionId, atSeq })
  const base = [withAnswers('root', [1, 5, 9, 13]), withAnswers('left', [8, 12], 'root', 8),
    withAnswers('right', [8, 12], 'root', 8), withAnswers('unrelated', [1, 5, 9, 13])]
  base[0].messages.splice(2, 0, { kind: 'assistant', text: 'later answer on the same turn', sourceSeq: 3 })
  const first = { ...withAnswers('merge-a', [2, 6]), mergeSources: [src('root', 2), src('left', 13)], createdAt: '2026-01-01' }
  const second = { ...withAnswers('merge-b', [2]), mergeSources: [src('root', 2), src('right', 13)], createdAt: '2026-01-02' }
  const joined = { ...withAnswers('merge-final', [2]), mergeSources: [src('merge-a', 7), src('merge-b', 3)], createdAt: '2026-01-03' }
  const pin = { x: 2050, y: 640 }
  state.cardPositions.set('left:turn:12', pin)
  const before = cardCoordinates(conversationCards(base))
  const cards = conversationCards([joined, ...base, second, first])
  const all = cardCoordinates(cards)
  const head = id => cards.find(card => card.dshThreadId === id && card.turnIndex === 0)
  for (const [id, position] of Object.entries(before)) assert.deepEqual(all[id], position)
  assert.deepEqual(all['left:turn:12'], pin)
  for (const [target, sources] of [[first, ['root:turn:1', 'left:turn:12']], [second, ['root:turn:1', 'right:turn:12']], [joined, ['merge-a:turn:6', 'merge-b:turn:2']]]) {
    const card = head(target.id)
    assert.deepEqual(Array.from(card.merge.sourceIds), sources)
    assert.equal(card.parentId, null)
    assert.equal(card.position.x, Math.max(...sources.map(id => all[id].x)) + TURN_PITCH)
    assert.match(conversationCard(card, { childCounts: new Map() }, true), /merge-card[^>]*>.*card-merge-badge[^>]*>合并会话/s)
  }
  assertNoCardOverlaps(cards)
  assert.deepEqual(cardCoordinates(conversationCards([...base, first, second, joined])), all)
})

test('keeps a same-session pair draft off the follow-up row and replaces it at exactly the preview position', async () => {
  const { conversationCards, state } = await loadConversationCards()
  const turns = (id, seqs) => {
    const thread = layoutThread(id, seqs)
    thread.messages = thread.messages.flatMap(row => [row, { kind: 'assistant', text: 'answer', sourceSeq: row.sourceSeq + 1 }])
    return thread
  }
  const threads = [turns('source', [1, 5, 9, 13]), turns('other', [1, 5, 9, 13])]
  const draft = { kind: 'merge', anchors: ['source:turn:1', 'source:turn:9'] }
  state.cardPositions.set('other:turn:13', { x: 1181, y: 400 })
  const before = cardCoordinates(conversationCards(threads, draft))
  assert.equal(draft.mergePosition.x, before['source:turn:9'].x + TURN_PITCH)
  assert.ok(draft.mergePosition.y >= before['source:turn:1'].y + CARD_HEIGHT + CARD_GAP_Y)
  const merge = { ...turns('merged', [2]), mergeSources: [{ sessionId: 'source', atSeq: 2 }, { sessionId: 'source', atSeq: 10 }] }
  const after = cardCoordinates(conversationCards([...threads, merge]))
  assert.deepEqual({ ...draft.mergePosition }, after['merged:turn:2'])
  delete after['merged:turn:2']
  assert.deepEqual(after, before)
})

test('keeps same-turn siblings and their nested branch in nearby, distinct lanes across recreated graphs', async () => {
  const threads = [
    layoutThread('main', [1, 5, 9, 13]),
    layoutThread('left', [8, 12, 16], 'main', 8),
    layoutThread('right', [8, 12, 16], 'main', 8),
    layoutThread('nested', [15, 19, 23], 'left', 15),
  ]
  const { conversationCards } = await loadConversationCards()
  const cards = conversationCards(threads)
  const main = autoLane(cards, 'main', 4)
  const left = autoLane(cards, 'left', 3)
  const right = autoLane(cards, 'right', 3)
  const nested = autoLane(cards, 'nested', 3)

  assert.equal(new Set([main, left, right, nested].map(lane => lane[0].position.y)).size, 4)
  for (const [branch, anchor] of [[left[0], main[1]], [right[0], main[1]], [nested[0], left[1]]]) {
    assert.equal(branch.parentId, anchor.id)
    assert.equal(branch.position.x, anchor.position.x + TURN_PITCH)
    const distance = branch.position.y - anchor.position.y
    assert.ok(distance >= CARD_HEIGHT && distance <= 3 * (CARD_HEIGHT + CARD_GAP_Y),
      `${branch.id} is close below ${anchor.id}, not ${distance}px away`)
  }
  assertNoCardOverlaps(cards)

  const recreated = await loadConversationCards()
  assert.deepEqual(cardCoordinates(recreated.conversationCards(structuredClone(threads))), cardCoordinates(cards))
})

test('packs dozens of siblings and nested branches without overlap or split rows', async () => {
  const { conversationCards } = await loadConversationCards()
  const threads = [layoutThread('main', [1, 5, 9])]
  for (let index = 0; index < 40; index++) {
    const id = `branch-${index}`
    threads.push(layoutThread(id, [8, 12, 16], 'main', 8))
    if (index % 4 === 0) threads.push(layoutThread(`${id}-child`, [15, 19, 23], id, 15))
  }
  const cards = conversationCards(threads)
  const rows = threads.map(thread => autoLane(cards, thread.id, 3)[0].position.y)
  assert.equal(new Set(rows).size, threads.length)
  assertNoCardOverlaps(cards)
})

test('inserting a nested branch shifts later automatic lanes together without moving earlier lanes or locks', async () => {
  const { conversationCards, state } = await loadConversationCards()
  const threads = [
    layoutThread('main', [1, 5, 9]),
    layoutThread('earlier', [8, 12, 16], 'main', 8),
    layoutThread('later', [8, 12, 16], 'main', 8),
    layoutThread('later-nested', [15, 19, 23], 'later', 15),
  ]
  const lockedId = 'later:turn:16'
  const saved = { x: -187, y: 1147 }
  state.cardPositions.set(lockedId, saved)
  const before = cardCoordinates(conversationCards(threads))
  const updated = conversationCards([...threads, layoutThread('inserted', [15, 19, 23], 'earlier', 15)])
  const after = cardCoordinates(updated)
  const earlier = [...autoLane(updated, 'main', 3), ...autoLane(updated, 'earlier', 3)]
  const inserted = autoLane(updated, 'inserted', 3)
  const later = [...autoLane(updated, 'later', 2), ...autoLane(updated, 'later-nested', 3)]

  for (const card of earlier) assert.deepEqual(after[card.id], before[card.id], `${card.id} is unaffected`)
  assert.deepEqual(before[lockedId], saved)
  assert.deepEqual(after[lockedId], saved)
  const shift = after[later[0].id].y - before[later[0].id].y
  assert.ok(shift > 0, 'the later lanes make room for the inserted branch')
  assert.ok(inserted[0].position.y < after[later[0].id].y)
  for (const card of later) {
    assert.deepEqual(after[card.id], { x: before[card.id].x, y: before[card.id].y + shift },
      `${card.id} shifts by the same vertical amount as the other affected automatic turns`)
  }
  assertNoCardOverlaps(updated)
})

test('a branch draft reserves the same lane as the committed card and leaves no ghost after cancellation', async () => {
  const { conversationCards } = await loadConversationCards()
  const threads = [
    layoutThread('main', [1, 5, 9]),
    layoutThread('first', [8, 12, 16], 'main', 8),
    layoutThread('near', [15, 19], 'first', 15),
    layoutThread('deep', [20, 24], 'near', 20),
    layoutThread('separate', [1, 5, 9]),
  ]
  const before = cardCoordinates(conversationCards(threads))
  const draft = { kind: 'branch', parentId: 'main', atSeq: 6 }
  const preview = conversationCards(threads, draft)
  assert.equal(draft.branchPreview?.anchorId, 'main:turn:5')
  assert.equal(preview.length, Object.keys(before).length)
  assertNoCardOverlaps([...preview, { id: 'draft:branch', position: draft.branchPreview.position }])
  const committed = cardCoordinates(conversationCards([...threads, layoutThread('sent', [8], 'main', 8)]))
  assert.deepEqual({ ...draft.branchPreview.position }, committed['sent:turn:8'])
  delete committed['sent:turn:8']
  assert.deepEqual(cardCoordinates(preview), committed)
  assert.deepEqual(cardCoordinates(conversationCards(threads)), before)
})

test('a branch created at a manually placed turn starts beside that exact turn', async () => {
  const { conversationCards, state } = await loadConversationCards()
  const main = layoutThread('main-thread', [1, 5, 9])
  const branch = { ...layoutThread('branch-thread', [12, 16], main.id, 8), dshSessionId: 'dsh-branch' }
  state.branchAnchors.set(branch.dshSessionId, 'main-thread:turn:1')
  const locked = { x: 800, y: 500 }
  state.cardPositions.set('main-thread:turn:1', locked)
  const cards = conversationCards([main, branch])
  const child = autoLane(cards, branch.id, 2)[0]
  assert.equal(child.parentId, 'main-thread:turn:1')
  assert.equal(child.position.x, locked.x + TURN_PITCH)
  assert.ok(child.position.y >= locked.y + CARD_HEIGHT + CARD_GAP_Y)
  assert.deepEqual(cardCoordinates(cards)['main-thread:turn:1'], locked)
  assertNoCardOverlaps(cards)
})

test('growing a branch tree does not displace an independent compact row beside it', async () => {
  const { conversationCards } = await loadConversationCards()
  const main = layoutThread('main', [1])
  const branch = layoutThread('child', [4, 8], main.id, 4)
  const unrelated = layoutThread('unrelated', [1])
  const before = cardCoordinates(conversationCards([main, branch, unrelated]))
  const cards = conversationCards([main, branch, unrelated, layoutThread('nested', [12, 16], branch.id, 12)])
  assert.deepEqual(cardCoordinates(cards)['unrelated:turn:1'], before['unrelated:turn:1'])
  assertNoCardOverlaps(cards)
})

test('moves a whole automatic lane around a negative pin and an off-grid pin spanning the turn gap', async () => {
  const { conversationCards, state } = await loadConversationCards()
  const main = layoutThread('main', [1, 5, 9, 13])
  const negative = layoutThread('negative', [1])
  const gap = layoutThread('gap', [1])
  const baseline = autoLane(conversationCards([main]), 'main', 4)
  const negativePin = { x: -109, y: -65 }
  state.cardPositions.set('negative:turn:1', negativePin)

  const withNegative = conversationCards([main, negative])
  const clearedNegative = autoLane(withNegative, 'main', 4)
  assert.ok(clearedNegative[0].position.y > baseline[0].position.y, 'the negative pin obstructs the original lane')
  assertNoCardOverlaps(withNegative)

  // Start inside turn two and end inside turn three; the fourth turn is not
  // obstructed directly but must still move with the rest of the automatic lane.
  const gapPin = {
    x: clearedNegative[1].position.x + CARD_WIDTH - 21,
    y: clearedNegative[1].position.y + 21,
  }
  state.cardPositions.set('gap:turn-index:0', gapPin)
  const cards = conversationCards([main, negative, gap])
  const clearedBoth = autoLane(cards, 'main', 4)
  assert.ok(clearedBoth[0].position.y > clearedNegative[0].position.y, 'the spanning pin obstructs the next lane')
  assert.deepEqual(Array.from(clearedBoth, card => card.position.x), Array.from(baseline, card => card.position.x))
  const positions = cardCoordinates(cards)
  assert.deepEqual(positions['negative:turn:1'], negativePin)
  assert.deepEqual(positions['gap:turn:1'], gapPin)
  assertNoCardOverlaps(cards)

  const recreated = await loadConversationCards()
  recreated.state.cardPositions = structuredClone(state.cardPositions)
  assert.deepEqual(cardCoordinates(recreated.conversationCards(structuredClone([main, negative, gap]))), positions)
})

test('moves automatically placed cards below an occupied card instead of overlapping it', async () => {
  const { conversationCards } = await loadConversationCards()
  const cards = conversationCards([
    { id: 'first', parentId: null, position: { x: 86, y: 82 }, messages: [{ kind: 'user', text: '第一条', sourceSeq: 1 }] },
    { id: 'second', parentId: null, position: { x: 86, y: 220 }, messages: [{ kind: 'user', text: '第二条', sourceSeq: 1 }] },
  ])

  assert.equal(cards[0].position.y, 82)
  assert.ok(cards[1].position.y >= 400)
})

test('honors an in-memory dragged card position even far from the natural layout', async () => {
  const { conversationCards, state } = await loadConversationCards()
  state.cardPositions.set('session-1:turn:1', { x: 1280, y: 1280 })
  const cards = conversationCards([{
    id: 'session-1', parentId: null, position: { x: 86, y: 82 },
    messages: [
      { kind: 'user', text: '第一个问题', sourceSeq: 1 },
      { kind: 'assistant', text: '第一个回答', sourceSeq: 2 },
    ],
  }])

  assert.equal(cards[0].position.x, 1280)
  assert.equal(cards[0].position.y, 1280)
})

test('does not move later turns when an earlier card is dragged', async () => {
  const { conversationCards, state } = await loadConversationCards()
  state.cardPositions.set('session-1:turn:1', { x: 1280, y: 1280 })
  const cards = conversationCards([{
    id: 'session-1', parentId: null, position: { x: 86, y: 82 },
    messages: [
      { kind: 'user', text: '第一个问题', sourceSeq: 1 },
      { kind: 'assistant', text: '第一个回答', sourceSeq: 2 },
      { kind: 'user', text: '第二个问题', sourceSeq: 3 },
      { kind: 'assistant', text: '第二个回答', sourceSeq: 4 },
    ],
  }])

  assert.equal(cards[0].position.x, 1280)
  assert.equal(cards[1].position.x, 451)
  assert.equal(cards[1].position.y, 82)
})

test('keeps a dragged pending turn position after DSH assigns a source sequence', async () => {
  const { conversationCards, state } = await loadConversationCards()
  state.cardPositions.set('session-1:turn-index:0', { x: 740, y: 360 })
  const cards = conversationCards([{
    id: 'session-1', parentId: null, position: { x: 86, y: 82 },
    messages: [
      { kind: 'user', text: '第一个问题', sourceSeq: 21 },
      { kind: 'assistant', text: '第一个回答', sourceSeq: 22 },
    ],
  }])

  assert.equal(cards[0].position.x, 740)
  assert.equal(cards[0].position.y, 360)
})

test('derives root card positions from the visible graph instead of stale persisted thread pixels', async () => {
  const { conversationCards } = await loadConversationCards()
  const cards = conversationCards([
    { id: 'dirty-root', parentId: null, position: { x: 86, y: 3200 }, messages: [{ kind: 'user', text: '脏坐标会话', sourceSeq: 1 }] },
  ])

  assert.equal(cards[0].position.x, 86)
  assert.equal(cards[0].position.y, 82)
})

test('focuses a new-session draft before existing cards when initializing the canvas', async () => {
  const { initialCanvasCamera, state } = await loadConversationCards()
  state.draft = { kind: 'new', text: '', sending: false }
  state.zoom = 1
  const camera = initialCanvasCamera([{ id: 'old-card', position: { x: 86, y: 1600 } }])

  assert.equal(camera.x, -30)
  assert.equal(camera.y, -26)
})

test('collapsing a conversation card hides its complete linear descendant chain', async () => {
  const { conversationCards, conversationGraphView } = await loadConversationCards()
  const cards = conversationCards([{
    id: 'session-1', parentId: null,
    messages: [
      { kind: 'user', text: '第一轮', sourceSeq: 1 },
      { kind: 'assistant', text: '回答一', sourceSeq: 2 },
      { kind: 'user', text: '第二轮', sourceSeq: 3 },
      { kind: 'assistant', text: '回答二', sourceSeq: 4 },
      { kind: 'user', text: '第三轮', sourceSeq: 5 },
      { kind: 'assistant', text: '回答三', sourceSeq: 6 },
    ],
  }])

  const graph = conversationGraphView(cards, new Set([cards[0].id]))
  assert.deepEqual(Array.from(graph.cards, card => card.id), [cards[0].id])
  assert.equal(graph.childCounts.get(cards[0].id), 1)
  assert.equal(graph.descendantCounts.get(cards[0].id), 2)
})

test('collapsing a fork point hides all branch descendants without hiding another root', async () => {
  const { conversationCards, conversationGraphView } = await loadConversationCards()
  const cards = conversationCards([
    {
      id: 'parent', parentId: null,
      messages: [
        { kind: 'user', text: '父问题', sourceSeq: 1 },
        { kind: 'assistant', text: '父回答', sourceSeq: 2 },
        { kind: 'user', text: '父追问', sourceSeq: 5 },
        { kind: 'assistant', text: '父追问回答', sourceSeq: 6 },
      ],
    },
    {
      id: 'child', parentId: 'parent', sourceSeedLength: 4,
      messages: [
        { kind: 'user', text: '分支问题', sourceSeq: 4 },
        { kind: 'assistant', text: '分支回答', sourceSeq: 5 },
        { kind: 'user', text: '分支追问', sourceSeq: 6 },
      ],
    },
    { id: 'other-root', parentId: null, messages: [{ kind: 'user', text: '独立会话', sourceSeq: 1 }] },
  ])
  const forkPoint = cards.find(card => card.dshThreadId === 'parent' && card.turnIndex === 0)
  const graph = conversationGraphView(cards, new Set([forkPoint.id]))

  assert.deepEqual(Array.from(graph.cards, card => card.question).sort(), ['父问题', '独立会话'].sort())
  assert.equal(graph.childCounts.get(forkPoint.id), 2)
  assert.equal(graph.descendantCounts.get(forkPoint.id), 3)
})

test('expanding a card restores descendants at their original coordinates', async () => {
  const { conversationCards, conversationGraphView } = await loadConversationCards()
  const cards = conversationCards([{
    id: 'session-1', parentId: null,
    messages: [
      { kind: 'user', text: '第一轮', sourceSeq: 1 },
      { kind: 'assistant', text: '回答一', sourceSeq: 2 },
      { kind: 'user', text: '第二轮', sourceSeq: 3 },
    ],
  }])
  const originalPositions = cards.map(card => ({ ...card.position }))

  assert.equal(conversationGraphView(cards, new Set([cards[0].id])).cards.length, 1)
  const expanded = conversationGraphView(cards, new Set()).cards
  assert.equal(expanded.length, 2)
  assert.deepEqual(expanded.map(card => ({ ...card.position })), originalPositions)
})

test('a new descendant remains hidden while its ancestor is collapsed', async () => {
  const { conversationCards, conversationGraphView } = await loadConversationCards()
  const initialCards = conversationCards([{
    id: 'session-1', parentId: null,
    messages: [
      { kind: 'user', text: '第一轮', sourceSeq: 1 },
      { kind: 'assistant', text: '回答一', sourceSeq: 2 },
      { kind: 'user', text: '第二轮', sourceSeq: 3 },
    ],
  }])
  const collapsedId = initialCards[0].id
  const updatedCards = conversationCards([{
    id: 'session-1', parentId: null,
    messages: [
      { kind: 'user', text: '第一轮', sourceSeq: 1 },
      { kind: 'assistant', text: '回答一', sourceSeq: 2 },
      { kind: 'user', text: '第二轮', sourceSeq: 3 },
      { kind: 'assistant', text: '回答二', sourceSeq: 4 },
      { kind: 'user', text: '后来新增的第三轮', sourceSeq: 5 },
    ],
  }])

  const graph = conversationGraphView(updatedCards, new Set([collapsedId]))
  assert.deepEqual(Array.from(graph.cards, card => card.question), ['第一轮'])
  assert.equal(graph.descendantCounts.get(collapsedId), 2)
})

test('a collapsed ancestor hides nested collapse controls and expanding it preserves the child fold', async () => {
  const { conversationCards, conversationGraphView } = await loadConversationCards()
  const cards = conversationCards([{
    id: 'session-1', parentId: null,
    messages: [
      { kind: 'user', text: '第一轮', sourceSeq: 1 },
      { kind: 'assistant', text: '回答一', sourceSeq: 2 },
      { kind: 'user', text: '第二轮', sourceSeq: 3 },
      { kind: 'assistant', text: '回答二', sourceSeq: 4 },
      { kind: 'user', text: '第三轮', sourceSeq: 5 },
    ],
  }])

  const nested = conversationGraphView(cards, new Set([cards[0].id, cards[1].id]))
  assert.deepEqual(Array.from(nested.cards, card => card.question), ['第一轮'])
  const childOnly = conversationGraphView(cards, new Set([cards[1].id]))
  assert.deepEqual(Array.from(childOnly.cards, card => card.question), ['第一轮', '第二轮'])
})

test('cyclic collapsed roots stay visible and count unique descendants', async () => {
  const { conversationGraphView } = await loadConversationCards()
  const cards = [
    { id: 'a', parentId: 'b', dshThreadId: 'a' },
    { id: 'b', parentId: 'a', dshThreadId: 'b' },
  ]
  const graph = conversationGraphView(cards, new Set(['a', 'b']))

  assert.deepEqual(Array.from(graph.cards, card => card.id), ['a', 'b'])
  assert.equal(graph.descendantCounts.get('a'), 1)
  assert.equal(graph.descendantCounts.get('b'), 1)
})

async function loadProcessRecords() {
  const source = await readFile(new URL('../app.js', import.meta.url), 'utf8')
  const start = source.indexOf('function processState')
  const end = source.indexOf('function messagesForCard')
  const context = {
    globalThis: {},
    state: { expandedMessageIds: new Set(['m:process']) },
    escapeHtml: value => String(value).replace(/[&<>"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[character]),
  }
  vm.createContext(context)
  vm.runInContext(`${source.slice(start, end)};globalThis.processRecords = processRecords`, context)
  return context.globalThis.processRecords
}

test('renders a stored process entry by its status instead of failing every tool', async () => {
  const processRecords = await loadProcessRecords()

  const html = processRecords([
    { name: 'pws', status: 'done' },
    { name: 'read', status: 'pending' },
    { name: 'edit', status: 'failed' },
  ], 'm')

  assert.match(html, /pws<\/span><span class="process-status process-status-done">完成/)
  assert.match(html, /read<\/span><span class="process-status process-status-pending">等待结果/)
  assert.match(html, /edit<\/span><span class="process-status process-status-error">失败/)
  assert.doesNotMatch(html, /undefined/)
})

test('still reads a v3-era process entry that only carries error and result', async () => {
  const processRecords = await loadProcessRecords()

  const html = processRecords([
    { name: 'a', arguments: 'x', result: 'ok', error: null },
    { name: 'b', result: null, error: 'boom' },
    { name: 'c', result: null, error: null },
  ], 'm')

  assert.match(html, /a<\/span><span class="process-status process-status-done">完成/)
  assert.match(html, /b<\/span><span class="process-status process-status-error">失败/)
  assert.match(html, /c<\/span><span class="process-status process-status-pending">等待结果/)
})
