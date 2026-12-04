import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { buildMergeText, mergeContextMessage, MergeContextError, mergeSourcesFromEvent } from '../merge-context.js'

const blocks = (...text) => text.map(text => ({ type: 'text', text }))
const user = (seq, text, kind = 'user', surfaceOp = 'append') => ({ seq, time: seq + 100, type: 'user/message', surfaceOp,
  data: { id: randomUUID(), role: 'user', source: { kind }, content: blocks(text) } })
const assistant = (seq, ...content) => ({ seq, time: seq + 100, type: 'assistant/message', surfaceOp: 'append',
  data: { message: { id: randomUUID(), role: 'assistant', content } } })
const injected = (seq, message) => ({ seq, time: seq + 100, type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, inserted: [message] } })
const consumed = (seq, data) => ({ seq, time: seq + 100, type: 'user/message', surfaceOp: 'append', data })
const snapshot = (id, events, inheritedEventCount = 0) => ({ header: { id, isSeeded: inheritedEventCount > 0 }, events, inheritedEventCount })
const chat = (id, prompt, answer) => snapshot(id, [user(0, prompt), assistant(1, ...blocks(answer))])
const point = (sessionId, atSeq = 1) => ({ sessionId, atSeq })
const rows = text => text.split('\n').filter(row => row.startsWith('{')).map(JSON.parse)
const contents = text => rows(text).map(({ content }) => content)
const logs = (...snapshots) => id => snapshots.find(value => value.header.id === id)

const left = snapshot('left', [user(0, '左侧起点'), user(1, '内部说明', 'runtime-context'), assistant(2, ...blocks('左侧回答\n下一行')),
  user(3, '绝不复制左侧未来'), assistant(4, ...blocks('左侧后续'))])
const right = snapshot('right', [user(0, '右侧起点'), user(1, '模型表面替换', 'user', 'replace'),
  { seq: 2, time: 102, type: 'tool/result', data: { result: '工具内容不会带入' } }, assistant(3, ...blocks('右侧回答'),
    { type: 'image', filename: 'private-image-title.png', data: 'secret-binary' }, { type: 'file', path: 'C:/private/attachment.txt', name: 'private-file-title' })])
const pair = [point('left', 2), point('right', 3)]

function merged(id, sources) {
  const message = mergeContextMessage(`draft-${id}`, `old expanded wrapper ${id}`, id, sources)
  return snapshot(id, [injected(0, message), consumed(1, message), user(2, `question ${id}`), assistant(3, ...blocks(`answer ${id}`))])
}

function forked(id, base, atSeq, question, answer) {
  // rc.5 buildForkSeed copies the exact inclusive prefix. The marker (and,
  // when present, synthetic closers) are child-owned; no parentSession field.
  const cut = atSeq + 1
  return snapshot(id, [...structuredClone(base.events.slice(0, cut)),
    { seq: cut, type: 'session/end-seed', time: base.events[atSeq].time, data: { inherited: true } },
    user(cut + 1, question), assistant(cut + 2, ...blocks(answer))], cut)
}

test('includes exact visible texts from both bounded sources; excludes the future and internal context', async () => {
  const text = await buildMergeText(pair, logs(left, right))
  assert.match(text, /\[来源 A\]/)
  assert.match(text, /\[来源 B\]/)
  assert.deepEqual(rows(text), [
    { role: 'user', content: '左侧起点' },
    { role: 'assistant', content: '左侧回答\n下一行' },
    { role: 'user', content: '右侧起点' },
    { role: 'assistant', content: '右侧回答\n[原对话图片；未复制内容]\n[原对话附件；未复制内容]' },
  ])
  assert.doesNotMatch(text, /未来|内部说明|工具内容|模型表面替换|secret-binary|private-image-title|C:\/private|private-file-title/)
})

test('rejects wrong boundaries, oversized context, excess traversal and missing source content', async () => {
  await assert.rejects(buildMergeText([point('left', 3), pair[1]], logs(left, right)), /无法找到/)
  await assert.rejects(buildMergeText(pair, logs(left, right), { bytes: 40 }), MergeContextError)
  await assert.rejects(buildMergeText(pair, logs(left, right), { events: 3 }), /上限/)
  await assert.rejects(buildMergeText(pair, () => assert.fail('oversized prefix should not be loaded'), { events: 2 }), /上限/)
  const empty = snapshot('empty', [assistant(0, ...blocks('没有原问题'))])
  await assert.rejects(buildMergeText([point('empty', 0), pair[1]], logs(empty, right)), /缺少/)
})

test('uses stable target-scoped recall identity and exposes only Host-written injection provenance', () => {
  const first = mergeContextMessage('draft-x', '来自双方', 'target', pair)
  assert.match(first.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(first.id, mergeContextMessage('draft-x', '来自双方', 'target', pair).id)
  assert.notEqual(first.id, mergeContextMessage('draft-y', '来自双方', 'target', pair).id)
  assert.notEqual(first.id, mergeContextMessage('draft-x', '来自双方', 'other-target', pair).id)
  assert.equal(first.role, 'user')
  assert.deepEqual(first.content, [{ type: 'text', text: '来自双方' }])
  assert.ok(Object.isFrozen(first) && Object.isFrozen(first.source.provenance.sources[0]))
  const durable = JSON.parse(JSON.stringify(injected(0, first)))
  assert.deepEqual(mergeSourcesFromEvent(durable, 'target'), pair)
  assert.equal(mergeSourcesFromEvent(durable, 'native-fork-child'), null)
  assert.equal(mergeSourcesFromEvent(consumed(2, first), 'target'), null)
  durable.data.inserted[0].source.provenance.sources[0].atSeq = -1
  assert.equal(mergeSourcesFromEvent(durable, 'target'), null)
})

test('two actual-shaped fork prefixes dedup their shared originals, not equal independent text', async () => {
  const base = chat('base', 'common question', 'common answer')
  const a = forked('fork-a', base, 1, 'identical new question', 'answer from a')
  const b = forked('fork-b', base, 1, 'identical new question', 'answer from b')
  const text = await buildMergeText([point('fork-a', 4), point('fork-b', 4)], logs(a, b))
  assert.deepEqual(contents(text), ['common question', 'common answer', 'identical new question', 'answer from a', 'identical new question', 'answer from b'])
  assert.deepEqual(contents(await buildMergeText([point('base'), point('fork-b', 4)], logs(base, b))),
    ['common question', 'common answer', 'identical new question', 'answer from b'])
  const anotherOwner = snapshot('independent-import', structuredClone(base.events))
  assert.deepEqual(contents(await buildMergeText([point('base'), point('independent-import')], logs(base, anotherOwner))),
    ['common question', 'common answer', 'common question', 'common answer'])
})

test('diamond recursion emits originals once, including fork-inherited provenance and recursive time cutoffs', async () => {
  const root = chat('root', 'old common question', 'old common answer')
  root.events.push(user(2, 'future root question'), assistant(3, ...blocks('future root answer')))
  const b = chat('b', 'b-q', 'b-a')
  const c = chat('c', 'c-q', 'c-a')
  const ab = merged('ab', [point('root'), point('b')])
  const ac = merged('ac', [point('root'), point('c')])
  const abChild = forked('ab-child', ab, 3, 'ab-child-q', 'ab-child-a')
  const reads = []
  const read = id => { reads.push(id); return logs(root, b, c, abChild, ac)(id) }
  const result = await buildMergeText([point('ab-child', 6), point('ac', 3)], read)
  assert.deepEqual(contents(result), ['old common question', 'old common answer', 'b-q', 'b-a', 'question ab', 'answer ab',
    'ab-child-q', 'ab-child-a', 'c-q', 'c-a', 'question ac', 'answer ac'])
  assert.doesNotMatch(result, /old expanded wrapper|future root/)
  assert.deepEqual(reads, ['ab-child', 'root', 'b', 'ac', 'c'])
  assert.match(result, /\[来源 A › A\]/)
  assert.match(result, /\[来源 B › B\]/)
})

test('including two times from one session reuses its saved prefix and keeps the later selected records', async () => {
  let called = 0
  const result = await buildMergeText([point('left', 2), point('left', 4)], () => { called++; return left })
  assert.equal(called, 1)
  assert.deepEqual(contents(result), ['左侧起点', '左侧回答\n下一行', '绝不复制左侧未来', '左侧后续'])
})

test('beta.2/beta.3 recalls stay opaque while unconsumed injections and unverifiable current links are not expanded', async () => {
  const beta = { role: 'user', id: randomUUID(), source: { kind: 'synapse-merge', form: 'recall' },
    content: blocks('[对话 A 开始]\n{"role":"user","content":"保存的内容"}\n[对话 A 结束]') }
  const legacy = snapshot('legacy', [injected(0, beta), consumed(1, beta), user(2, 'beta-q'), assistant(3, ...blocks('beta-a'))])
  const other = chat('other', 'other-q', 'other-a')
  const result = await buildMergeText([point('legacy', 3), point('other')], logs(legacy, other))
  assert.deepEqual(rows(result)[0], { role: 'context', content: beta.content[0].text })
  assert.equal(mergeSourcesFromEvent(legacy.events[0], 'legacy'), null)

  const missing = merged('missing', [point('gone'), point('other')])
  await assert.rejects(buildMergeText([point('missing', 3), point('other')], logs(missing, other)), /无法读取关联来源 gone/)
  const unconsumed = snapshot('unconsumed', [injected(0, mergeContextMessage('ignored', 'unconsumed text', 'unconsumed', [point('gone'), point('other')])),
    user(1, 'not derived'), assistant(2, ...blocks('not derived answer'))])
  assert.doesNotMatch(await buildMergeText([point('unconsumed', 2), point('other')], logs(unconsumed, other)), /unconsumed text/)
  missing.events[0] = { seq: 0, time: 100, type: 'turn/start', data: { turn: 1 } }
  await assert.rejects(buildMergeText([point('missing', 3), point('other')], logs(missing, other)), /无法验证/)
})

test('bounds recursive graphs and rejects cycles rather than treating them as shared history', async () => {
  const other = chat('other', 'other-q', 'other-a')
  const a = merged('a', [point('b', 3), point('other')])
  const b = merged('b', [point('a', 3), point('other')])
  const read = logs(a, b, other)
  await assert.rejects(buildMergeText([point('a', 3), point('other')], read), /循环/)
  await assert.rejects(buildMergeText([point('a', 3), point('other')], read, { depth: 0 }), /上限/)
})
