import { createHash } from 'node:crypto'
import { toNodeHandler } from '@modelcontextprotocol/node'
import { createMcpHandler } from '@modelcontextprotocol/server'
import express, { type ErrorRequestHandler, type Express, type RequestHandler } from 'express'
import type { Review } from '../clients/github-review.js'
import { createJobviouslyClient } from '../clients/jobviously.js'
import { SESSION_CODE, type Config } from '../config.js'
import { ApiClient } from '../lib/api-client.js'
import { AppError } from '../lib/errors.js'
import type { Logger } from '../lib/logger.js'
import { PendingCalls } from '../lib/pending-calls.js'
import { createServer, VERSION, type ServerDeps } from '../server.js'
import type { VersionWithLatex } from '../tools/get-resume-version.js'
import type { Tailored } from '../tools/tailor-resume.js'
import { allowOrigins, limitRequests, requireApiKey } from './protect.js'
import { RateLimiter } from './rate-limiter.js'

export const SESSION_HEADER = 'X-Jobviously-Session'

// One tool call can take a few requests, because older clients greet the server first.
const REQUESTS_PER_MINUTE = 60
// The apps count everyone on this server as one visitor: 8 tailored resumes and 10 reviews per hour for all.
// This keeps one person from using up most of that.
const AI_CALLS_PER_HOUR = 5
// Fits the longest allowed job description (20,000 characters) in any alphabet.
const MAX_BODY_BYTES = 200_000

export interface HttpAppOptions {
  config: Config
  logger: Logger
  /** Replaced in tests. */
  fetch?: typeof fetch
  requestsPerMinute?: number
  /** How long a tool call waits before it asks the client to call again. */
  waitMs?: number
}

export interface HttpApp {
  app: Express
  close(): Promise<void>
}

/** The hosted version. Many people share it, so nothing personal is kept between requests, except unfinished work. */
export function createHttpApp(options: HttpAppOptions): HttpApp {
  const { config, logger, requestsPerMinute = REQUESTS_PER_MINUTE } = options
  const depsFor = createDepsPerCaller(options)

  const mcp = createMcpHandler(
    // Called for every request, so each one gets a server that only knows its own caller.
    ({ requestInfo, authInfo }) =>
      createServer(depsFor(authInfo?.clientId ?? 'unknown', requestInfo?.headers.get(SESSION_HEADER) ?? undefined)),
    {
      maxRequestBodySize: MAX_BODY_BYTES,
      onerror: (error) => logger.error('mcp_error', { detail: error.message }),
    },
  )
  const handleMcp = toNodeHandler(mcp, { maxRequestBodySize: MAX_BODY_BYTES })

  const app = express()
  app.disable('x-powered-by')
  // Which X-Forwarded-For entry to believe. With 0, none, because anyone can send that header.
  app.set('trust proxy', config.TRUSTED_PROXY_HOPS)

  app.get('/health', (_req, res) => void res.json({ status: 'ok', version: VERSION }))

  // The order matters: cheap checks first, and the limit before the key, so nobody can guess keys quickly.
  app.use('/mcp', logRequests(logger), allowOrigins(config.ALLOWED_ORIGINS))
  app.use('/mcp', limitRequests(new RateLimiter(requestsPerMinute, 60_000)))
  if (config.MCP_API_KEY) app.use('/mcp', requireApiKey(config.MCP_API_KEY))
  app.use('/mcp', checkSessionHeader, express.json({ limit: MAX_BODY_BYTES }), refuseBatches)
  app.all('/mcp', async (req, res) => {
    // The SDK's way to tell a server who is calling. We identify callers by their address, not by a login.
    const auth = { token: '', clientId: req.ip ?? 'unknown', scopes: [] }
    await handleMcp(Object.assign(req, { auth }), res, req.body)
  })

  app.use((_req, res) => void res.status(404).json({ error: 'Not found. The MCP server is at /mcp.' }))
  app.use(handleErrors(logger))
  return { app, close: () => mcp.close() }
}

/** Returns a function that builds what the tools need for one caller. */
function createDepsPerCaller({ config, logger, fetch, waitMs }: HttpAppOptions) {
  const clientOptions = { logger, ...(fetch && { fetch }) }
  const pendingOptions = waitMs === undefined ? {} : { waitMs }
  const reviewClient = new ApiClient({
    ...clientOptions,
    appName: 'Delete Your GitHub',
    baseUrl: config.GITHUB_REVIEW_URL,
  })
  const reviews = new PendingCalls<Review>(pendingOptions)
  const tailoring = new PendingCalls<Tailored>(pendingOptions)
  const versions = new PendingCalls<VersionWithLatex>(pendingOptions)
  const aiLimiter = new RateLimiter(AI_CALLS_PER_HOUR, 3_600_000)

  return (caller: string, sessionCode: string | undefined): ServerDeps => {
    const countAiCall = () => {
      const wait = aiLimiter.hit(caller)
      if (wait === 0) return
      throw new AppError(
        'rate_limited',
        `This server allows ${AI_CALLS_PER_HOUR} AI requests per hour for each person. ` +
          `Try again in about ${Math.ceil(wait / 60)} minutes.`,
      )
    }
    // A hash, so the code itself is not kept with the unfinished work.
    const owner = sessionCode ? createHash('sha256').update(sessionCode).digest('hex') : ''
    return {
      logger,
      reviewClient,
      reviewSiteUrl: config.GITHUB_REVIEW_URL,
      // Reviews are public, so everyone may collect the same one.
      pendingReviews: reviews.forOwner('', countAiCall),
      // Never config.JOBVIOUSLY_SESSION_ID: that would show the server owner's resumes to everyone.
      jobviouslyClient: sessionCode
        ? createJobviouslyClient({ ...clientOptions, baseUrl: config.JOBVIOUSLY_URL }, sessionCode)
        : undefined,
      howToSetUp:
        'Ask the user to save a profile on https://jobviously.pages.dev, then add their Jobviously code to this ' +
        `MCP server's settings as the header ${SESSION_HEADER}. The code is secret, so they must not paste it here.`,
      pendingTailoring: tailoring.forOwner(owner, countAiCall),
      pendingVersions: versions.forOwner(owner),
      resumeFolder: undefined,
    }
  }
}

/** One line per request. No addresses, headers or contents: they are personal. */
function logRequests(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const started = performance.now()
    res.once('close', () => {
      const body = req.body as { method?: unknown; params?: { name?: unknown } } | undefined
      logger.info('http_request', {
        method: req.method,
        status: res.statusCode,
        rpc: shortText(body?.method),
        tool: shortText(body?.params?.name),
        ms: Math.round(performance.now() - started),
      })
    })
    next()
  }
}

const shortText = (value: unknown) => (typeof value === 'string' ? value.slice(0, 60) : undefined)

const checkSessionHeader: RequestHandler = (req, res, next) => {
  const code = req.get(SESSION_HEADER)
  if (code === undefined || SESSION_CODE.test(code)) return next()
  res.status(400).json({ error: `The ${SESSION_HEADER} header is not a valid Jobviously code.` })
}

/** Current MCP versions send one message per request. Several at once would get around the request limit. */
const refuseBatches: RequestHandler = (req, res, next) => {
  if (!Array.isArray(req.body)) return next()
  res.status(400).json({ error: 'Send one message per request.' })
}

/** Replaces Express's own error page, which can show internals. */
function handleErrors(logger: Logger): ErrorRequestHandler {
  return (error: { status?: unknown; stack?: string }, _req, res, next) => {
    if (res.headersSent) return next(error)
    const status = typeof error.status === 'number' ? error.status : 500
    if (status === 413) {
      res.status(413).json({ error: `The request is too large. The limit is ${MAX_BODY_BYTES / 1000} KB.` })
    } else if (status < 500) {
      res.status(status).json({ error: 'The request could not be read. Send valid JSON.' })
    } else {
      logger.error('unexpected_error', { detail: error.stack ?? String(error) })
      res.status(500).json({ error: 'Something went wrong inside hire-me-mcp.' })
    }
  }
}
