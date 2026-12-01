import assert from 'node:assert/strict'
import test from 'node:test'
import { ForkPreparationError, prepareFork } from '../fork-preparation.js'

const user = (id, rpcId = id) => ({ id, source: { kind: 'user', rpcId } })
const injected = id => ({ id, source: { kind: 'subagent-settled' } })
const added = (...inserted) => ({ type: 'agent/inbox/spliced', data: { inserted } })
const inheritedSeed = item => [
  { type: 'user/message', data: user('A') },
  added(item),
  { type: 'assistant/message', data: { turn: 1 } },
  { type: 'session/end-seed', data: { inherited: true } },
  { type: 'turn/end', data: { reason: { kind: 'forked' } } },
]

function fixture(nextTurn, nextStep, suffix = []) {
  const events = [...inheritedSeed(user('B')), ...suffix]
  const removed = []
  const inbox = {
    nextTurn: [...nextTurn], nextStep: [...nextStep],
    remove(id) {
      removed.push(id)
      this.nextTurn = this.nextTurn.filter(item => item.id !== id)
      this.nextStep = this.nextStep.filter(item => item.id !== id)
    },
  }
  return { events, removed, agent: { status: 'idle', inbox, session: { inheritedEventCount: 3, seq: events.length } } }
}

test('clears inherited B before D without deleting inherited history or injected context', () => {
  const parent = { nextTurn: [user('B')] }
  const retainedSystemInput = injected('context')
  const inheritedSteer = user('old-steer')
  const { agent, events, removed } = fixture(parent.nextTurn, [retainedSystemInput, inheritedSteer])
  const logged = JSON.stringify(events)
  assert.deepEqual(prepareFork(agent, events, 'D'), { ready: true })
  assert.deepEqual(removed, ['B', 'old-steer'])
  assert.deepEqual(agent.inbox.nextTurn, [])
  assert.deepEqual(agent.inbox.nextStep, [retainedSystemInput])
  assert.deepEqual(parent.nextTurn, [user('B')])
  assert.equal(JSON.stringify(events), logged)
  assert.deepEqual(prepareFork(agent, events, 'D'), { ready: true })
  assert.deepEqual(removed, ['B', 'old-steer'])
})

test('refuses to delete fresh user input or let unrelated next-turn work go before D', () => {
  for (const fresh of [user('outside'), injected('agent-message')]) {
    const { agent, events, removed } = fixture([user('B'), fresh], [], [added(fresh)])
    assert.throws(() => prepareFork(agent, events, 'D'), ForkPreparationError)
    assert.deepEqual(removed, [])
  }
  const { agent, events, removed } = fixture([user('B')], [user('fresh-steer')], [added(user('fresh-steer'))])
  assert.throws(() => prepareFork(agent, events, 'D'), ForkPreparationError)
  assert.deepEqual(removed, [])
})

test('refuses non-forks, stale observations, non-idle and already-started branches', () => {
  const { agent, events, removed } = fixture([user('B')], [])
  agent.session.inheritedEventCount = 0
  assert.throws(() => prepareFork(agent, events, 'D'), /继承边界/)
  agent.session.inheritedEventCount = 3
  agent.session.seq++
  assert.throws(() => prepareFork(agent, events, 'D'), /状态在检查时发生变化/)
  events.push({ type: 'turn/start', data: { turn: 2 } })
  assert.throws(() => prepareFork(agent, events, 'D'), /已开始运行/)
  events.pop()
  agent.session.seq--
  agent.status = 'running'
  assert.throws(() => prepareFork(agent, events, 'D'), /已开始运行/)
  assert.deepEqual(removed, [])
})

test('reconciles the same accepted D on retry, but cannot mutate in read-only mode', () => {
  const D = user('message-D', 'request-D')
  const { agent, events, removed } = fixture([user('B')], [], [added(D), { type: 'turn/start', data: { turn: 2 } }])
  agent.status = 'running'
  assert.deepEqual(prepareFork(agent, events, 'request-D', { readOnly: true }), { ready: true, alreadySent: true })
  agent.status = 'idle'
  assert.throws(() => prepareFork(agent, events, 'request-E', { readOnly: true }), ForkPreparationError)
  assert.deepEqual(removed, [])
})
