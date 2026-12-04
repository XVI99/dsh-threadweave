import { randomUUID } from 'node:crypto'
import { ForkPreparationError, prepareFork } from './fork-preparation.js'
import { buildMergeText, isMergeContextMessage, isMergeSourcePair, mergeContextMessage, MergeContextError, MERGE_SOURCE, savedMergeContext } from './merge-context.js'

const ACTION_PATH = '/api/synapse/sendDraft'
const SEND_DRAFT = 'synapse/sendDraft'
const MAX_DRAFT_BYTES = 256 * 1024
const fields = new Set(['sessionId', 'requestId', 'text', 'clientTimeZone', 'fork', 'provider', 'model', 'reasoningEffort', 'mergeSources'])
const timeZoneName = /^(?:UTC|[A-Za-z][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_+.-]+)+)$/

class ActionError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.code = code
    this.details = details
  }
}

const failure = (code, message, details = {}) => ({ ok: false, error: { code, message, details } })
const cancelled = () => new ActionError('gateway/cancelled', 'DSH 操作已取消。')
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const identifier = value => typeof value === 'string' && value.length <= 1024 && value.trim() === value
  && value.length > 0 && !/[\u0000-\u001f\u007f]/.test(value)
const userInput = message => message?.source?.kind === 'user' || message?.source?.kind === 'retry'
const accepted = Object.freeze({ accepted: true, alreadySent: true })

function parseMergeSources(sources, targetId) {
  if (!isMergeSourcePair(sources, targetId)) {
    throw new MergeContextError('需要两张不同的来源卡片以及一个独立的目标会话，未发送。')
  }
  return sources
}

function parseRequest(payload) {
  const request = payload?.request
  if (!record(payload) || !Object.hasOwn(payload, 'request') || Object.keys(payload).length !== 1
    || !record(request) || Object.keys(request).some(key => !fields.has(key))) {
    throw new ActionError('gateway/bad-request', 'DSH 发送请求无效。')
  }
  const { sessionId, requestId, text, clientTimeZone, fork, provider, model, reasoningEffort, mergeSources } = request
  if (!identifier(sessionId) || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(sessionId) || !identifier(requestId)) {
    throw new ActionError('gateway/bad-request', '需要指定有效的 DSH 会话和发送请求标识。')
  }
  if (typeof text !== 'string' || text.length > MAX_DRAFT_BYTES || text.trim() === '' || Buffer.byteLength(text, 'utf8') > MAX_DRAFT_BYTES) {
    throw new ActionError('gateway/bad-request', '消息不能为空，且不能超过 256 KiB。')
  }
  if (fork !== undefined && typeof fork !== 'boolean') throw new ActionError('gateway/bad-request', '分支标记无效。')
  const specified = provider !== undefined || model !== undefined || reasoningEffort !== undefined
  if (specified && (!identifier(provider) || !identifier(model) || (reasoningEffort !== undefined && !identifier(reasoningEffort)))) {
    throw new ActionError('gateway/bad-request', '需要指定有效的模型提供方、模型和推理强度（如有）。')
  }
  if (mergeSources !== undefined) {
    if (fork === true) throw new MergeContextError('关联目标不能同时是单来源分支，未发送。')
    parseMergeSources(mergeSources, sessionId)
  }
  if (!specified && fork !== true && mergeSources === undefined) throw new ActionError('gateway/bad-request', '普通草稿请使用 DSH 的标准发送操作。')
  const selected = specified ? { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) } : undefined
  return { sessionId, requestId, text, fork: fork === true, selected, mergeSources, clientTimeZone: normalizeTimeZone(clientTimeZone) }
}

function normalizeTimeZone(value) {
  if (value === undefined) return undefined
  if (identifier(value) && timeZoneName.test(value)) {
    try {
      const timeZone = new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone
      if (timeZoneName.test(timeZone)) return timeZone
    } catch { /* Reject unrecognized names with a stable error below. */ }
  }
  throw new ActionError('session/invalid-time-zone', '客户端时区需使用 UTC 或有效的 IANA 时区名称。')
}

function checkArchived(ctx, sessionId) {
  if (ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) {
    throw new ActionError('session/archived', '请先恢复已归档的 DSH 会话。', { sessionId })
  }
}

const missing = sessionId => new ActionError('session/not-found', '目标 DSH 会话已不可用。', { sessionId })
const managed = sessionId => new ActionError('session/agent-busy', '此会话由子代理管理，不能从 Synapse 修改。', { sessionId })
const busy = sessionId => new ActionError('session/agent-busy', '目标会话正在运行或有待处理消息，草稿未发送。', { sessionId })
const hasPending = agent => agent.inbox.nextTurn.length !== 0 || agent.inbox.nextStep.some(userInput)

function checkLive(ctx, agent, sessionId, signal) {
  if (signal.aborted) throw cancelled()
  checkArchived(ctx, sessionId)
  if (agent?.id !== sessionId || agent.session?.id !== sessionId || ctx.agents.get(sessionId) !== agent) throw missing(sessionId)
  if (agent.session.header.origin === 'subagent') throw managed(sessionId)
}

async function resolveTarget(ctx, sessionId, signal) {
  if (signal.aborted) throw cancelled()
  checkArchived(ctx, sessionId)
  // DSH's public resolver selects the recorded preset for a cold ordinary
  // session and enforces Session ownership; do not resume it ourselves.
  const result = await ctx.sessionController.resolveAgent(sessionId)
  if (signal.aborted) throw cancelled()
  if (result.error) {
    const code = result.error.code
    if (code === 'session/not-found') throw missing(sessionId)
    if (code === 'session/agent-busy') throw managed(sessionId)
    if (code === 'session/writer-held') throw new ActionError(code, '另一个 DSH 实例正在使用目标会话。', { sessionId })
    throw result.error
  }
  checkLive(ctx, result.agent, sessionId, signal)
  return result.agent
}

async function validateModel(ctx, selected, signal) {
  const { provider, model } = selected
  try {
    // Native admission requires advertised membership and an independently
    // supported exact route/effort. Don't pin call-config defaults or dispatch.
    if (!ctx.llm.listProviders().some(entry => entry.id === provider)) throw new Error()
    const models = await ctx.llm.listModels(provider)
    if (signal.aborted) throw cancelled()
    if (!models.some(entry => entry.id === model)) throw new Error()
    await ctx.llm.resolveCallConfig(selected, signal)
  } catch {
    if (signal.aborted) throw cancelled()
    throw new ActionError('session/model-unavailable', '模型或推理强度当前不可用。请刷新模型列表后重试。', { provider, model })
  }
}

async function observe(ctx, sessionId, signal, inspect) {
  let source
  try {
    if (signal.aborted) throw cancelled()
    source = await ctx.sessionQuery.observeSession(sessionId, { signal, projectionMode: 'none' })
    if (signal.aborted) throw cancelled()
    checkArchived(ctx, sessionId)
    if (source.header.id !== sessionId) throw missing(sessionId)
    if (source.header.origin === 'subagent') throw managed(sessionId)
    return inspect(source)
  } catch (error) {
    if (signal.aborted) throw cancelled()
    throw error
  } finally {
    source?.[Symbol.dispose]()
  }
}

/** Recognize first acceptance from the same durable events as DSH session.prompt. */
function hasReceipt(events, inheritedCount, requestId) {
  const seen = new Set()
  for (const [offset, event] of events.entries()) {
    if (event.type !== 'agent/inbox/spliced' && event.type !== 'user/message') continue
    const messages = event.type === 'agent/inbox/spliced' ? event.data.inserted : [event.data]
    for (const message of messages) {
      if (seen.has(message.id)) continue
      seen.add(message.id)
      // An inherited message never becomes this Session's submission even if
      // DSH later reuses its identity when claiming work out of its inbox.
      if (offset >= inheritedCount && userInput(message) && message.source.rpcId === requestId) return true
    }
  }
  return false
}

function newTextMessage({ text, requestId, clientTimeZone }) {
  // Public DSH UserMessage shape, equivalent to createUserMessage for one
  // text block: stable UUID, immutable role/content/source, native RPC receipt.
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ kind: 'user', rpcId: requestId, ...(clientTimeZone === undefined ? {} : { clientTimeZone }) }),
  })
}

function readMergeSources(ctx, sources, signal) {
  return buildMergeText(sources, async sessionId => {
    checkArchived(ctx, sessionId)
    try {
      // rc.5 observations expose one immutable, contiguous log cut. The array
      // remains safe after releasing the lease, and the builder reads no later
      // than the card's exact inclusive native assistant event seq.
      return await observe(ctx, sessionId, signal, observed => ({
        header: observed.header, events: observed.events, inheritedEventCount: observed.inheritedEventCount,
      }))
    } catch (error) {
      if (error instanceof ActionError || signal.aborted) throw error
      // Native storage errors can contain local log paths and backend data.
      throw new MergeContextError(`无法读取关联来源 ${sessionId} 的已保存记录，未发送。`)
    }
  })
}

function assertMergeTargetBlank(source) {
  if (source.inheritedEventCount !== 0 || source.header.isSeeded === true || source.header.parentSession != null
    || source.events.some(event => event.type === 'turn/start' || (event.type === 'user/message' && userInput(event.data)))) {
    throw new MergeContextError('关联记录只能发送到为这次操作创建的空白会话，未发送。')
  }
}

async function sendDraft(ctx, request, signal) {
  const { sessionId, requestId, fork, selected, mergeSources } = request
  checkArchived(ctx, sessionId)
  let linkedContext
  if (mergeSources !== undefined) {
    const previous = await observe(ctx, sessionId, signal, source => {
      if (hasReceipt(source.events, source.inheritedEventCount, requestId)) return accepted
      assertMergeTargetBlank(source)
      return savedMergeContext(source.events, sessionId, requestId, mergeSources)
    })
    if (previous === accepted) return accepted
    // If a previous attempt durably injected but never sent the new prompt,
    // reuse that same context. Do not change the pair or require rereading it.
    if (previous === undefined) {
      linkedContext = mergeContextMessage(requestId, await readMergeSources(ctx, mergeSources, signal), sessionId, mergeSources)
    }
  }
  if (selected !== undefined) {
    try { await validateModel(ctx, selected, signal) }
    catch (error) {
      if (signal.aborted) throw cancelled()
      // If the previous attempt already sent the draft, availability may have
      // changed since then. Probe its receipt cold-safely without resuming it.
      try {
        const found = await observe(ctx, sessionId, signal, source => hasReceipt(source.events, source.inheritedEventCount, requestId))
        if (found) return accepted
      } catch {
        if (signal.aborted) throw cancelled()
      }
      throw error
    }
  }
  const agent = await resolveTarget(ctx, sessionId, signal)
  const inspect = (fencedSignal, readOnly) => observe(ctx, sessionId, fencedSignal, source => {
    checkLive(ctx, agent, sessionId, fencedSignal)
    const events = source.events
    const inheritedCount = agent.session.inheritedEventCount
    if (hasReceipt(events, inheritedCount, requestId)) return accepted
    if (readOnly || agent.status !== 'idle' || events.length !== agent.session.seq) throw busy(sessionId)
    const message = newTextMessage(request)
    let contextToInject
    let mergeContextId
    if (mergeSources !== undefined) {
      assertMergeTargetBlank(source)
      const saved = savedMergeContext(events, sessionId, requestId, mergeSources)
      if (agent.inbox.nextStep.some(item => (item.source?.kind === MERGE_SOURCE || isMergeContextMessage(item)) && item.id !== saved?.id)) {
        throw new MergeContextError('目标会话已有不同的关联记录，未发送。')
      }
      if (saved !== undefined) {
        if (!agent.inbox.nextStep.some(item => item.id === saved.id)) throw new MergeContextError('已保存的关联上下文不再待处理，请创建新的目标会话。')
      } else if (linkedContext === undefined) {
        throw new MergeContextError('无法重新确认已保存的关联记录，未发送。')
      } else contextToInject = linkedContext
      mergeContextId = (saved ?? contextToInject).id
    }
    if (fork) prepareFork(agent, events)
    checkLive(ctx, agent, sessionId, fencedSignal)
    if (agent.status !== 'idle' || hasPending(agent)) throw busy(sessionId)
    // Synchronous select and enqueue under the SAME idle fence: no browser
    // round trip can leave the cleaned queue or model open to another send.
    if (selected !== undefined) agent.model.select(selected)
    checkLive(ctx, agent, sessionId, fencedSignal)
    if (agent.status !== 'idle' || hasPending(agent)) throw busy(sessionId)
    try {
      if (contextToInject !== undefined) agent.inject(contextToInject)
      agent.followup(message)
    } catch (error) {
      if (mergeContextId !== undefined) {
        // Followup can throw after durable admission. Never remove context
        // that belongs to an accepted prompt, or any other pending input.
        if (hasReceipt(agent.session.snapshotEvents(), inheritedCount, requestId)) return accepted
        agent.inbox.remove(mergeContextId)
      }
      throw error
    }
    return { accepted: true, ...(selected === undefined ? {} : { selected }) }
  })
  try {
    // rc.5 refuses acquisition synchronously if another operation owns the
    // true-idle fence; failures from its async job do not enter this catch.
    return agent.runMaintenance(maintenanceSignal => inspect(AbortSignal.any([signal, maintenanceSignal]), false))
  } catch {
    if (signal.aborted) throw cancelled()
    // The exact draft might already be running. A busy retry can acknowledge
    // a durable receipt but must never clear the queue, select, or send.
    return inspect(signal, true)
  }
}

async function readEnvelope(request) {
  const limit = 2 * 1024 * 1024
  let size = 0
  const chunks = []
  if (request.body !== null) {
    for await (const chunk of request.body) {
      size += chunk.byteLength
      if (size > limit) throw new ActionError('gateway/bad-request', 'Synapse 发送请求过长。')
      chunks.push(chunk)
    }
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
  } catch {
    throw new ActionError('gateway/bad-request', '无效的 Synapse 发送请求。')
  }
}

/** Mount one owner-only RPC endpoint through the DSH Connection carrier. */
export function registerSessionActions(ctx) {
  ctx.effect(() => {
    const lifetime = new AbortController()
    // Shared Connection exact routes apply Host/Origin and cookie admission
    // and reject non-owner Peers before calling this Fetch handler.
    const unregister = ctx.connection.fetch.register({
      path: ACTION_PATH,
      methods: ['POST'],
      requestBody: 'streaming',
      async fetch(request) {
        const signal = AbortSignal.any([request.signal, lifetime.signal])
        let rpcId = 'invalid-request'
        let result
        try {
          if (signal.aborted) throw cancelled()
          if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
            return new Response(null, { status: 415 })
          }
          const body = await readEnvelope(request)
          if (identifier(body?.rpcId)) rpcId = body.rpcId
          if (body?.type !== 'client-request' || body.method !== SEND_DRAFT || rpcId === 'invalid-request') {
            throw new ActionError('gateway/bad-request', '无效的 Synapse 发送请求。')
          }
          if (body.payload?.checkMerge === true && Object.keys(body.payload).length === 2) {
            await readMergeSources(ctx, parseMergeSources(body.payload.mergeSources), signal)
            result = { ok: true, value: { ready: true } }
          } else result = { ok: true, value: await sendDraft(ctx, parseRequest(body.payload), signal) }
        } catch (error) {
          if (signal.aborted) result = failure('gateway/cancelled', 'DSH 操作已取消。')
          else if (error instanceof ActionError) result = failure(error.code, error.message, error.details)
          else if (error instanceof ForkPreparationError) result = failure('synapse/fork-not-ready', error.message)
          else if (error instanceof MergeContextError) result = failure('synapse/merge-not-ready', error.message)
          else {
            ctx.logger.warn(error)
            result = failure('gateway/internal', '无法确认草稿已发送。请重试以检查发送状态。')
          }
        }
        return Response.json({ type: 'server-response', rpcId, result })
      },
    })
    return async () => {
      lifetime.abort()
      await unregister()
    }
  }, 'synapse: authenticated draft submission')
}
