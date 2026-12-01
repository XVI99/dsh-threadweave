// Prepare a fork without waking it. Work from the child's own durable suffix
// and live inbox, not the parent's current queue (which has since consumed B).
export class ForkPreparationError extends Error {}

const userInput = message => message?.source?.kind === 'user' || message?.source?.kind === 'retry'
const isSubmission = (message, requestId) => requestId !== undefined && userInput(message) && message.source.rpcId === requestId
const changedFork = () => new ForkPreparationError('新分支已有其他输入或已开始运行。未发送这条消息，请检查新分支。')

export function prepareFork(agent, events, requestId, { readOnly = false } = {}) {
  const { session, inbox } = agent
  const cut = session.inheritedEventCount
  if (!Number.isSafeInteger(cut) || cut < 1 || !Array.isArray(events)
    || events[cut]?.type !== 'session/end-seed' || events[cut].data?.inherited !== true) {
    throw new ForkPreparationError('无法确认新分支的继承边界，未发送这条消息。')
  }
  if (events.length !== session.seq) throw new ForkPreparationError('新分支状态在检查时发生变化，未发送这条消息，请重试。')

  const createdHere = new Set()
  let startedHere = false
  for (let i = cut + 1; i < events.length; i++) {
    const event = events[i]
    if (event.type === 'turn/start') startedHere = true
    if (event.type === 'user/message' && userInput(event.data)) {
      if (isSubmission(event.data, requestId)) return { ready: true, alreadySent: true }
      startedHere = true
    }
    if (event.type !== 'agent/inbox/spliced') continue
    for (const item of event.data.inserted ?? []) {
      // A retry after an ambiguous connection failure must not send D twice.
      if (isSubmission(item, requestId)) return { ready: true, alreadySent: true }
      createdHere.add(item.id)
    }
  }
  if (readOnly || startedHere || agent.status !== 'idle') throw changedFork()

  const nextTurn = inbox.nextTurn
  const nextStep = inbox.nextStep
  if (!Array.isArray(nextTurn) || !Array.isArray(nextStep) || typeof inbox.remove !== 'function') {
    throw new ForkPreparationError('无法读取新分支的待发送队列，未发送这条消息。')
  }
  // Never discard fresh user input or unrelated injected next-step context.
  // Any other next-turn work could execute before this draft, so stop rather
  // than removing it or letting it run by waking the agent with the draft.
  if (nextTurn.some(item => !userInput(item) || createdHere.has(item.id))
    || nextStep.some(item => userInput(item) && createdHere.has(item.id))) throw changedFork()
  const inherited = [...nextTurn, ...nextStep].filter(userInput)
  if (inherited.some(item => typeof item.id !== 'string' || item.id === '')) {
    throw new ForkPreparationError('无法确认继承消息的身份，未发送这条消息。')
  }
  for (const item of inherited) inbox.remove(item.id)
  if (agent.status !== 'idle' || inbox.nextTurn.length !== 0 || inbox.nextStep.some(userInput)) throw changedFork()
  return { ready: true }
}
