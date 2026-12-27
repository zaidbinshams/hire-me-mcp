import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { parseConfig } from '../src/config.js'
import { createHttpApp, type HttpAppOptions } from '../src/http/app.js'
import { textOf } from './helpers.js'

const KEY = 'k'.repeat(32)
const ADA = 'ada-session-code'
const BOB = 'bob-session-code'

const appApi = vi.fn<(request: string, session: string | null) => Response | Promise<Response>>()
const logs: unknown[] = []
const log = (...entry: unknown[]) => void logs.push(entry)

beforeEach(() => {
  logs.length = 0
  appApi.mockReset().mockImplementation((_request, session) =>
    Response.json([{ id: 'job1', title: `Job of ${session}`, company: '' }]),
  )
})

/** Starts the real server on a free port. Only the two apps behind it are mocked. */
async function start(env: NodeJS.ProcessEnv = {}, options: Partial<HttpAppOptions> = {}): Promise<string> {
  const { app, close } = createHttpApp({
    // The owner's own code is set on purpose: the hosted version must never use it.
    config: parseConfig({ MCP_API_KEY: KEY, JOBVIOUSLY_SESSION_ID: 'owner-session', ...env }),
    logger: { info: log, error: log },
    fetch: async (input, init) => {
      const { pathname } = new URL(String(input))
      if (pathname === '/api/health') return Response.json({ status: 'ok' })
      return appApi(`${init?.method} ${pathname}`, new Headers(init?.headers).get('x-session-id'))
    },
    ...options,
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(async () => {
    await close()
    server.closeAllConnections()
    server.close()
  })
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

async function connect(url: string, headers: Record<string, string> = {}, mode: 'legacy' | 'auto' = 'auto') {
  const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode } })
  onTestFinished(() => client.close())
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', url), {
      requestInit: { headers: { Authorization: `Bearer ${KEY}`, ...headers } },
    }),
  )
  return client
}

const ping = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })

const post = (url: string, headers: Record<string, string> = {}, body = ping) =>
  fetch(new URL('/mcp', url), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${KEY}`,
      ...headers,
    },
    body,
  })

test.each(['legacy', 'auto'] as const)('a %s client can list and call the tools', async (mode) => {
  const client = await connect(await start(), { 'X-Jobviously-Session': ADA }, mode)

  expect((await client.listTools()).tools).toHaveLength(4)
  appApi.mockImplementation(() => Response.json([]))
  const result = await client.callTool({ name: 'list_resume_versions', arguments: {} })
  expect(result.structuredContent).toEqual({ versions: [], total_versions: 0 })
  expect(appApi).toHaveBeenCalledWith('GET /api/jobs', ADA)
})

test('/health works without a key and without waking the apps', async () => {
  const response = await fetch(new URL('/health', await start()))

  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ status: 'ok', version: '0.1.0' })
  expect(appApi).not.toHaveBeenCalled()
})

describe('API key', () => {
  test.each(['', 'Bearer wrong', `Basic ${KEY}`, KEY, `Bearer ${KEY}x`])('refuses %j', async (Authorization) => {
    const response = await post(await start(), { Authorization })

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe('Bearer')
  })

  test('is not needed when none is set', async () => {
    expect((await post(await start({ MCP_API_KEY: '' }), { Authorization: '' })).status).toBe(200)
  })
})

describe('keeping people apart', () => {
  const version = (id: string) => ({ job_id: 'job1', version_id: id })

  test('the resume tools need a code, and never use the one of the server owner', async () => {
    const client = await connect(await start())

    const result = await client.callTool({ name: 'list_resume_versions', arguments: {} })

    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('X-Jobviously-Session')
    expect(appApi).not.toHaveBeenCalled()
  })

  test("nobody can collect another person's unfinished work", async () => {
    const url = await start({}, { waitMs: 100 })
    const [ada, bob] = [
      await connect(url, { 'X-Jobviously-Session': ADA }),
      await connect(url, { 'X-Jobviously-Session': BOB }),
    ]
    const answerForAda = Promise.withResolvers<Response>()
    appApi.mockImplementation((_request, session) =>
      session === ADA ? answerForAda.promise : Response.json({ detail: 'Job not found.' }, { status: 404 }),
    )
    const call = { name: 'get_resume_version', arguments: version('v1') }

    expect(textOf(await ada.callTool(call))).toContain('still being prepared')
    expect(textOf(await bob.callTool(call))).toContain('Job not found')
    answerForAda.resolve(Response.json({ detail: 'Answer for Ada.' }, { status: 404 }))
    expect(textOf(await ada.callTool(call))).toContain('Answer for Ada')
  })

  test('refuses a code that is not valid', async () => {
    expect((await post(await start(), { 'X-Jobviously-Session': 'no spaces allowed' })).status).toBe(400)
  })
})

describe('limits', () => {
  test('too many requests get 429, also with a wrong key, but /health keeps working', async () => {
    const url = await start({}, { requestsPerMinute: 2 })

    const statuses = []
    for (const Authorization of ['Bearer wrong', `Bearer ${KEY}`, `Bearer ${KEY}`]) {
      statuses.push((await post(url, { Authorization })).status)
    }

    expect(statuses).toEqual([401, 200, 429])
    const refused = await post(url)
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0)
    expect((await fetch(new URL('/health', url))).status).toBe(200)
  })

  test('X-Forwarded-For is only believed behind a trusted proxy', async () => {
    const statuses = async (url: string) => {
      const first = await post(url, { 'X-Forwarded-For': '1.1.1.1' })
      const second = await post(url, { 'X-Forwarded-For': '2.2.2.2' })
      return [first.status, second.status]
    }

    expect(await statuses(await start({}, { requestsPerMinute: 1 }))).toEqual([200, 429])
    expect(await statuses(await start({ TRUSTED_PROXY_HOPS: '1' }, { requestsPerMinute: 1 }))).toEqual([200, 200])
  })

  test('each person gets 5 new AI requests per hour', async () => {
    appApi.mockImplementation(() => Response.json({ message: 'No such user.' }, { status: 404 }))
    const client = await connect(await start())
    const review = (username: string) =>
      client.callTool({ name: 'review_github_profile', arguments: { username } }).then(textOf)

    for (let i = 1; i <= 5; i++) expect(await review(`user${i}`)).toContain('No such user')

    expect(await review('user6')).toContain('5 AI requests per hour')
    expect(appApi).toHaveBeenCalledTimes(5)
  })

  test('refuses large, broken and batched requests, without internals', async () => {
    const url = await start()

    const large = await post(url, {}, JSON.stringify({ text: 'x'.repeat(200_000) }))
    const broken = await post(url, {}, '{')
    const batched = await post(url, {}, `[${ping},${ping}]`)

    expect([large.status, broken.status, batched.status]).toEqual([413, 400, 400])
    expect(await broken.text()).toBe('{"error":"The request could not be read. Send valid JSON."}')
  })

  test('the longest allowed job description fits', async () => {
    const client = await connect(await start(), { 'X-Jobviously-Session': ADA })
    appApi.mockImplementation(() => Response.json({ detail: 'Reached the app.' }, { status: 422 }))

    const result = await client.callTool({
      name: 'tailor_resume',
      arguments: { job_title: 'x', job_description: '職'.repeat(20_000) },
    })

    expect(textOf(result)).toContain('Reached the app')
  })
})

describe('CORS', () => {
  const origin = 'https://client.example'

  test('allowed websites may call the server', async () => {
    const url = await start({ ALLOWED_ORIGINS: origin })

    const preflight = await fetch(new URL('/mcp', url), {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Headers': 'authorization,content-type' },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe(origin)
    expect(preflight.headers.get('access-control-allow-headers')).toBe('authorization,content-type')

    const response = await post(url, { Origin: origin })
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe(origin)
    expect((await post(url, { Origin: origin, Authorization: '' })).status).toBe(401)
  })

  test('other websites are refused', async () => {
    const response = await post(await start({ ALLOWED_ORIGINS: origin }), { Origin: 'https://evil.example' })

    expect(response.status).toBe(403)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
  })
})

test('logs show what was called, but no keys, codes, addresses or arguments', async () => {
  const client = await connect(await start(), { 'X-Jobviously-Session': ADA })
  await client.callTool({ name: 'list_resume_versions', arguments: { job_id: 'private-argument' } })

  await vi.waitFor(() => expect(JSON.stringify(logs)).toContain('"tool":"list_resume_versions"'))
  expect(JSON.stringify(logs)).not.toMatch(new RegExp(`${KEY}|${ADA}|127\\.0\\.0\\.1|private-argument`))
})
