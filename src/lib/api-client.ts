import { setTimeout as sleep } from 'node:timers/promises'
import * as z from 'zod'
import { AppError } from './errors.js'
import type { Logger } from './logger.js'

export interface ApiClientOptions {
  /** The app's name, as used in messages to the assistant. */
  appName: string
  baseUrl: string
  /** Sent with every request except the health check. */
  headers?: Record<string, string>
  logger: Logger
  /** Replaced in tests. */
  fetch?: typeof fetch
  /** Shortened in tests. */
  timing?: Partial<typeof DEFAULT_TIMING>
}

export interface ApiRequest {
  method?: 'GET' | 'POST' | 'PUT'
  path: string
  body?: unknown
  timeoutMs?: number
  /** Aborts the request when the client cancels the tool call. */
  signal?: AbortSignal
}

export interface JsonRequest<T> extends ApiRequest {
  /** What the answer must look like. */
  schema: z.ZodType<T>
}

const DEFAULT_TIMING = {
  // Waking takes about 35 seconds. Many MCP clients give up on a call after 60, so stop before that.
  wakeTimeoutMs: 45_000,
  // Render puts a free server to sleep after 15 quiet minutes. Within 10, skip the health check.
  awakeForMs: 10 * 60_000,
  retryDelayMs: 2_000,
  requestTimeoutMs: 30_000,
}

const READ_ATTEMPTS = 3
const MAX_MESSAGE_LENGTH = 400

const healthSchema = z.object({ status: z.literal('ok') })

// The error formats of the two apps. Jobviously (FastAPI) sends `detail`, as text or as a list of
// field problems. Delete Your GitHub sends `code`, `message` and `retry_at`.
const errorBodySchema = z.object({
  detail: z
    .union([
      z.string(),
      z.array(z.object({ loc: z.array(z.union([z.string(), z.number()])), msg: z.string() })),
    ])
    .optional()
    .catch(undefined),
  code: z.string().optional().catch(undefined),
  message: z.string().optional().catch(undefined),
  retry_at: z.string().nullish().catch(undefined),
})

interface Answer {
  status: number
  ok: boolean
  body: Buffer
  /** The parsed JSON, or undefined when the answer was not JSON. */
  json: unknown
  headers: Headers
}

/** Calls one app's REST API, and copes with the app being asleep. Every failure it throws is an AppError. */
export class ApiClient {
  readonly #options: ApiClientOptions
  readonly #fetch: typeof fetch
  readonly #timing: typeof DEFAULT_TIMING
  #lastAnswerAt = Number.NEGATIVE_INFINITY

  constructor(options: ApiClientOptions) {
    this.#options = options
    this.#fetch = options.fetch ?? fetch
    this.#timing = { ...DEFAULT_TIMING, ...options.timing }
  }

  async json<T>(request: JsonRequest<T>): Promise<T> {
    const answer = await this.#request(request)
    const parsed = request.schema.safeParse(answer.json)
    if (!parsed.success) {
      // Log where the answer was wrong, but not the values: they may be personal.
      const fields = parsed.error.issues.slice(0, 5).map((issue) => issue.path.join('.') || '(whole answer)')
      this.#options.logger.error('bad_response', { app: this.#options.appName, fields: fields.join(', ') })
      throw new AppError(
        'bad_response',
        `${this.#options.appName} sent an answer hire-me-mcp does not understand. ` +
          'The app may have changed. Trying again is unlikely to help.',
        answer.status,
      )
    }
    return parsed.data
  }

  /** For answers that are files, such as a PDF. */
  async file(request: ApiRequest): Promise<{ body: Buffer; headers: Headers }> {
    const { body, headers } = await this.#request(request)
    return { body, headers }
  }

  async #request(request: ApiRequest): Promise<Answer> {
    await this.#wake(request.signal)
    const answer = await this.#sendWithRetries(request)
    if (!answer.ok) throw this.#refusal(answer, request.method)
    return answer
  }

  /** Waits until the app answers its health check. Does nothing if the app answered recently. */
  async #wake(signal?: AbortSignal): Promise<void> {
    const { wakeTimeoutMs, awakeForMs, retryDelayMs } = this.#timing
    if (performance.now() - this.#lastAnswerAt < awakeForMs) return

    const deadline = performance.now() + wakeTimeoutMs
    for (;;) {
      const remaining = deadline - performance.now()
      if (remaining <= 0) break
      try {
        // Render holds this request while the server starts, so allow it all the time that is left.
        const answer = await this.#send('GET', '/api/health', { timeoutMs: remaining, signal, isHealth: true })
        if (answer.ok && healthSchema.safeParse(answer.json).success) return
        // A 4xx is a real refusal (a blocked region, for example). Waiting would not change it.
        if (answer.status >= 400 && answer.status < 500) throw this.#refusal(answer)
      } catch (error) {
        if (!isTemporary(error)) throw error
      }
      await pause(Math.min(retryDelayMs, Math.max(deadline - performance.now(), 0)), signal)
    }
    throw new AppError(
      'waking_up',
      `${this.#options.appName} is waking up. It runs on a free server that sleeps when idle. ` +
        'Nothing was submitted. Wait 30 seconds, then make the same call again.',
    )
  }

  async #sendWithRetries(request: ApiRequest): Promise<Answer> {
    const { method = 'GET', path, body, signal } = request
    const timeoutMs = request.timeoutMs ?? this.#timing.requestTimeoutMs
    // Only reads are repeated. A repeated write could create duplicates or spend the AI quota twice.
    const attempts = method === 'GET' ? READ_ATTEMPTS : 1

    for (let attempt = 1; ; attempt++) {
      const isLast = attempt >= attempts
      try {
        const answer = await this.#send(method, path, { body, timeoutMs, signal })
        if (isLast || !isGatewayProblem(answer)) return answer
      } catch (error) {
        // A read that timed out already used up its time, so only connection problems are worth repeating.
        if (isLast || !(error instanceof AppError) || error.kind !== 'unreachable') throw error
      }
      await pause(this.#timing.retryDelayMs, signal)
    }
  }

  async #send(
    method: string,
    path: string,
    options: { body?: unknown; timeoutMs: number; signal?: AbortSignal | undefined; isHealth?: boolean },
  ): Promise<Answer> {
    const { appName, baseUrl, headers, logger } = this.#options
    const { body: data, timeoutMs, signal, isHealth = false } = options
    const timeout = AbortSignal.timeout(Math.ceil(timeoutMs))
    const started = performance.now()
    const log = (result: string | number) =>
      logger.info('api_call', { app: appName, method, path, result, ms: Math.round(performance.now() - started) })

    try {
      const response = await this.#fetch(new URL(path, baseUrl), {
        method,
        headers: {
          Accept: 'application/json, */*;q=0.5',
          ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(isHealth ? {} : headers),
        },
        body: data === undefined ? null : JSON.stringify(data),
        // Following a redirect could hand our private headers to another site.
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
      const body = Buffer.from(await response.arrayBuffer())
      const answer: Answer = {
        status: response.status,
        ok: response.ok,
        body,
        json: isFile(response) ? undefined : parseJson(body.toString()),
        headers: response.headers,
      }
      if (answer.ok) this.#lastAnswerAt = performance.now()
      // The app may have gone back to sleep, so check its health before the next call.
      else if (isGatewayProblem(answer)) this.#lastAnswerAt = Number.NEGATIVE_INFINITY
      log(response.status)
      return answer
    } catch {
      if (signal?.aborted) {
        log('cancelled')
        throw cancelled()
      }
      this.#lastAnswerAt = Number.NEGATIVE_INFINITY
      if (timeout.aborted) {
        log('timeout')
        const advice =
          method === 'GET'
            ? 'Try again in a minute.'
            : 'It may still finish in the background, so check for a saved result before trying again.'
        throw new AppError('timeout', `${appName} took too long to answer. ${advice}`)
      }
      log('unreachable')
      throw this.#unreachable(method)
    }
  }

  #unreachable(method: string, status?: number): AppError {
    const advice =
      method === 'GET'
        ? 'Try again in a minute.'
        : 'It is unclear whether the request went through, so check for a saved result before trying again.'
    return new AppError('unreachable', `${this.#options.appName} could not be reached. ${advice}`, status)
  }

  /** Explains an error answer, using the app's own message when it sent one. */
  #refusal(answer: Answer, method = 'GET'): AppError {
    const { appName } = this.#options
    const { status } = answer
    if (isGatewayProblem(answer)) return this.#unreachable(method, status)

    const body = errorBodySchema.safeParse(answer.json).data
    const said = appMessage(body)
    const message = said ? `${appName} says: ${said}` : `${appName} answered with an error (status ${status}).`
    const wait = secondsToWait(answer.headers.get('retry-after'), body?.retry_at)
    // Some messages already say when to try again.
    const advice = wait === undefined || /try again/i.test(said ?? '') ? '' : ` Try again in about ${describeWait(wait)}.`
    const kind = status === 429 ? 'rate_limited' : status >= 500 ? 'app_error' : 'rejected'
    return new AppError(kind, message + advice, status)
  }
}

/** True when a proxy answered instead of the app, which usually means the app is asleep or restarting. */
function isGatewayProblem({ status, json }: Answer): boolean {
  if (status !== 502 && status !== 503 && status !== 504) return false
  const body = errorBodySchema.safeParse(json).data
  // 'network' is what Delete Your GitHub's own proxy sends when its server does not answer.
  return appMessage(body) === undefined || body?.code === 'network'
}

function isTemporary(error: unknown): boolean {
  return error instanceof AppError && (error.kind === 'unreachable' || error.kind === 'timeout')
}

function appMessage(body: z.infer<typeof errorBodySchema> | undefined): string | undefined {
  const { detail, message } = body ?? {}
  const text = Array.isArray(detail)
    ? detail.map(({ loc, msg }) => `${loc.filter((part) => part !== 'body').join('.')}: ${msg}`).join('; ')
    : (detail ?? message)
  if (!text) return undefined
  return text.length > MAX_MESSAGE_LENGTH ? `${text.slice(0, MAX_MESSAGE_LENGTH)}…` : text
}

function secondsToWait(retryAfter: string | null, retryAt?: string | null): number | undefined {
  const seconds = retryAfter ? Number(retryAfter) : retryAt ? (Date.parse(retryAt) - Date.now()) / 1000 : NaN
  return Number.isFinite(seconds) ? Math.max(Math.ceil(seconds), 1) : undefined
}

function describeWait(seconds: number): string {
  if (seconds < 90) return `${seconds} second${seconds === 1 ? '' : 's'}`
  const minutes = Math.ceil(seconds / 60)
  return minutes < 90 ? `${minutes} minutes` : `${Math.ceil(minutes / 60)} hours`
}

/** Files are not worth trying to read as JSON. */
function isFile({ headers }: Response): boolean {
  return /^application\/(pdf|x-tex)/.test(headers.get('content-type') ?? '')
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function cancelled(): AppError {
  return new AppError('cancelled', 'The call was cancelled.')
}

async function pause(ms: number, signal?: AbortSignal): Promise<void> {
  try {
    await sleep(ms, undefined, signal ? { signal } : {})
  } catch {
    throw cancelled()
  }
}
