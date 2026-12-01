import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { apply, WorkspaceStore } from '../index.js'
import packageMetadata from '../package.json' with { type: 'json' }

const prefix = '/synapse/api'
const owner = { peer: { principal: { kind: 'owner' } } }

async function fixture(t, admit) {
  const dir = await mkdtemp(join(tmpdir(), 'threadweave-http-auth-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const dataFile = join(dir, 'state.json')
  const store = new WorkspaceStore(dataFile)
  const workspace = await store.create('private workspace')
  const thread = await store.createThread(workspace.id, { title: 'private thread', dshSessionId: 'private-session' })
  let api
  let sessionReads = 0
  apply({
    ...(admit === undefined ? {} : { connection: { admit, fetch: { register: () => () => {} } } }),
    logger: { warn: assert.fail, error: assert.fail },
    sessions: { list() { sessionReads += 1; return [] } },
    effect: fn => fn(),
    webServer: { register(route) { if (route.path === prefix) api = route.handler; return () => {} } },
  }, { dataFile, autoProjection: false })
  assert.equal(typeof api, 'function')

  async function request(method, path, body, headers = { host: 'localhost:3080' }) {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    let bodyReads = 0
    const on = req.on
    req.on = function (type, callback) {
      if (type === 'data') bodyReads += 1
      return on.call(this, type, callback)
    }
    Object.assign(req, { method, url: `${prefix}${path}`, headers })
    let status, responseHeaders, payload
    await api(req, {
      writeHead(code, headers) { status = code; responseHeaders = headers },
      end(value) { payload = JSON.parse(value) },
    })
    return { req, bodyReads, status, headers: responseHeaders, payload }
  }

  const workspacePath = `/workspaces/${workspace.id}`
  const threadPath = `/threads/${thread.id}`
  const operations = [
    ['GET', '/workspaces', undefined, 200],
    ['POST', '/workspaces', { title: 'new workspace' }, 201],
    ['GET', workspacePath, undefined, 200],
    ['POST', workspacePath, { title: 'new thread' }, 201],
    ['POST', '/threads/query', { sessionIds: ['private-session'] }, 200],
    ['GET', `${threadPath}/full?seqs=1`, undefined, 200],
    ['POST', `${threadPath}/branch`, { title: 'branch' }, 201],
    ['POST', `${threadPath}/messages`, { text: 'new note' }, 201],
    ['PATCH', threadPath, { title: 'renamed' }, 200],
    ['DELETE', threadPath, undefined, 200],
    ['POST', '/sessions/sync', { sessions: [], removedSessionIds: [] }, 200],
    ['POST', '/reset', undefined, 200],
  ]
  return { dataFile, operations, request, sessionReads: () => sessionReads }
}

test('all legacy workspace, reader, mutation and sync endpoints gate before lookup and upload reads', async t => {
  const requests = []
  let rejection = 401
  const h = await fixture(t, req => { requests.push(req); return { rejection } })
  const before = await readFile(h.dataFile, 'utf8')
  for (rejection of [401, 403]) {
    for (const [method, path, body] of h.operations) {
      const result = await h.request(method, path, body)
      assert.equal(result.status, rejection, `${method} ${path}`)
      assert.equal(result.bodyReads, 0, `${method} ${path}`)
      assert.equal(requests.at(-1), result.req, 'admit receives the original request')
      assert.equal(result.headers['cache-control'], 'no-store')
      assert.deepEqual(Object.keys(result.payload), ['error'])
    }
    assert.equal((await h.request('GET', '/threads/dead-beef/full?seqs=invalid')).status, rejection)
    assert.equal((await h.request('GET', '/unknown')).status, rejection)
  }
  assert.equal(h.sessionReads(), 0)
  assert.equal(await readFile(h.dataFile, 'utf8'), before, 'denied mutations never reach the store')
})

test('no admission service or a non-owner Peer fails closed; only GET info is public', async t => {
  const missing = await fixture(t)
  assert.equal((await missing.request('GET', '/workspaces')).status, 401)

  let admits = 0
  const guest = await fixture(t, () => { admits += 1; return { peer: { principal: { kind: 'guest' } } } })
  const info = await guest.request('GET', '/info', undefined, { host: 'public.example' })
  assert.equal(info.status, 200)
  assert.deepEqual(info.payload, { name: packageMetadata.name, version: packageMetadata.version, build: packageMetadata.synapseBuild ?? 'release' })
  assert.equal(admits, 0)
  for (const method of ['HEAD', 'POST']) assert.equal((await guest.request(method, '/info')).status, 403)
  for (const [method, path, body] of guest.operations) assert.equal((await guest.request(method, path, body)).status, 403)
})

test('owners admitted by Connection keep the existing methods and responses on a proxy-facing authority', async t => {
  const headers = { host: 'dsh.example:8443', origin: 'https://dsh.example:8443', cookie: 'connection-test=owner' }
  const h = await fixture(t, req => {
    assert.equal(req.headers, headers, 'do not reinterpret authority or proxy-rewritten cookie')
    return owner
  })
  for (const [method, path, body, status] of h.operations) {
    const result = await h.request(method, path, body, headers)
    assert.equal(result.status, status, `${method} ${path}`)
    if (body !== undefined) assert.equal(result.bodyReads, 1, `${method} ${path}`)
  }
  assert.equal((await h.request('GET', '/threads/dead-beef/full', undefined, headers)).status, 404)
  assert.equal((await h.request('GET', '/unknown', undefined, headers)).status, 404)
  assert.deepEqual((await h.request('GET', '/workspaces', undefined, headers)).payload, { workspaces: [] })
})
