import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { constants, createZstdDecompress, zstdDecompress, zstdDecompressSync } from 'node:zlib'
import { promisify } from 'node:util'

const KiB = 1024
export const BODY_LIMITS = Object.freeze({
  pageMessages: 20, selectors: 40, responseBytes: 512 * KiB,
  messageBytes: 128 * KiB, textBytes: 64 * KiB, toolFieldBytes: 8 * KiB,
  processBytes: 64 * KiB, processEntries: 12,
})
export const LOG_LIMITS = Object.freeze({
  compressedBytes: 8 * KiB * KiB, decodedBytes: 32 * KiB * KiB,
  frameBytes: 8 * KiB * KiB, lineBytes: 2 * KiB * KiB,
  cacheBytes: 8 * KiB * KiB, cacheEntries: 4, concurrency: 2, pendingReads: 16,
})
const TRUNCATED_SUFFIX = '\n——…（内容过长，其余请在 DSH 中查看）'
const jsonBytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8')
// V8 slices/ropes can keep the original large JSON line alive. Retained text
// must own a small backing allocation, even when it looks like a short preview.
const ownString = value => Buffer.from(value, 'utf8').toString('utf8')

export class LogLimitError extends Error {
  constructor(kind) { super(`会话日志超出读取上限（${kind}），请在 DSH 中查看全文`); this.name = 'LogLimitError' }
}

/** Cap serialized UTF-8 too: control characters can cost six JSON bytes each. */
function boundedString(value, bytes, alreadyTruncated = false) {
  if (typeof value !== 'string') return { text: '', truncated: alreadyTruncated }
  let end = Math.min(value.length, bytes)
  const prefix = value.slice(0, end)
  if (!alreadyTruncated && end === value.length && jsonBytes(prefix) <= bytes) return { text: ownString(prefix), truncated: false }
  const budget = Math.max(2, bytes - jsonBytes(TRUNCATED_SUFFIX))
  let low = 0
  let high = end
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (jsonBytes(value.slice(0, mid)) <= budget) low = mid
    else high = mid - 1
  }
  end = low
  if (end > 0 && /[\uD800-\uDBFF]/.test(value[end - 1])) end -= 1
  return { text: ownString(value.slice(0, end).trimEnd() + TRUNCATED_SUFFIX), truncated: true }
}

/** Walk nested tool results without recursion or building a full-size join. */
function boundedContent(content, bytes, textOnly = false) {
  const parts = []
  let chars = 0
  let visited = 0
  let truncated = false
  const append = value => {
    if (typeof value !== 'string' || value === '') return
    const room = bytes - chars
    if (room <= 0) { truncated = true; return }
    const part = value.slice(0, room)
    parts.push(part)
    chars += part.length + 1
    if (part.length < value.length) truncated = true
  }
  const stack = Array.isArray(content) ? [{ array: content, index: 0 }] : []
  while (stack.length > 0) {
    const frame = stack.at(-1)
    if (frame.index >= frame.array.length) { stack.pop(); continue }
    if (chars >= bytes || ++visited > 2048) { truncated = true; break }
    const block = frame.array[frame.index++]
    if (block?.type === 'text') append(block.text)
    else if (!textOnly && block?.type === 'tool-call') { append(block.name); append(block.arguments) }
    else if (!textOnly && block?.type === 'tool-result' && Array.isArray(block.content)) {
      if (stack.length >= 32) truncated = true
      else stack.push({ array: block.content, index: 0 })
    }
  }
  return boundedString(parts.join('\n').trim(), bytes, truncated)
}

function boundedError(value, bytes) {
  if (typeof value === 'string') return boundedString(value, bytes)
  if (value === null || typeof value !== 'object') return { text: '', truncated: false }
  const fields = [value.name, value.code, value.message].filter(field => typeof field === 'string' && field !== '')
  return boundedString(fields.map(field => field.slice(0, bytes)).join(': '), bytes, fields.some(field => field.length > bytes))
}

function bodyOf(event) {
  if (typeof event?.synapseBody === 'string') return { text: event.synapseBody, truncated: event.synapseTruncated === true }
  switch (event?.type) {
    case 'user/message': return boundedContent(event.data?.content, BODY_LIMITS.textBytes, true)
    case 'assistant/message': return boundedContent(event.data?.message?.content, BODY_LIMITS.textBytes, true)
    case 'todo/write': {
      const todos = event.data?.todos
      if (!Array.isArray(todos)) return { text: '', truncated: false }
      let text = ''
      let count = 0
      while (count < todos.length && count < 2048 && text.length < BODY_LIMITS.textBytes) {
        const todo = todos[count++]
        text += `[${String(todo?.status ?? '').slice(0, 40)}] ${String(todo?.content ?? '').slice(0, BODY_LIMITS.textBytes - text.length)}\n`
      }
      return boundedString(text.trim(), BODY_LIMITS.textBytes, count < todos.length || text.length >= BODY_LIMITS.textBytes)
    }
    case 'turn/end':
      if (event.data?.reason?.kind !== 'error') return { text: '本轮已取消', truncated: false }
      return boundedError(event.data.reason.error ?? '本轮执行失败', BODY_LIMITS.textBytes)
    default: return boundedError(event?.data?.error ?? event?.data?.reason ?? event?.data, BODY_LIMITS.textBytes)
  }
}

/** Only metadata the UI uses is copied; arbitrary/deep payloads never leak. */
function processEntry(entry, record) {
  const result = {
    callId: boundedString(String(entry.callId ?? ''), 512).text,
    name: boundedString(entry.name ?? '', 512).text,
    status: ['pending', 'done', 'failed'].includes(entry.status) ? entry.status : undefined,
  }
  let truncated = record?.truncated === true
  for (const field of ['arguments', 'result', 'error']) {
    const value = record && Object.hasOwn(record, field) ? record[field] : entry[field]
    const capped = field === 'error' ? boundedError(value, BODY_LIMITS.toolFieldBytes) : boundedString(value, BODY_LIMITS.toolFieldBytes)
    result[field] = capped.text || null
    truncated ||= capped.truncated
  }
  if (truncated) result.truncated = true
  return result
}

export function bodySelection(messages) {
  const seqs = new Set(messages.map(message => message.sourceSeq).filter(Number.isSafeInteger))
  const callIds = new Set()
  for (const message of messages) {
    for (const entry of (Array.isArray(message.process) ? message.process : []).slice(0, BODY_LIMITS.processEntries)) callIds.add(String(entry.callId ?? ''))
  }
  return { seqs, callIds }
}

function toolId(event) {
  return String(event.type === 'tool/call' ? event.data?.callId ?? '' : event.data?.message?.source?.callId ?? '')
}

function toolRecord(event) {
  if (event.type === 'tool/call') {
    const value = boundedString(event.data?.arguments, BODY_LIMITS.toolFieldBytes)
    return { arguments: value.text || null, truncated: value.truncated }
  }
  const value = boundedContent(event.data?.message?.content, BODY_LIMITS.toolFieldBytes)
  const error = boundedError(event.data?.error, BODY_LIMITS.toolFieldBytes)
  return { result: value.text || null, error: error.text || null, truncated: value.truncated || error.truncated }
}

/** Compatibility helper; the HTTP caller passes only a selected page. */
export function bodiesFromEvents(thread, events, seqs) {
  const wanted = seqs === null ? null : new Set(seqs)
  const selected = (thread.messages ?? []).filter(message => wanted === null || wanted.has(message.sourceSeq))
  const selection = bodySelection(selected)
  const eventsBySeq = new Map()
  const calls = new Map()
  for (const event of events) {
    if (selection.seqs.has(event?.seq)) eventsBySeq.set(event.seq, event)
    if ((event?.type === 'tool/call' || event?.type === 'tool/result') && selection.callIds.has(toolId(event))) {
      const id = toolId(event)
      const previous = calls.get(id) ?? {}
      const record = event.synapseTool ?? toolRecord(event)
      calls.set(id, { ...previous, ...record, truncated: previous.truncated === true || record.truncated === true })
    }
  }
  const messages = {}
  for (const message of selected) {
    const event = eventsBySeq.get(message.sourceSeq)
    if (event === undefined) continue
    messages[String(message.sourceSeq)] = boundedMessage(message, bodyOf(event), calls)
  }
  return messages
}

function boundedMessage(message, body, calls = new Map()) {
  const process = []
  let bytes = 2
  const original = Array.isArray(message.process) ? message.process : []
  for (const entry of original.slice(0, BODY_LIMITS.processEntries)) {
    const bounded = processEntry(entry, calls.get(String(entry.callId)))
    const size = jsonBytes(bounded) + 1
    if (bytes + size > BODY_LIMITS.processBytes - 1024) break
    bytes += size
    process.push(bounded)
  }
  const omitted = original.length - process.length
  return {
    text: body.text, truncated: body.truncated, process,
    ...(omitted > 0 || process.some(entry => entry.truncated) ? { processTruncated: true, omittedProcess: omitted } : {}),
  }
}

export function previewBody(message, reason) {
  return { ...boundedMessage(message, boundedString(message.text ?? '', BODY_LIMITS.textBytes, message.truncated === true)),
    previewOnly: true, reason }
}

/** Reserve envelope space and count the actual escaped UTF-8 response. */
export function bodyPage(messages, payloads, cursor, total) {
  const response = { messages: {}, cursor, nextCursor: null, total }
  let size = jsonBytes(response) + 1024
  let consumed = 0
  for (const message of messages) {
    const key = String(message.sourceSeq)
    const payload = payloads[key] ?? previewBody(message, 'missing')
    const bytes = jsonBytes(key) + jsonBytes(payload) + 2
    if (size + bytes > BODY_LIMITS.responseBytes) break
    response.messages[key] = payload
    size += bytes
    consumed += 1
  }
  if (cursor + consumed < total) response.nextCursor = cursor + consumed
  return response
}

export const TRANSCRIPT_LIMITS = Object.freeze({ pageBytes: 128 * KiB, partBytes: 16 * KiB, parts: 32, work: 4096, concurrency: 3 })
export const TRANSCRIPT_PATH = '/api/synapse/transcript'
const transcriptResponses = {
  aborted: '本轮已取消', blocked: '本轮未能继续', error: '本轮执行失败',
  interrupted: '上次运行已中断', 'max-tokens': '本轮达到输出长度上限',
}

/** Native rc.5 Chat uses append-origin records; model-surface replacements do
 * not erase earlier conversation and must never appear as new chat messages. */
export function transcriptContent(event) {
  if (event?.surfaceOp !== 'append') return null
  if (event.type === 'user/message' && event.data?.source?.kind === 'user' && Array.isArray(event.data.content)) {
    return { kind: 'user', blocks: event.data.content }
  }
  if (event.type === 'assistant/message' && Array.isArray(event.data?.message?.content)) {
    return { kind: 'assistant', blocks: event.data.message.content }
  }
  return null
}

const cursorToken = (seq, block, offset) => `${seq}:${block}:${offset}`

/** Return an exact prefix under the escaped UTF-8 budget, without splitting surrogate pairs. */
function transcriptChunk(text, offset) {
  let end = Math.min(text.length, offset + TRANSCRIPT_LIMITS.partBytes)
  if (jsonBytes(text.slice(offset, end)) > TRANSCRIPT_LIMITS.partBytes) {
    let low = offset
    while (low < end) {
      const mid = Math.ceil((low + end) / 2)
      if (jsonBytes(text.slice(offset, mid)) <= TRANSCRIPT_LIMITS.partBytes) low = mid
      else end = mid - 1
    }
  }
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) end -= 1
  return end
}

const isHighSurrogate = code => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = code => code >= 0xdc00 && code <= 0xdfff

/** Walk back by whole code points, charging their exact JSON UTF-8 cost.
 * A lone surrogate costs 6 escaped bytes, but a valid pair costs only 4. */
function transcriptSuffixStart(text, end) {
  let start = end
  let room = TRANSCRIPT_LIMITS.partBytes - 2 // surrounding quotes
  while (start > 0) {
    const code = text.charCodeAt(start - 1)
    let width = 1
    let bytes
    if (code < 0x20) bytes = code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 2 : 6
    else if (code === 0x22 || code === 0x5c) bytes = 2
    else if (code < 0x80) bytes = 1
    else if (code < 0x800) bytes = 2
    else if (code < 0xd800 || code > 0xdfff) bytes = 3
    else if (isLowSurrogate(code) && isHighSurrogate(text.charCodeAt(start - 2))) { width = 2; bytes = 4 }
    else bytes = 6
    if (bytes > room) break
    room -= bytes
    start -= width
  }
  return start
}

const transcriptFailure = event => event?.type === 'turn/end' && Object.hasOwn(transcriptResponses, event.data?.reason?.kind)
  ? transcriptResponses[event.data.reason.kind] : null
const transcriptRow = (observation, seq, event, visible, part) => ({
  seq, kind: visible?.kind ?? 'error', at: Number.isFinite(event.time) ? event.time : null,
  inherited: seq < observation.inheritedEventCount, ...part,
})

// Reserve space for the JSON envelope, including both directional cursors.
const transcriptBudget = () => ({ bytes: 1024, parts: TRANSCRIPT_LIMITS.parts, work: TRANSCRIPT_LIMITS.work })

function addTranscriptPart(parts, row, budget) {
  const bytes = jsonBytes(row) + 1
  if (budget.bytes + bytes > TRANSCRIPT_LIMITS.pageBytes) return false
  budget.bytes += bytes
  budget.parts -= 1
  parts.push(row)
  return true
}

/** Bound network bytes, row count and work per page. Keep no transcript cache;
 * DSH's observation already owns its immutable live/prepared event snapshot. */
export function transcriptPage(observation, cursor = [0, 0, 0], through = observation.cursor) {
  if (through > observation.cursor || cursor[0] > through + 1) return null
  // A fork's own observation already contains its exact inherited prefix.
  const events = cursor[0] <= through ? observation.events : []
  return transcriptForward(observation, events, cursor, through, transcriptBudget())
}

function transcriptForward(observation, events, cursor, through, budget, anchor) {
  let [seq, blockIndex, offset] = cursor
  const parts = []
  while (seq <= through && budget.work > 0 && budget.parts > 0) {
    budget.work -= 1
    const event = events[seq]
    const visible = transcriptContent(event)
    if (anchor !== undefined) {
      if (seq === anchor && visible?.kind !== 'user') break
      if (seq !== anchor && (parts.length === 0 || visible?.kind === 'user')) break
    }
    const failure = transcriptFailure(event)
    const blocks = visible?.blocks
    if (blocks === undefined && failure === null || blocks !== undefined && blockIndex >= blocks.length) {
      seq += 1; blockIndex = 0; offset = 0; continue
    }
    const block = blocks?.[blockIndex]
    let part
    let nextOffset = 0
    if (failure !== null) part = { text: failure }
    else if (block?.type === 'text' && typeof block.text === 'string' && offset < block.text.length) {
      const end = transcriptChunk(block.text, offset)
      part = { text: block.text.slice(offset, end) }
      if (end < block.text.length) nextOffset = end
      // Long blocks use verbatim streaming text on the Client so a Markdown
      // fence or line cannot be reinterpreted/truncated at the page boundary.
      if (offset !== 0 || nextOffset !== 0) part.verbatim = true
      if (offset !== 0) part.continued = true
    } else if (block?.type === 'image' || block?.type === 'file') {
      part = { attachment: block.type }
    }
    if (part !== undefined && !addTranscriptPart(parts, transcriptRow(observation, seq, event, visible, part), budget)) break
    if (nextOffset !== 0) offset = nextOffset
    else if (blocks !== undefined && blockIndex + 1 < blocks.length) { blockIndex += 1; offset = 0 }
    else { seq += 1; blockIndex = 0; offset = 0 }
  }
  return { parts, through, next: seq <= through ? cursorToken(seq, blockIndex, offset) : null }
}

/** The boundary excludes everything at or after it. An offset of zero means
 * before the indexed block; a positive offset allows reading that text's prefix. */
export function transcriptPageBackward(observation, cursor, through = observation.cursor) {
  cursor ??= [through + 1, 0, 0]
  const [seq, blockIndex, offset] = cursor
  if (through > observation.cursor || seq > through + 1 ||
    (seq === through + 1 && (blockIndex !== 0 || offset !== 0))) return null
  const events = seq === 0 && blockIndex === 0 && offset === 0 ? [] : observation.events
  return transcriptBackward(observation, events, cursor, through, transcriptBudget())
}

function transcriptBackward(observation, events, cursor, through, budget) {
  let [seq, blockIndex, offset] = cursor
  const parts = []
  while (budget.work > 0 && budget.parts > 0) {
    const beforeEvent = blockIndex === 0 && offset === 0
    if (beforeEvent && seq === 0) break
    budget.work -= 1
    const readSeq = beforeEvent ? seq - 1 : seq
    const event = events[readSeq]
    const visible = transcriptContent(event)
    const failure = transcriptFailure(event)
    const blocks = visible?.blocks
    const count = blocks?.length ?? (failure !== null ? 1 : 0)
    const readBlock = beforeEvent ? count - 1 : offset === 0 ? blockIndex - 1 : blockIndex
    if (readBlock >= count) return null

    const block = blocks?.[readBlock]
    let start = 0
    let part
    if (block?.type === 'text' && typeof block.text === 'string') {
      const end = offset || block.text.length
      if (end > block.text.length || (isHighSurrogate(block.text.charCodeAt(end - 1)) && isLowSurrogate(block.text.charCodeAt(end)))) return null
      if (end > 0) {
        start = transcriptSuffixStart(block.text, end)
        part = { text: block.text.slice(start, end) }
        if (start > 0 || end < block.text.length) part.verbatim = true
        if (start > 0) part.continued = true
      }
    } else if (offset > 0) return null
    else if (failure !== null) part = { text: failure }
    else if (block?.type === 'image' || block?.type === 'file') part = { attachment: block.type }

    if (part !== undefined && !addTranscriptPart(parts, transcriptRow(observation, readSeq, event, visible, part), budget)) break
    seq = readSeq
    blockIndex = Math.max(0, readBlock)
    offset = start
  }
  const prev = seq === 0 && blockIndex === 0 && offset === 0 ? null : cursorToken(seq, blockIndex, offset)
  return { parts: parts.reverse(), through, prev }
}

/** Seek directly to the selected user event. Give its turn first claim on one
 * page's shared budget; any remaining capacity can show earlier context. Both
 * boundaries are ordinary directional cursors over the same pinned cut. */
export function transcriptPageAnchored(observation, anchor, through = observation.cursor) {
  if (!Number.isSafeInteger(anchor) || !Number.isSafeInteger(through) || anchor < 0 || anchor > through || through > observation.cursor) return null
  const events = observation.events
  const cursor = [anchor, 0, 0]
  const budget = transcriptBudget()
  const after = transcriptForward(observation, events, cursor, through, budget, anchor)
  if (after.parts.length === 0) return null
  const before = transcriptBackward(observation, events, cursor, through, budget)
  return { parts: [...before.parts, ...after.parts], through, prev: before.prev, next: after.next }
}

const transcriptJson = (body, status = 200) => Response.json(body, { status, headers: {
  'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
} })
const numeric = value => /^\d{1,16}$/.test(value ?? '') && Number.isSafeInteger(Number(value))

/** Read the durable transcript through Connection's exact owner-only route.
 * No Agent is resumed. */
export function registerSessionTranscript(ctx) {
  ctx.effect(() => {
    const lifetime = new AbortController()
    let active = 0
    const unregister = ctx.connection.fetch.register({
      path: TRANSCRIPT_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch(request) {
        const params = new URL(request.url).searchParams
        const sessionId = params.get('sessionId')
        const cursor = params.get('cursor')?.split(':')
        const through = params.get('through')
        const direction = params.get('direction')
        const anchor = params.get('anchor')
        if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,255}$/.test(sessionId ?? '')
          || (cursor !== undefined && (cursor.length !== 3 || !cursor.every(numeric)))
          || (through !== null && through !== '-1' && !numeric(through))
          || (direction !== null && direction !== 'forward' && direction !== 'backward')
          || (anchor !== null && (!numeric(anchor) || direction !== null || cursor !== undefined || params.getAll('anchor').length !== 1))) {
          return transcriptJson({ error: '无效的会话读取请求' }, 400)
        }
        const signal = AbortSignal.any([request.signal, lifetime.signal])
        if (signal.aborted) return transcriptJson({ error: '会话读取已取消' }, 408)
        if (active >= TRANSCRIPT_LIMITS.concurrency) return transcriptJson({ error: '会话读取繁忙，请重试' }, 429)
        active += 1
        let observation
        try {
          observation = await ctx.sessionQuery.observeSession(sessionId, { signal, projectionMode: 'none' })
          if (signal.aborted) return transcriptJson({ error: '会话读取已取消' }, 408)
          if (observation.header.id !== sessionId) return transcriptJson({ error: '会话记录不可用' }, 404)
          const cut = through === null ? undefined : Number(through)
          const readPage = direction === 'backward' ? transcriptPageBackward : transcriptPage
          const page = anchor === null
            ? readPage(observation, cursor?.map(Number), cut)
            : transcriptPageAnchored(observation, Number(anchor), cut)
          return page === null ? transcriptJson({ error: '会话记录已经变化，请重新打开' }, 409) : transcriptJson(page)
        } catch (error) {
          if (signal.aborted) return transcriptJson({ error: '会话读取已取消' }, 408)
          if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return transcriptJson({ error: '会话记录已不可用' }, 404)
          ctx.logger.warn(error)
          return transcriptJson({ error: '无法读取 DSH 会话记录，请重试' }, 500)
        } finally {
          active -= 1
          observation?.[Symbol.dispose]()
        }
      },
    })
    return async () => { lifetime.abort(); await unregister() }
  }, 'synapse: authenticated transcript reading')
}

// DSH appends concatenated zstd frames. Parse frame lengths, since magic bytes
// may also occur inside an uncompressed block. Partial trailing frames are OK.
function* sessionFrames(buffer, limits) {
  if (buffer.length > limits.compressedBytes) throw new LogLimitError('压缩文件')
  let offset = 0
  while (offset + 4 <= buffer.length) {
    const start = offset
    const magic = buffer.readUInt32LE(offset)
    if ((magic >>> 4) === (0x184d2a50 >>> 4)) {
      if (offset + 8 > buffer.length) return
      offset += 8 + buffer.readUInt32LE(offset + 4)
      if (offset > buffer.length) return
      continue
    }
    if (magic !== 0xfd2fb528 || offset + 5 > buffer.length) return
    const descriptor = buffer[offset + 4]
    if (descriptor & 0x18) return // reserved/unused bits
    const single = (descriptor & 0x20) !== 0
    const fcsBytes = [single ? 1 : 0, 2, 4, 8][descriptor >>> 6]
    const dictionaryBytes = [0, 1, 2, 4][descriptor & 3]
    offset += 5
    if (!single) {
      if (offset >= buffer.length) return
      const window = buffer[offset++]
      const base = 2 ** (10 + (window >>> 3))
      if (base + (base / 8) * (window & 7) > limits.decodedBytes) throw new LogLimitError('解压窗口')
    }
    offset += dictionaryBytes
    if (offset + fcsBytes > buffer.length) return
    if (fcsBytes > 0) {
      const size = fcsBytes === 8 ? buffer.readBigUInt64LE(offset) : BigInt(buffer.readUIntLE(offset, fcsBytes) + (fcsBytes === 2 ? 256 : 0))
      if (size > BigInt(limits.frameBytes)) throw new LogLimitError('单帧解压')
    }
    offset += fcsBytes
    let last = false
    while (!last) {
      if (offset + 3 > buffer.length) return
      const header = buffer.readUIntLE(offset, 3)
      offset += 3
      last = (header & 1) !== 0
      const type = (header >>> 1) & 3
      if (type === 3) return
      offset += type === 1 ? 1 : header >>> 3
      if (offset > buffer.length) return
    }
    if (descriptor & 4) offset += 4
    if (offset > buffer.length) return
    yield buffer.subarray(start, offset)
  }
  return offset === buffer.length
}

function decodeOptions(bytes) {
  return { maxOutputLength: bytes, params: { [constants.ZSTD_d_windowLogMax]: 25 } }
}

function decodeError(error) {
  if (error?.code === 'ERR_BUFFER_TOO_LARGE') throw new LogLimitError('解压容量')
  throw error
}

/** Bounded synchronous export for compatibility; production uses async zlib. */
export function decodeSessionLog(buffer, options = {}) {
  if (typeof zstdDecompressSync !== 'function') return null
  const limits = { ...LOG_LIMITS, ...options }
  const parts = []
  let size = 0
  for (const frame of sessionFrames(buffer, limits)) {
    if (size >= limits.decodedBytes) throw new LogLimitError('总解压')
    let decoded
    try { decoded = zstdDecompressSync(frame, decodeOptions(Math.min(limits.frameBytes, limits.decodedBytes - size))) }
    catch (error) { if (error.code === 'ERR_BUFFER_TOO_LARGE') decodeError(error); break }
    size += decoded.length
    parts.push(decoded)
  }
  return parts.length === 0 ? null : Buffer.concat(parts, size).toString('utf8')
}

const decompress = typeof zstdDecompress === 'function' ? promisify(zstdDecompress) : null
const SESSION_LOG_PATTERN = /^session(?:\.[\w-]+)*\.jsonl\.zstd$/

/** Retain only selected, bounded events; account cache size and gate reads. */
export class SessionLogReader {
  constructor(directory, options = {}) {
    this.directory = directory
    this.limits = { ...LOG_LIMITS, ...options }
    this.cache = new Map()
    this.cacheBytes = 0
    this.inflight = new Map()
    this.activeReads = 0
    this.waiters = []
  }

  /**
   * Visit raw events without retaining full bodies. Repairs use a complete,
   * validated snapshot; a partial frame or malformed row never commits it.
   */
  async scan(sessionId, visit) {
    if (!decompress || !this.directory || typeof sessionId !== 'string' || sessionId === '') return null
    if (this.activeReads + this.waiters.length >= this.limits.pendingReads) throw new LogLimitError('并发读取')
    if (this.activeReads >= this.limits.concurrency) await new Promise(resolve => this.waiters.push(resolve))
    else this.activeReads += 1
    try {
      const file = await this.findLog(sessionId)
      if (file === null) return null
      const info = await stat(file)
      if (info.size === 0) return false
      if (info.size > this.limits.compressedBytes) throw new LogLimitError('压缩文件')
      const chunks = []
      let size = 0
      for await (const chunk of createReadStream(file, { end: info.size - 1 })) {
        size += chunk.length
        if (size > this.limits.compressedBytes) throw new LogLimitError('压缩文件')
        chunks.push(chunk)
      }
      const compressed = Buffer.concat(chunks, size)
      chunks.length = 0
      let lineParts = []
      let lineBytes = 0
      let decodedBytes = 0
      const append = part => {
        lineBytes += part.length
        if (lineBytes > this.limits.lineBytes) throw new LogLimitError('单行内容')
        if (part.length > 0) lineParts.push(part)
      }
      const consume = () => {
        if (lineBytes > 0) {
          const line = lineParts.length === 1 ? lineParts[0] : Buffer.concat(lineParts, lineBytes)
          const event = JSON.parse(line.toString('utf8'))
          if (Number.isSafeInteger(event?.seq)) visit(event)
        }
        lineParts = []
        lineBytes = 0
      }
      // Restored forks can pack their inherited history into one frame larger
      // than the body reader's allocation cap. Streaming scans only retain one
      // bounded JSON line, so their frame cap can use the total decoded budget.
      // Body reads and the synchronous export still enforce frameBytes.
      const frames = sessionFrames(compressed, { ...this.limits, frameBytes: this.limits.decodedBytes })
      let next
      while (!(next = frames.next()).done) {
        const decoder = createZstdDecompress({ chunkSize: 64 * KiB, params: { [constants.ZSTD_d_windowLogMax]: 25 } })
        try {
          decoder.end(next.value)
          for await (const chunk of decoder) {
            decodedBytes += chunk.length
            if (decodedBytes > this.limits.decodedBytes) throw new LogLimitError('总解压')
            let start = 0
            for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
              append(chunk.subarray(start, end))
              consume()
              start = end + 1
            }
            append(chunk.subarray(start))
          }
        } finally {
          decoder.destroy()
        }
      }
      if (next.value !== true || decodedBytes === 0) return false
      consume()
      return true
    } finally {
      const next = this.waiters.shift()
      if (next) next()
      else this.activeReads -= 1
    }
  }

  async events(sessionId, selection = null) {
    if (!decompress || typeof this.directory !== 'string' || this.directory === '' || typeof sessionId !== 'string' || sessionId === '') return null
    const selector = selection === null ? '*' : JSON.stringify([[...selection.seqs].sort((a, b) => a - b), [...selection.callIds].sort()])
    const key = JSON.stringify([sessionId, selector])
    if (this.inflight.has(key)) return this.inflight.get(key)
    if (this.inflight.size >= this.limits.pendingReads) throw new LogLimitError('并发读取')
    const pending = this.read(sessionId, selection, key).finally(() => this.inflight.delete(key))
    this.inflight.set(key, pending)
    return pending
  }

  async read(sessionId, selection, key) {
    if (this.activeReads >= this.limits.concurrency) await new Promise(resolve => this.waiters.push(resolve))
    else this.activeReads += 1
    try {
      const file = await this.findLog(sessionId)
      if (file === null) { this.evict(key); return null }
      let info
      try { info = await stat(file) }
      catch (error) {
        if (error.code === 'ENOENT') { this.evict(key); return null }
        throw error
      }
      const cached = this.cache.get(key)
      if (cached?.mtimeMs === info.mtimeMs && cached?.size === info.size) {
        this.cache.delete(key)
        this.cache.set(key, cached)
        return cached.events
      }
      this.evict(key)
      if (info.size > this.limits.compressedBytes) throw new LogLimitError('压缩文件')
      const chunks = []
      let compressedBytes = 0
      // end pins the snapshot even if a live writer appends during this read.
      if (info.size === 0) return null
      for await (const chunk of createReadStream(file, { end: info.size - 1 })) {
        compressedBytes += chunk.length
        if (compressedBytes > this.limits.compressedBytes) throw new LogLimitError('压缩文件')
        chunks.push(chunk)
      }
      const compressed = Buffer.concat(chunks, compressedBytes)
      chunks.length = 0
      const events = []
      let retainedBytes = Buffer.byteLength(key, 'utf8') * 3 + 128
      if (retainedBytes > this.limits.cacheBytes) throw new LogLimitError('所选正文容量')
      let decodedBytes = 0
      let tail = Buffer.alloc(0)
      const consume = line => {
        if (line.length > this.limits.lineBytes) throw new LogLimitError('单行内容')
        if (line.length === 0) return
        let event
        try { event = JSON.parse(line.toString('utf8')) } catch { return }
        if (!Number.isSafeInteger(event?.seq)) return
        const wantedBody = selection === null || selection.seqs.has(event.seq)
        const wantedTool = (event.type === 'tool/call' || event.type === 'tool/result') && (selection === null || selection.callIds.has(toolId(event)))
        if (!wantedBody && !wantedTool) return
        const kept = { seq: event.seq, type: ownString(String(event.type ?? '').slice(0, 256)) }
        if (wantedBody) {
          const body = bodyOf(event)
          kept.synapseBody = body.text
          kept.synapseTruncated = body.truncated
        }
        if (wantedTool) {
          const id = ownString(toolId(event))
          kept.data = event.type === 'tool/call' ? { callId: id } : { message: { source: { callId: id } } }
          kept.synapseTool = toolRecord(event)
        }
        // Conservative allowance for UTF-16 strings and object overhead, not
        // just compressed bytes or an item count.
        retainedBytes += jsonBytes(kept) * 3 + 256
        if (retainedBytes > this.limits.cacheBytes) throw new LogLimitError('所选正文容量')
        events.push(kept)
      }
      let frames = 0
      for (const frame of sessionFrames(compressed, this.limits)) {
        if (decodedBytes >= this.limits.decodedBytes) throw new LogLimitError('总解压')
        let decoded
        try { decoded = await decompress(frame, decodeOptions(Math.min(this.limits.frameBytes, this.limits.decodedBytes - decodedBytes))) }
        catch (error) { if (error.code === 'ERR_BUFFER_TOO_LARGE') decodeError(error); break }
        decodedBytes += decoded.length
        frames += 1
        const data = tail.length ? Buffer.concat([tail, decoded]) : decoded
        let start = 0
        for (let end = data.indexOf(10); end !== -1; end = data.indexOf(10, start)) {
          consume(data.subarray(start, end))
          start = end + 1
        }
        if (data.length - start > this.limits.lineBytes) throw new LogLimitError('单行内容')
        tail = Buffer.from(data.subarray(start))
      }
      if (frames === 0) return null
      consume(tail) // A final valid JSON line need not have a newline.
      while (this.cache.size >= this.limits.cacheEntries || this.cacheBytes + retainedBytes > this.limits.cacheBytes) {
        if (this.cache.size === 0) break
        this.evict(this.cache.keys().next().value)
      }
      if (this.limits.cacheEntries > 0) {
        this.cache.set(key, { events, bytes: retainedBytes, mtimeMs: info.mtimeMs, size: info.size })
        this.cacheBytes += retainedBytes
      }
      return events
    } finally {
      const next = this.waiters.shift()
      if (next) next()
      else this.activeReads -= 1
    }
  }

  evict(key) {
    const entry = this.cache.get(key)
    if (entry) this.cacheBytes -= entry.bytes
    this.cache.delete(key)
  }

  async findLog(sessionId) {
    let workspaces
    try { workspaces = await readdir(this.directory, { withFileTypes: true }) }
    catch (error) { if (error.code === 'ENOENT') return null; throw error }
    for (const workspace of workspaces) {
      if (!workspace.isDirectory()) continue
      const directory = join(this.directory, workspace.name, sessionId)
      let files
      try { files = await readdir(directory) }
      catch (error) { if (error.code === 'ENOENT') continue; throw error }
      const log = files.find(name => SESSION_LOG_PATTERN.test(name))
      if (log !== undefined) return join(directory, log)
    }
    return null
  }
}
