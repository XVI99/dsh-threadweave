import assert from 'node:assert/strict'
import test from 'node:test'
import {
  registerSessionTranscript, TRANSCRIPT_LIMITS, TRANSCRIPT_PATH, transcriptContent, transcriptPage, transcriptPageBackward,
} from '../session-bodies.js'

const text = text => ({ type: 'text', text })
const human = (value, kind = 'user', surfaceOp = 'append') => ({ type: 'user/message', surfaceOp, data: { source: { kind }, content: typeof value === 'string' ? [text(value)] : value } })
const assistant = (value, surfaceOp = 'append') => ({ type: 'assistant/message', surfaceOp, data: { message: { content: typeof value === 'string' ? [text(value)] : value } } })
const observation = (events, seed = 0) => ({ header: { id: 'fork' }, cursor: events.length - 1, inheritedEventCount: seed,
  events: events.map((event, seq) => ({ ...event, seq, time: seq * 1000 })) })
const allPages = (obs, through = obs.cursor) => {
  const rows = []
  let cursor, response
  do {
    response = transcriptPage(obs, cursor, through)
    assert.ok(Buffer.byteLength(JSON.stringify(response)) <= TRANSCRIPT_LIMITS.pageBytes)
    rows.push(...response.parts)
    const next = response.next?.split(':').map(Number)
    assert.notDeepEqual(next ?? null, cursor)
    cursor = next
  } while (cursor !== undefined)
  return rows
}
const parseCursor = token => token.split(':').map(Number)
const allBackwardPages = (obs, through = obs.cursor, cursor) => {
  const pages = []
  do {
    const page = transcriptPageBackward(obs, cursor, through)
    assert.equal(page.through, through)
    assert.ok(page.parts.length <= TRANSCRIPT_LIMITS.parts)
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= TRANSCRIPT_LIMITS.pageBytes)
    pages.push(page.parts)
    if (page.prev === null) break
    const previous = parseCursor(page.prev)
    const boundary = cursor ?? [through + 1, 0, 0]
    const firstDifference = previous.findIndex((n, i) => n !== boundary[i])
    assert.ok(firstDifference >= 0 && previous[firstDifference] < boundary[firstDifference], 'reverse cursor must advance')
    cursor = previous
  } while (true)
  return pages.reverse().flat()
}

test('reads the fork’s exact inherited and later visible append-origin messages in chronological order', () => {
  const obs = observation([
    { type: 'system/message', surfaceOp: 'append', data: { message: { content: [text('system-secret')] } } },
    human('parent question'), assistant('parent answer'),
    human('model-only instructions', 'agent-instructions'), human('duplicate former question', 'user', { op: 'replace' }),
    assistant('model-only answer replacement', { op: 'replace' }),
    { type: 'session/end-seed' },
    human('selected question'), assistant([text('selected answer'), { type: 'reasoning', text: 'private reasoning' }, { type: 'tool-call', arguments: 'tool payload' }]),
    human([{ type: 'file', attachment: { path: 'internal path' } }, text('later question')]), assistant('later answer'),
    { type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'AUTH', message: 'provider secret' } } } },
  ], 6)
  obs.events[8].time = Infinity
  const rows = allPages(obs)
  assert.deepEqual(allBackwardPages(obs), rows)
  assert.equal(rows.find(row => row.seq === 1).at, 1000)
  assert.equal(rows.find(row => row.seq === 8).at, null)
  assert.deepEqual(rows.map(row => [row.seq, row.kind, row.inherited, row.text ?? row.attachment]), [
    [1, 'user', true, 'parent question'], [2, 'assistant', true, 'parent answer'],
    [7, 'user', false, 'selected question'], [8, 'assistant', false, 'selected answer'],
    [9, 'user', false, 'file'], [9, 'user', false, 'later question'], [10, 'assistant', false, 'later answer'],
    [11, 'error', false, '本轮执行失败'],
  ])
  assert.equal(transcriptContent({ ...human('unmarked'), surfaceOp: undefined }), null)
  assert.equal(transcriptContent(human([], 'retry')), null)
})

test('chronological cursor pages skip hidden events and preserve every byte of a long visible block', () => {
  const value = '\t\u0001🪐中文\\"\r\n'.repeat(45000) + 'last line  '
  const sparse = Array(TRANSCRIPT_LIMITS.work + 8).fill({ type: 'provider/metadata' })
  const obs = observation([human('开头'), ...sparse, assistant([text('before'), text(value), text('after')]), human('结尾')])
  const first = transcriptPage(obs)
  assert.equal(first.parts.length, 1)
  assert.equal(first.next, `${TRANSCRIPT_LIMITS.work}:0:0`)
  const rows = allPages(obs)
  assert.equal(rows.at(0).text, '开头')
  assert.equal(rows.at(-1).text, '结尾')
  assert.equal(rows.at(-2).text, 'after')
  const longParts = rows.filter(row => row.verbatim)
  assert.ok(longParts.length > TRANSCRIPT_LIMITS.parts)
  assert.equal(longParts.map(part => part.text).join(''), value)
  assert.equal(longParts[0].continued, undefined)
  assert.ok(longParts.slice(1).every(part => part.continued === true && !/^[\uDC00-\uDFFF]/.test(part.text)))
})

test('holds the starting cut through paging; a later tail can be read separately', () => {
  const initial = observation(Array.from({ length: 45 }, (_, i) => human(String(i))))
  const first = transcriptPage(initial)
  assert.equal(first.next, '32:0:0')
  const appended = observation([...initial.events, assistant('new durable answer')])
  const rest = transcriptPage(appended, first.next.split(':').map(Number), first.through)
  assert.equal(rest.parts.at(-1).text, '44')
  assert.equal(rest.next, null)
  const tail = transcriptPage(appended, [rest.through + 1, 0, 0])
  assert.deepEqual(tail.parts.map(row => row.text), ['new durable answer'])
  assert.equal(transcriptPage(initial, [200, 0, 0]), null)
})

test('latest-first pages use the pinned durable cut, returning ascending rows and an exclusive prev', () => {
  const initial = observation(Array.from({ length: 45 }, (_, i) => human(String(i))))
  const first = transcriptPageBackward(initial)
  assert.deepEqual(Object.keys(first), ['parts', 'through', 'prev'])
  assert.equal(first.through, 44)
  assert.equal(first.prev, '13:0:0')
  assert.deepEqual(first.parts.map(row => row.seq), Array.from({ length: 32 }, (_, i) => i + 13))
  const appended = observation([...initial.events, assistant('new durable answer')])
  assert.deepEqual(transcriptPageBackward(appended, undefined, first.through), first)
  assert.deepEqual(transcriptPageBackward(appended, [45, 0, 0], first.through), first)
  const earlier = transcriptPageBackward(appended, parseCursor(first.prev), first.through)
  assert.equal(earlier.prev, null)
  assert.deepEqual([...earlier.parts, ...first.parts], allPages(initial))
  assert.equal(transcriptPageBackward(appended).parts.at(-1).text, 'new durable answer')
  assert.equal(transcriptPageBackward(initial, undefined, 45), null)
  assert.equal(transcriptPageBackward(appended, [46, 0, 0], first.through), null)
  assert.equal(transcriptPageBackward(appended, [45, 1, 0], first.through), null)
  assert.deepEqual(transcriptPageBackward(appended, undefined, -1), { parts: [], through: -1, prev: null })
  assert.deepEqual(transcriptPageBackward(observation([])), { parts: [], through: -1, prev: null })
})

test('backward cursor positions distinguish event boundaries, block boundaries, and UTF-16 text offsets', () => {
  const obs = observation([human('older'), assistant([
    text('before'), { type: 'image' }, text('🪐x'), { type: 'reasoning', text: 'hidden' }, text('after'),
  ]), human('newer')])
  const read = cursor => transcriptPageBackward(obs, cursor)
  assert.deepEqual(read([0, 0, 0]).parts, [])
  assert.deepEqual(read([1, 0, 0]).parts.map(row => row.text), ['older'])
  assert.deepEqual(read([1, 2, 0]).parts.map(row => row.text ?? row.attachment), ['older', 'before', 'image'])
  const prefix = read([1, 2, 2])
  assert.deepEqual(prefix.parts.at(-1), { seq: 1, kind: 'assistant', at: 1000, inherited: false, text: '🪐', verbatim: true })
  assert.equal(prefix.prev, null)
  assert.deepEqual(read([1, 2, 3]), read([1, 3, 0]))
  assert.equal(read([1, 3, 0]).parts.at(-1).verbatim, undefined)
  assert.deepEqual(read([1, 5, 0]), read([2, 0, 0]))
  for (const invalid of [[1, 2, 1], [1, 2, 4], [1, 1, 1], [1, 3, 1], [1, 6, 0], [3, 0, 1]]) assert.equal(read(invalid), null)
})

test('reverse text chunks are exact suffixes, and prepending bounded pages reconstructs the original text', () => {
  const value = '\u0000\b\t\u0001🪐中文\\"\r\n\fée\u0301\u2028'.repeat(30000) + 'last line  '
  const obs = observation([human('oldest'), assistant([text('before'), { type: 'image' }, text(value), text('after'), { type: 'file' }]), human('latest')], 2)
  const first = transcriptPageBackward(obs)
  assert.ok(first.parts.length < TRANSCRIPT_LIMITS.parts, 'byte budget rather than row count ends the first page')
  assert.deepEqual(first.parts.slice(-3).map(row => row.text ?? row.attachment), ['after', 'file', 'latest'])
  const cursor = parseCursor(first.prev)
  assert.deepEqual(cursor.slice(0, 2), [1, 2])
  assert.ok(cursor[2] > 0)
  assert.equal(first.parts.filter(row => row.verbatim).map(row => row.text).join(''), value.slice(cursor[2]))
  const earlier = allBackwardPages(obs, first.through, cursor)
  assert.equal(earlier.filter(row => row.verbatim).map(row => row.text).join(''), value.slice(0, cursor[2]))
  const rows = allBackwardPages(obs)
  assert.deepEqual([...earlier, ...first.parts], rows)
  const chunks = rows.filter(row => row.verbatim)
  assert.ok(chunks.length > TRANSCRIPT_LIMITS.parts)
  assert.equal(chunks.map(part => part.text).join(''), value)
  assert.equal(chunks[0].continued, undefined)
  for (const [index, chunk] of chunks.entries()) {
    assert.ok(Buffer.byteLength(JSON.stringify(chunk.text)) <= TRANSCRIPT_LIMITS.partBytes)
    assert.doesNotMatch(chunk.text, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/)
    assert.equal(chunk.continued, index > 0 ? true : undefined)
    assert.equal(chunk.inherited, true)
  }
  assert.deepEqual(rows.filter(row => !row.verbatim).map(row => row.text ?? row.attachment), ['oldest', 'before', 'image', 'after', 'file', 'latest'])
})

test('reverse byte accounting fits a whole surrogate pair at the exact limit and preserves lone surrogates', () => {
  const suffix = '🪐' + 'x'.repeat(TRANSCRIPT_LIMITS.partBytes - 6)
  assert.equal(Buffer.byteLength(JSON.stringify(suffix)), TRANSCRIPT_LIMITS.partBytes)
  const rows = allBackwardPages(observation([assistant('P' + suffix)]))
  assert.deepEqual(rows.map(row => [row.text, row.verbatim, row.continued]), [['P', true, undefined], [suffix, true, true]])
  const lone = '\ud800a\udc00\u0007'.repeat(6000)
  const exact = allBackwardPages(observation([assistant(lone)]))
  assert.equal(exact.map(row => row.text).join(''), lone)
  assert.ok(exact.every(row => Buffer.byteLength(JSON.stringify(row.text)) <= TRANSCRIPT_LIMITS.partBytes))
  assert.equal(JSON.parse(JSON.stringify(exact)).map(row => row.text).join(''), lone)
})

test('backward scan limits work across hidden events and across blocks even when no parts are selected', () => {
  const hidden = { type: 'provider/metadata' }
  const obs = observation([human('old'), ...Array(TRANSCRIPT_LIMITS.work * 2).fill(hidden), assistant('latest')])
  const first = transcriptPageBackward(obs)
  assert.deepEqual(first.parts.map(row => row.text), ['latest'])
  assert.equal(first.prev, `${TRANSCRIPT_LIMITS.work + 2}:0:0`)
  const sparse = transcriptPageBackward(obs, parseCursor(first.prev))
  assert.deepEqual(sparse, { parts: [], through: obs.cursor, prev: '2:0:0' })
  assert.deepEqual(allBackwardPages(obs).map(row => row.text), ['old', 'latest'])

  const blocks = [text('old'), ...Array(TRANSCRIPT_LIMITS.work + 8).fill({ type: 'tool-call' }), text('latest')]
  const dense = observation([assistant(blocks)])
  const latest = transcriptPageBackward(dense)
  assert.deepEqual(latest.parts.map(row => row.text), ['latest'])
  assert.equal(latest.prev, `0:${blocks.length - TRANSCRIPT_LIMITS.work}:0`)
  assert.deepEqual(allBackwardPages(dense).map(row => row.text), ['old', 'latest'])
})

test('registers only the owner Connection GET seam and disposes each read without resuming the Session', async () => {
  let route, dispose, observations = 0, releases = 0, unregistered = false
  const obs = observation([human('parent question'), assistant('child answer')], 1)
  const ctx = {
    effect: setup => { dispose = setup() }, connection: { fetch: { register(value) { route = value; return async () => { unregistered = true } } } },
    sessionQuery: { async observeSession(id, options) {
      observations += 1
      assert.equal(id, 'fork')
      assert.equal(options.projectionMode, 'none')
      assert.equal(options.signal.aborted, false)
      return { ...obs, [Symbol.dispose]: () => releases++ }
    } },
    sessionController: { get resolveAgent() { assert.fail('must not resume a Session') } },
    logger: { warn: assert.fail },
  }
  registerSessionTranscript(ctx)
  assert.equal(route.path, TRANSCRIPT_PATH)
  assert.deepEqual(route.methods, ['GET'])
  assert.equal(route.requestBody, 'buffered')
  const read = query => route.fetch(new Request(`http://localhost${TRANSCRIPT_PATH}?${query}`))
  for (const query of ['sessionId=../parent', 'sessionId=fork&cursor=Infinity:0:0', 'sessionId=fork&direction=sideways',
    ...['cursor=1:2', 'cursor=-1:0:0', 'cursor=1:2:9007199254740992', 'through=-2', 'through=9007199254740992']
      .map(query => `sessionId=fork&direction=backward&${query}`)]) assert.equal((await read(query)).status, 400)
  assert.equal(observations, 0)
  const response = await read('sessionId=fork')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  const forward = await response.json()
  assert.equal(forward.parts[0].inherited, true)
  assert.deepEqual(await (await read('sessionId=fork&direction=forward')).json(), forward)
  const backward = await read('sessionId=fork&direction=backward')
  assert.equal(backward.status, 200)
  assert.deepEqual(await backward.json(), { parts: forward.parts, through: 1, prev: null })
  const clipped = await read('sessionId=fork&direction=backward&through=1&cursor=1:0:5')
  assert.equal(clipped.status, 200)
  assert.deepEqual((await clipped.json()).parts.at(-1), { ...forward.parts[1], text: 'child', verbatim: true })
  assert.equal((await read('sessionId=fork&direction=backward&through=0&cursor=1:0:5')).status, 409)
  assert.equal((await read('sessionId=fork&direction=backward&cursor=1:0:100')).status, 409)
  assert.equal((await read('sessionId=fork&through=200')).status, 409)
  assert.equal(observations, 7)
  assert.equal(releases, observations)
  await dispose()
  assert.equal(unregistered, true)
  assert.equal((await read('sessionId=fork')).status, 408)
  assert.equal((await read('sessionId=fork&direction=backward')).status, 408)
  assert.equal(observations, 7)
})
