import { beforeEach, describe, expect, test, vi } from 'vitest'
import * as z from 'zod'
import { ApiClient } from '../src/lib/api-client.js'
import { AppError } from '../src/lib/errors.js'

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>

const healthy: Handler = () => Response.json({ status: 'ok' })
const schema = z.object({ name: z.string() })

/** Behaves like a server that never answers: it only ends when the request is aborted. */
const hangs: Handler = (_url, { signal }) =>
  new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)))

let health: ReturnType<typeof vi.fn<Handler>>
let api: ReturnType<typeof vi.fn<Handler>>
let logs: unknown[]

beforeEach(() => {
  health = vi.fn(healthy)
  api = vi.fn<Handler>(() => Response.json({ name: 'Ada' }))
  logs = []
})

function createClient(timing = {}) {
  const log = (...entry: unknown[]) => void logs.push(entry)
  return new ApiClient({
    appName: 'TestApp',
    baseUrl: 'https://app.test',
    headers: { 'X-Session-Id': 'secret-session' },
    logger: { info: log, error: log },
    timing: { wakeTimeoutMs: 60, retryDelayMs: 1, requestTimeoutMs: 40, ...timing },
    fetch: async (input, init = {}) => {
      const url = new URL(String(input))
      return url.pathname === '/api/health' ? health(url, init) : api(url, init)
    },
  })
}

/** Runs a call that must fail, and returns its AppError. */
async function failure(call: Promise<unknown>): Promise<AppError> {
  const error = await call.then(
    () => undefined,
    (reason: unknown) => reason,
  )
  expect(error).toBeInstanceOf(AppError)
  return error as AppError
}

describe('a normal call', () => {
  test('sends the body and headers, and returns the checked answer', async () => {
    const data = await createClient().json({ method: 'POST', path: '/api/things', body: { a: 1 }, schema })

    expect(data).toEqual({ name: 'Ada' })
    const [url, init] = api.mock.calls[0]!
    expect(url.href).toBe('https://app.test/api/things')
    expect(init).toMatchObject({
      method: 'POST',
      body: '{"a":1}',
      headers: { 'Content-Type': 'application/json', 'X-Session-Id': 'secret-session' },
    })
  })

  test('never logs headers, bodies or answers', async () => {
    await createClient().json({ method: 'POST', path: '/x', body: { cv: 'private text' }, schema })

    expect(logs).not.toHaveLength(0)
    expect(JSON.stringify(logs)).not.toMatch(/secret-session|private text|Ada/)
  })

  test('an answer with the wrong shape is reported without its values', async () => {
    api.mockImplementation(() => Response.json({ name: 12345 }))

    const error = await failure(createClient().json({ path: '/x', schema }))

    expect(error.kind).toBe('bad_response')
    expect(JSON.stringify(logs)).toContain('"fields":"name"')
    expect(JSON.stringify(logs) + error.message).not.toContain('12345')
  })
})

describe('waking the app up', () => {
  test('waits until the health check passes, then makes the call once', async () => {
    health
      .mockImplementationOnce(() => new Response('Bad gateway', { status: 502 }))
      .mockImplementationOnce(() => Promise.reject(new TypeError('fetch failed')))

    await createClient().json({ path: '/x', schema })

    expect(health).toHaveBeenCalledTimes(3)
    expect(api).toHaveBeenCalledTimes(1)
  })

  test('checks health only once while the app is in use', async () => {
    const client = createClient()

    await client.json({ path: '/x', schema })
    await client.json({ path: '/x', schema })

    expect(health).toHaveBeenCalledTimes(1)
  })

  test('checks health again after a quiet period', async () => {
    const client = createClient({ awakeForMs: 0 })

    await client.json({ path: '/x', schema })
    await client.json({ path: '/x', schema })

    expect(health).toHaveBeenCalledTimes(2)
  })

  test.each([
    ['answers with errors', () => new Response('', { status: 503 })],
    ['does not answer', hangs],
  ])('gives up with a clear message when the app %s', async (_name, handler: Handler) => {
    health.mockImplementation(handler)

    const error = await failure(createClient().json({ method: 'POST', path: '/x', schema }))

    expect(error.kind).toBe('waking_up')
    expect(error.message).toMatch(/TestApp is waking up.*Nothing was submitted.*30 seconds/)
    expect(api).not.toHaveBeenCalled()
  })

  test('does not wait when the app refuses, for example in a blocked region', async () => {
    health.mockImplementation(() =>
      Response.json({ code: 'region_blocked', message: 'Not offered here.', retry_at: null }, { status: 451 }),
    )

    const error = await failure(createClient().json({ path: '/x', schema }))

    expect(error).toMatchObject({ kind: 'rejected', status: 451, message: 'TestApp says: Not offered here.' })
    expect(health).toHaveBeenCalledTimes(1)
  })
})

describe('retries', () => {
  test('repeats a read after a connection problem', async () => {
    api
      .mockImplementationOnce(() => Promise.reject(new TypeError('fetch failed')))
      .mockImplementationOnce(() => new Response('', { status: 502 }))

    await expect(createClient().json({ path: '/x', schema })).resolves.toEqual({ name: 'Ada' })
    expect(api).toHaveBeenCalledTimes(3)
  })

  test.each([
    ['a dropped connection', () => Promise.reject(new TypeError('fetch failed'))],
    ['a gateway error', () => new Response('', { status: 502 })],
    [
      "the website proxy's own error",
      () => Response.json({ code: 'network', message: 'The server is not answering.' }, { status: 502 }),
    ],
  ])('never repeats a write after %s', async (_name, handler: Handler) => {
    api.mockImplementation(handler)

    const error = await failure(createClient().json({ method: 'POST', path: '/x', schema }))

    expect(error.kind).toBe('unreachable')
    expect(error.message).toContain('check for a saved result')
    expect(api).toHaveBeenCalledTimes(1)
  })

  test('does not repeat a read when the app itself explained the problem', async () => {
    api.mockImplementation(() => Response.json({ detail: 'The server is busy.' }, { status: 503 }))

    const error = await failure(createClient().json({ path: '/x', schema }))

    expect(error).toMatchObject({ kind: 'app_error', message: 'TestApp says: The server is busy.' })
    expect(api).toHaveBeenCalledTimes(1)
  })
})

describe('timeouts and cancelling', () => {
  test('a write that takes too long is not repeated, and the message says it may still finish', async () => {
    api.mockImplementation(hangs)

    const error = await failure(createClient().json({ method: 'POST', path: '/x', schema }))

    expect(error.kind).toBe('timeout')
    expect(error.message).toContain('may still finish')
    expect(api).toHaveBeenCalledTimes(1)
  })

  test('stops when the client cancels the call', async () => {
    api.mockImplementation(hangs)
    const controller = new AbortController()

    const client = createClient({ requestTimeoutMs: 5_000 })
    const call = failure(client.json({ path: '/x', schema, signal: controller.signal }))
    await vi.waitFor(() => expect(api).toHaveBeenCalled())
    controller.abort()

    expect((await call).kind).toBe('cancelled')
    expect(api).toHaveBeenCalledTimes(1)
  })
})

describe("the apps' error answers", () => {
  test.each([
    {
      name: 'Jobviously: a text message',
      response: () => Response.json({ detail: 'No profile saved yet.' }, { status: 404 }),
      kind: 'rejected',
      message: 'TestApp says: No profile saved yet.',
    },
    {
      name: 'Jobviously: a list of field problems, without the rejected value',
      response: () =>
        Response.json(
          { detail: [{ loc: ['body', 'title'], msg: 'Field required', input: 'private' }] },
          { status: 422 },
        ),
      kind: 'rejected',
      message: 'TestApp says: title: Field required',
    },
    {
      name: 'Jobviously: a limit with a Retry-After header',
      response: () =>
        Response.json({ detail: 'Slow down.' }, { status: 429, headers: { 'Retry-After': '600' } }),
      kind: 'rate_limited',
      message: 'TestApp says: Slow down. Try again in about 10 minutes.',
    },
    {
      name: 'Delete Your GitHub: a limit with a retry_at time',
      response: () =>
        Response.json(
          {
            code: 'github_rate_limited',
            message: 'GitHub limit reached.',
            retry_at: new Date(Date.now() + 30 * 60_000).toISOString(),
          },
          { status: 503 },
        ),
      kind: 'app_error',
      message: 'TestApp says: GitHub limit reached. Try again in about 30 minutes.',
    },
    {
      name: 'an error page instead of JSON',
      response: () => new Response('<html>Traceback...</html>', { status: 500 }),
      kind: 'app_error',
      message: 'TestApp answered with an error (status 500).',
    },
  ])('$name', async ({ response, kind, message }) => {
    api.mockImplementation(response)

    const error = await failure(createClient().json({ path: '/x', schema }))

    expect(error.kind).toBe(kind)
    expect(error.message).toBe(message)
  })
})

test('file() returns the answer as it is, with its headers, and explains errors like json()', async () => {
  const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0xff, 0x00])
  api.mockReturnValueOnce(
    new Response(bytes, { headers: { 'Content-Type': 'application/pdf', 'X-Page-Count': '1' } }),
  )
  const { body, headers } = await createClient().file({ path: '/api/pdf' })
  expect(body.equals(bytes)).toBe(true)
  expect(headers.get('x-page-count')).toBe('1')

  api.mockReturnValueOnce(Response.json({ detail: 'Job not found.' }, { status: 404 }))
  const error = await failure(createClient().file({ path: '/api/pdf' }))
  expect(error).toMatchObject({ kind: 'rejected', message: 'TestApp says: Job not found.' })
})
