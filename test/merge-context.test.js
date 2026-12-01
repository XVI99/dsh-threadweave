import assert from 'node:assert/strict'
import test from 'node:test'
import { buildMergeText, mergeContextMessage, MergeContextError } from '../merge-context.js'

const blocks = (...text) => text.map(text => ({ type: 'text', text }))
const user = (seq, text, kind = 'user', surfaceOp = 'append') => ({ seq, type: 'user/message', surfaceOp, data: { source: { kind }, content: blocks(text) } })
const assistant = (seq, ...content) => ({ seq, type: 'assistant/message', surfaceOp: 'append', data: { message: { content } } })

const sources = [
  { atSeq: 2, events: [user(0, '左侧起点'), user(1, '内部说明', 'runtime-context'), assistant(2, ...blocks('左侧回答\n下一行')), user(3, '绝不复制左侧未来'), assistant(4, ...blocks('左侧后续'))] },
  { atSeq: 3, events: [user(0, '右侧起点'), user(1, '模型表面替换', 'user', 'replace'), { seq: 2, type: 'tool/result', data: { result: '工具内容不会带入' } }, assistant(3, ...blocks('右侧回答'), { type: 'image', filename: 'private-image-title.png', data: 'secret-binary' }, { type: 'file', path: 'C:/private/attachment.txt', name: 'private-file-title' })] },
]

test('includes exact visible texts from both bounded sources; excludes the future and internal context', () => {
  const text = buildMergeText(sources)
  assert.match(text, /对话 A 开始/)
  assert.match(text, /对话 B 开始/)
  const rows = text.split('\n').filter(row => row.startsWith('{')).map(JSON.parse)
  assert.deepEqual(rows, [
    { role: 'user', content: '左侧起点' },
    { role: 'assistant', content: '左侧回答\n下一行' },
    { role: 'user', content: '右侧起点' },
    { role: 'assistant', content: '右侧回答\n[原对话图片；未复制内容]\n[原对话附件；未复制内容]' },
  ])
  assert.doesNotMatch(text, /未来|内部说明|工具内容|模型表面替换|secret-binary|private-image-title|C:\/private|private-file-title/)
})

test('rejects wrong boundaries or oversized context instead of silently dropping a source', () => {
  assert.throws(() => buildMergeText([{ ...sources[0], atSeq: 3 }, sources[1]]), /无法找到/)
  assert.throws(() => buildMergeText(sources, 40), MergeContextError)
  assert.throws(() => buildMergeText([{ events: [assistant(0, ...blocks('没有原问题'))], atSeq: 0 }, sources[1]]), /缺少/)
})

test('uses one stable native-shaped recall message per draft identity', () => {
  const first = mergeContextMessage('draft-x', '来自双方')
  assert.match(first.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(first.id, mergeContextMessage('draft-x', '来自双方').id)
  assert.notEqual(first.id, mergeContextMessage('draft-y', '来自双方').id)
  assert.equal(first.role, 'user')
  assert.deepEqual(first.source, { kind: 'synapse-merge', form: 'recall' })
  assert.deepEqual(first.content, [{ type: 'text', text: '来自双方' }])
  assert.ok(Object.isFrozen(first) && Object.isFrozen(first.content))
})
