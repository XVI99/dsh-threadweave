import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import test from 'node:test'
import { mergeContextMessage, mergeSourcesFromEvent } from '../merge-context.js'
import { registerSessionActions } from '../session-actions.js'

const route = 'synapse/sendDraft'
const selection = { provider: 'adapter', model: 'alternate' }
const draft = { sessionId: 'target', requestId: 'draft-1', text: 'Example draft.\n  Exact text  ' }
const request = { request: { ...draft, ...selection } }
const forkRequest = { request: { ...draft, fork: true } }
const owner = () => ({ principal: { kind: 'owner' }, signal: new AbortController().signal })
const input = (id, kind = 'user', rpcId) => ({ id, source: { kind, rpcId } })

function agent(id, overrides = {}) {
  const operations = []
  const events = []
  const append = (type, data) => { events.push({ type, data, seq: events.length, time: events.length + 100 }) }
  const inbox = {
    nextTurn: [], nextStep: [],
    remove(itemId) {
      assert.equal(instance.held, true)
      const startStep = inbox.nextStep.findIndex(item => item.id === itemId)
      const startTurn = inbox.nextTurn.findIndex(item => item.id === itemId)
      if (startStep === -1 && startTurn === -1) return false
      operations.push(['remove', itemId])
      const start = startStep !== -1 ? startStep : startTurn
      const target = startStep !== -1 ? 'next-step' : 'next-turn'
      ;(startStep !== -1 ? inbox.nextStep : inbox.nextTurn).splice(start, 1)
      append('agent/inbox/spliced', { target, start, removedCount: 1, inserted: [], outcome: 'canceled' })
      return true
    },
  }
  const instance = {
    id, status: 'idle', inbox, operations, events, append, held: false,
    session: { id, header: { origin: 'user' }, inheritedEventCount: 0, snapshotEvents: () => [...events], get seq() { return events.length } },
    model: { select(value) { assert.equal(instance.held, true); operations.push(['select', value]); append('model/selection', value) } },
    inject(message) {
      assert.equal(instance.held, true)
      operations.push(['inject', message])
      const start = inbox.nextStep.length
      inbox.nextStep.push(message)
      append('agent/inbox/spliced', { target: 'next-step', start, inserted: [message] })
    },
    followup(message) {
      assert.equal(instance.held, true)
      operations.push(['send', message])
      const start = inbox.nextTurn.length
      inbox.nextTurn.push(message)
      append('agent/inbox/spliced', { target: 'next-turn', start, inserted: [message] })
    },
    runMaintenance(task) {
      if (instance.status !== 'idle' || instance.held) throw new Error('maintenance fence is occupied')
      instance.held = true
      return task(new AbortController().signal).finally(() => { instance.held = false })
    },
    ...overrides,
  }
  return instance
}

function seedFork(instance, message) {
  instance.session.inheritedEventCount = 1
  instance.append('agent/inbox/spliced', { inserted: [message] })
  instance.append('session/end-seed', { inherited: true })
  instance.inbox.nextTurn.push(message)
}

function leaseFor(instance, dispose = () => {}) {
  const { session, events } = instance
  return { header: { id: instance.id, ...session.header }, events: [...events], inheritedEventCount: session.inheritedEventCount, [Symbol.dispose]: dispose }
}

function host({ agents = [agent('target'), agent('other')], resolve, models, callConfig, archived = [], observe } = {}) {
  const live = new Map(agents.map(instance => [instance.id, instance]))
  const observed = []
  const logs = []
  let handler
  let installed
  let dispose
  let removed = false
  const ctx = {
    effect: setup => { dispose = setup() },
    connection: { fetch: { register(route) {
      installed = route.path
      handler = route.fetch
      assert.deepEqual(route.methods, ['POST'])
      assert.equal(route.requestBody, 'streaming')
      return () => { removed = true }
    } } },
    agents: { get: id => live.get(id) },
    workspaceRegistry: { archivedSessionIds: archived },
    sessionController: {
      async resolveAgent(id) {
        observed.push(['resume', id])
        if (resolve) return resolve(id, live)
        return live.has(id) ? { agent: live.get(id) } : { error: { code: 'session/not-found' } }
      },
      selectModel() { assert.fail('must not call the global-default-changing native command') },
      prompt() { assert.fail('must not send outside the serial admission fence') },
    },
    sessionQuery: { async observeSession(id, options) {
      observed.push(['observe', id])
      assert.equal(options.projectionMode, 'none')
      return observe ? observe(id, options, live) : leaseFor(live.get(id))
    } },
    agentDefaultModel: { saveSelection() { assert.fail('must not change the deployment default') } },
    llm: {
      listProviders: () => { observed.push(['providers']); return [{ id: 'adapter' }] },
      async listModels(provider) {
        observed.push(['models', provider])
        return models ? models(provider) : [{ id: 'alternate' }]
      },
      async resolveCallConfig(value, signal) {
        observed.push(['config', { ...value }])
        return callConfig ? callConfig(value, signal) : { ...value, reasoningEffort: value.reasoningEffort ?? 'adapter-default' }
      },
    },
    logger: { warn: error => logs.push(error) },
  }
  registerSessionActions(ctx)
  assert.equal(installed, '/api/synapse/sendDraft')
  return {
    live, observed, logs, dispose: () => dispose(), removed: () => removed,
    call: async (endpoint, payload, _peer = owner(), signal = new AbortController().signal) => {
      const response = await handler(new Request(`http://localhost/api/${endpoint}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal,
        body: JSON.stringify({ type: 'client-request', rpcId: 'test-rpc', method: endpoint, payload }),
      }))
      const value = await response.json()
      assert.equal(value.type, 'server-response')
      if (!signal.aborted) assert.equal(value.rpcId, 'test-rpc')
      return value.result
    },
  }
}

const code = result => {
  assert.equal(result.ok, false)
  return result.error.code
}

const ops = target => target.operations.map(([type]) => type)

test('uses only the requested cold Agent and changes only its model before enqueueing the exact native-shaped draft', async () => {
  const other = agent('other')
  const target = agent('target', { preset: 'recorded-for-target' })
  const fixture = host({ agents: [other], resolve(id, live) {
    assert.equal(id, 'target')
    live.set(id, target)
    return { agent: target }
  } })
  const body = { request: { ...request.request, clientTimeZone: 'Asia/Shanghai' } }
  assert.deepEqual(await fixture.call(route, body), { ok: true, value: { accepted: true, selected: selection } })
  assert.deepEqual(fixture.observed, [['providers'], ['models', 'adapter'], ['config', selection], ['resume', 'target'], ['observe', 'target']])
  assert.deepEqual(ops(target), ['select', 'send'])
  assert.deepEqual(target.operations[0][1], selection) // no pinned adapter default
  const message = target.operations[1][1]
  assert.match(message.id, /^[\da-f-]{36}$/)
  assert.deepEqual(message, {
    id: message.id, role: 'user', content: [{ type: 'text', text: draft.text }],
    source: { kind: 'user', rpcId: draft.requestId, clientTimeZone: 'Asia/Shanghai' },
  })
  assert.ok(Object.isFrozen(message.content[0]))
  assert.equal(target.preset, 'recorded-for-target')
  assert.deepEqual(other.operations, [])
})

test('the sole registered owner route rejects cancellation and standalone model/cleanup method names', async () => {
  const fixture = host()
  const transport = new AbortController()
  transport.abort()
  assert.equal(code(await fixture.call(route, request, owner(), transport.signal)), 'gateway/cancelled')
  for (const removed of ['synapse/prepareFork', 'synapse/selectModel']) {
    assert.equal(code(await fixture.call(removed, request)), 'gateway/bad-request')
  }
  assert.deepEqual(fixture.observed, [])
})

test('rejects malformed payloads, blank/oversized drafts, untyped model fields and invalid time zones', async () => {
  const fixture = host()
  const withChanges = changes => ({ request: { ...request.request, ...changes } })
  for (const body of [null, [], { request: null }, { ...request, peer: owner() }, { request: draft },
    withChanges({ address: { sessionId: 'other' } }), withChanges({ sessionId: '../other' }), withChanges({ requestId: {} }),
    withChanges({ text: '' }), withChanges({ text: '  \t\n' }), withChanges({ text: '片'.repeat(90_000) }),
    withChanges({ provider: [] }), withChanges({ reasoningEffort: null }), withChanges({ fork: 'true' })]) {
    assert.equal(code(await fixture.call(route, body)), 'gateway/bad-request')
  }
  for (const clientTimeZone of ['Mars/Olympus', '+08:00', 'PST', null]) {
    assert.equal(code(await fixture.call(route, withChanges({ clientTimeZone }))), 'session/invalid-time-zone')
  }
  assert.deepEqual(fixture.observed, [])
})

test('rejects unavailable provider, model or effort without resuming or mutating a Session', async () => {
  const fixture = host({ callConfig() { throw new Error('adapter rejected effort: private credential or path') } })
  for (const params of [{ provider: 'missing' }, { model: 'missing' }, { reasoningEffort: 'invalid' }]) {
    const result = await fixture.call(route, { request: { ...request.request, ...params } })
    assert.equal(code(result), 'session/model-unavailable')
    assert.doesNotMatch(result.error.message, /private|credential|path/)
  }
  assert.equal(fixture.observed.some(([type]) => type === 'resume'), false)
  assert.deepEqual(fixture.live.get('target').operations, [])
})

test('rejects an archived, missing, wrong, subagent-owned or writer-held Session', async () => {
  const cases = [
    [host({ archived: ['target'] }), 'session/archived'],
    [host({ agents: [] }), 'session/not-found'],
    [host({ resolve: (_id, live) => ({ agent: live.get('other') }) }), 'session/not-found'],
    [host({ resolve: () => ({ error: { code: 'session/agent-busy' } }) }), 'session/agent-busy'],
    [host({ resolve: () => ({ error: { code: 'session/writer-held' } }) }), 'session/writer-held'],
  ]
  for (const [fixture, expectedCode] of cases) {
    assert.equal(code(await fixture.call(route, request)), expectedCode)
    for (const instance of fixture.live.values()) assert.deepEqual(instance.operations, [])
  }
  assert.deepEqual(cases[0][0].observed, [])
})

test('refuses running/queued work and work arriving during asynchronous observation', async () => {
  const target = agent('target')
  let arrive = false
  const fixture = host({ agents: [target], async observe() {
    const cut = leaseFor(target)
    if (arrive) {
      await Promise.resolve()
      assert.equal(target.held, true)
      const native = input('arriving-during-observation')
      target.inbox.nextTurn.push(native)
      target.append('agent/inbox/spliced', { inserted: [native] })
    }
    return cut
  } })
  target.status = 'running'
  assert.equal(code(await fixture.call(route, request)), 'session/agent-busy')
  target.status = 'idle'
  target.inbox.nextTurn.push(input('queued'))
  assert.equal(code(await fixture.call(route, request)), 'session/agent-busy')
  target.inbox.nextTurn.length = 0
  target.inbox.nextStep.push(input('retry', 'retry'))
  assert.equal(code(await fixture.call(route, request)), 'session/agent-busy')
  target.inbox.nextStep.length = 0
  arrive = true
  assert.equal(code(await fixture.call(route, request)), 'session/agent-busy')
  assert.deepEqual(target.operations, [])
  target.inbox.nextTurn.length = 0
  target.inbox.nextStep.push(input('context', 'runtime-context'))
  arrive = false
  assert.deepEqual(await fixture.call(route, request), { ok: true, value: { accepted: true, selected: selection } })
})

test('cancellation and unload during asynchronous validation cannot resume or mutate', async () => {
  const commenced = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const fixture = host({ async callConfig() { commenced.resolve(); return finish.promise } })
  const pending = fixture.call(route, request)
  await commenced.promise
  await fixture.dispose()
  assert.equal(fixture.removed(), true)
  finish.resolve()
  assert.equal(code(await pending), 'gateway/cancelled')
  assert.equal(fixture.observed.some(([type]) => type === 'resume'), false)
  assert.deepEqual(fixture.live.get('target').operations, [])
})

test('fork cleanup, explicit model selection and draft admission share one target-only maintenance fence', async () => {
  const target = agent('target')
  const other = agent('other')
  const inherited = input('inherited')
  seedFork(target, inherited)
  other.inbox.nextTurn.push(input('parent-work'))
  let disposed = 0
  const fixture = host({ agents: [target, other], async observe(id, { signal }) {
    assert.equal(id, 'target')
    assert.equal(signal.aborted, false)
    assert.equal(target.held, true)
    return leaseFor(target, () => { disposed += 1 })
  } })
  const thinking = { ...selection, reasoningEffort: 'high' }
  const response = await fixture.call(route, { request: { ...forkRequest.request, ...thinking } })
  assert.deepEqual(response, { ok: true, value: { accepted: true, selected: thinking } })
  assert.deepEqual(ops(target), ['remove', 'select', 'send'])
  assert.deepEqual(target.operations[1][1], thinking)
  assert.deepEqual(target.inbox.nextTurn.map(message => message.source.rpcId), [draft.requestId])
  assert.deepEqual(other.inbox.nextTurn, [input('parent-work')])
  assert.deepEqual(other.operations, [])
  assert.equal(disposed, 1)
})

test('fork using the existing model does not read or change model settings; unsafe forks do not send', async () => {
  const fixture = host()
  const target = fixture.live.get('target')
  const notForked = await fixture.call(route, forkRequest)
  assert.equal(code(notForked), 'synapse/fork-not-ready')
  assert.match(notForked.error.message, /继承边界/)
  assert.deepEqual(ops(target), [])
  seedFork(target, input('inherited'))
  assert.deepEqual(await fixture.call(route, forkRequest), { ok: true, value: { accepted: true } })
  assert.deepEqual(ops(target), ['remove', 'send'])
  assert.ok(fixture.observed.every(([type]) => ['resume', 'observe'].includes(type)))
})

test('an already accepted request succeeds while running or offline, without resending or changing the model', async () => {
  const target = agent('target')
  let available = true
  const fixture = host({ agents: [target], async callConfig() {
    if (!available) throw new Error('unavailable')
  } })
  assert.equal((await fixture.call(route, request)).ok, true)
  target.status = 'running'
  const already = { ok: true, value: { accepted: true, alreadySent: true } }
  assert.deepEqual(await fixture.call(route, request), already)
  assert.equal(code(await fixture.call(route, { request: { ...request.request, requestId: 'different' } })), 'session/agent-busy')
  available = false
  assert.deepEqual(await fixture.call(route, request), already)
  assert.deepEqual(ops(target), ['select', 'send'])
})

test('a previously inherited receipt is never this fork’s request, including a reused message identity', async () => {
  const target = agent('target')
  const inherited = input('inherited-id', 'user', draft.requestId)
  seedFork(target, inherited)
  target.append('agent/inbox/spliced', { inserted: [inherited] })
  const fixture = host({ agents: [target] })
  assert.equal(code(await fixture.call(route, forkRequest)), 'synapse/fork-not-ready')
  assert.deepEqual(ops(target), [])
})

test('two source observations are read-only and merge context is enqueued before the new prompt', async () => {
  const target = agent('target')
  const sourceA = agent('source-a')
  const sourceB = agent('source-b')
  for (const source of [sourceA, sourceB]) {
    source.append('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: `question ${source.id}` }] })
    source.append('assistant/message', { message: { content: [{ type: 'text', text: `answer ${source.id}` }] } })
    for (const event of source.events) event.surfaceOp = 'append'
  }
  const merge = { request: { ...draft, ...selection, mergeSources: [{ sessionId: sourceA.id, atSeq: 1 }, { sessionId: sourceB.id, atSeq: 1 }] } }
  const fixture = host({ agents: [target, sourceA, sourceB] })
  assert.deepEqual(await fixture.call(route, merge), { ok: true, value: { accepted: true, selected: selection } })
  assert.deepEqual(ops(target), ['select', 'inject', 'send'])
  const context = target.operations[1][1]
  assert.equal(context.source.kind, 'synapse-merge')
  assert.deepEqual(mergeSourcesFromEvent(JSON.parse(JSON.stringify(target.events[1])), 'target'), merge.request.mergeSources)
  assert.match(context.content[0].text, /answer source-a[\s\S]*answer source-b/)
  assert.equal(target.operations[2][1].content[0].text, draft.text)
  assert.deepEqual(sourceA.operations, [])
  assert.deepEqual(sourceB.operations, [])
  assert.deepEqual(await fixture.call(route, merge), { ok: true, value: { accepted: true, alreadySent: true } })
  assert.deepEqual(ops(target), ['select', 'inject', 'send'])
})

test('refuses a forged self-link, invalid anchor, or used merge target before selecting a model', async () => {
  const target = agent('target')
  const source = agent('source')
  source.append('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'q' }] })
  source.append('assistant/message', { message: { content: [{ type: 'text', text: 'a' }] } })
  source.append('assistant/message', { message: { content: [{ type: 'text', text: 'b' }] } })
  source.events.forEach(event => { event.surfaceOp = 'append' })
  const fixture = host({ agents: [target, source] })
  const run = mergeSources => fixture.call(route, { request: { ...draft, ...selection, mergeSources } })
  assert.equal(code(await run([{ sessionId: 'target', atSeq: 1 }, { sessionId: 'source', atSeq: 2 }])), 'synapse/merge-not-ready')
  assert.equal(code(await run([{ sessionId: 'source', atSeq: 0 }, { sessionId: 'source', atSeq: 2 }])), 'synapse/merge-not-ready')
  target.append('turn/start', { turn: 1 })
  assert.equal(code(await run([{ sessionId: 'source', atSeq: 1 }, { sessionId: 'source', atSeq: 2 }])), 'synapse/merge-not-ready')
  assert.deepEqual(ops(target), [])
})

function addTurn(source, question = `question ${source.id}`, answer = `answer ${source.id}`) {
  source.append('user/message', { id: randomUUID(), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: question }] })
  source.events.at(-1).surfaceOp = 'append'
  source.append('assistant/message', { message: { id: randomUUID(), role: 'assistant', content: [{ type: 'text', text: answer }] } })
  source.events.at(-1).surfaceOp = 'append'
  return { sessionId: source.id, atSeq: source.events.at(-1).seq }
}

function interruptionFixture(target, sourceA, sourceB) {
  let fail = true
  const followup = target.followup
  target.followup = message => {
    if (fail) { fail = false; throw new Error('interrupted after durable injection') }
    return followup(message)
  }
  return host({ agents: [target, sourceA, sourceB] })
}

test('failed admission rolls back only this recall and a retry can reinsert it', async () => {
  const target = agent('target')
  const sourceA = agent('source-a')
  const sourceB = agent('source-b')
  const pair = [addTurn(sourceA), addTurn(sourceB)]
  const unrelated = { id: 'unrelated', role: 'user', source: { kind: 'runtime' } }
  target.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [unrelated] })
  target.inbox.nextStep.push(unrelated)
  const fixture = interruptionFixture(target, sourceA, sourceB)
  const run = () => fixture.call(route, { request: { ...draft, mergeSources: pair } })
  assert.equal(code(await run()), 'gateway/internal')
  assert.deepEqual(ops(target), ['inject', 'remove'])
  assert.deepEqual(target.inbox.nextStep, [unrelated])
  assert.deepEqual(await run(), { ok: true, value: { accepted: true } })
  assert.deepEqual(ops(target), ['inject', 'remove', 'inject', 'send'])
  assert.equal(target.inbox.nextStep.length, 2)
})

test('a followup error after durable admission does not remove the accepted recollection', async () => {
  const target = agent('target')
  const sourceA = agent('source-a')
  const sourceB = agent('source-b')
  const pair = [addTurn(sourceA), addTurn(sourceB)]
  const followup = target.followup
  target.followup = message => { followup(message); throw new Error('after commit') }
  const fixture = host({ agents: [target, sourceA, sourceB] })
  assert.deepEqual(await fixture.call(route, { request: { ...draft, mergeSources: pair } }), { ok: true, value: { accepted: true, alreadySent: true } })
  assert.deepEqual(ops(target), ['inject', 'send'])
  assert.equal(target.inbox.nextStep.length, 1)
})

test('interrupted merge retry validates the saved pair and reuses the persisted injection without rereading sources', async () => {
  const target = agent('target')
  const sourceA = agent('source-a')
  const sourceB = agent('source-b')
  const pair = [addTurn(sourceA), addTurn(sourceB)]
  const newer = addTurn(sourceB, 'future question', 'future answer')
  // Simulate a process interruption between native writes, before compensation.
  const saved = mergeContextMessage(draft.requestId, 'persisted original', target.id, pair)
  target.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [saved] })
  target.inbox.nextStep.push(saved)
  const fixture = host({ agents: [target, sourceA, sourceB] })
  const run = mergeSources => fixture.call(route, { request: { ...draft, mergeSources } })
  assert.equal(code(await run([pair[0], newer])), 'synapse/merge-not-ready')
  fixture.live.delete(sourceA.id)
  fixture.live.delete(sourceB.id)
  assert.deepEqual(await run(pair), { ok: true, value: { accepted: true } })
  assert.deepEqual(ops(target), ['send'])
  assert.deepEqual(target.inbox.nextStep, [saved])
  assert.deepEqual(await run(pair), { ok: true, value: { accepted: true, alreadySent: true } })
})

test('a beta interrupted injection can retry unchanged but never claims invented provenance', async () => {
  const target = agent('target')
  const digest = createHash('sha256').update(`dsh-synapse:merge:${draft.requestId}`).digest('hex')
  const id = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`
  const saved = { id, role: 'user', source: { kind: 'synapse-merge', form: 'recall' }, content: [{ type: 'text', text: 'original beta context' }] }
  target.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [saved] })
  target.inbox.nextStep.push(saved)
  const fixture = host({ agents: [target] })
  const mergeSources = [{ sessionId: 'unreadable-a', atSeq: 1 }, { sessionId: 'unreadable-b', atSeq: 1 }]
  assert.deepEqual(await fixture.call(route, { request: { ...draft, mergeSources } }), { ok: true, value: { accepted: true } })
  assert.equal(mergeSourcesFromEvent(target.events[0], 'target'), null)
  assert.deepEqual(ops(target), ['send'])
})

test('recursive sources respect Host archive/subagent policy and report missing dependencies without leaking paths', async () => {
  const target = agent('target')
  const linked = agent('linked')
  const usable = agent('usable')
  const dependency = agent('dependency')
  const leaf = addTurn(usable)
  const priorPair = [addTurn(dependency), leaf]
  const message = mergeContextMessage('draft-linked', 'opaque old wrapper', linked.id, priorPair)
  linked.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [message] })
  linked.append('user/message', message)
  linked.events.at(-1).surfaceOp = 'append'
  const mergeSources = [addTurn(linked), leaf]
  for (const [fixture, expected] of [
    [host({ agents: [target, linked, usable, dependency], archived: [dependency.id] }), 'session/archived'],
    [host({ agents: [target, linked, usable, dependency] }), 'session/agent-busy'],
    [host({ agents: [target, linked, usable], observe(id, _options, live) {
      if (id === dependency.id) throw new Error('unreadable C:\\private\\profile')
      return leaseFor(live.get(id))
    } }), 'synapse/merge-not-ready'],
  ]) {
    dependency.session.header.origin = 'subagent'
    const result = await fixture.call(route, { request: { ...draft, mergeSources } })
    assert.equal(code(result), expected)
    assert.doesNotMatch(result.error.message, /private|profile/)
    assert.deepEqual(fixture.logs, [])
    assert.deepEqual(target.operations, [])
  }
})

test('hides unexpected Host errors from the caller', async () => {
  const trouble = new Error('a private host path')
  const fixture = host({ async observe() { throw trouble } })
  const result = await fixture.call(route, forkRequest)
  assert.equal(code(result), 'gateway/internal')
  assert.doesNotMatch(result.error.message, /private host path/)
  assert.deepEqual(fixture.logs, [trouble])
})
