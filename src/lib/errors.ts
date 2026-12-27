import type { CallToolResult } from '@modelcontextprotocol/server'
import type { Logger } from './logger.js'

export type AppErrorKind =
  | 'not_set_up' // a setting is missing
  | 'waking_up' // the free server is still starting
  | 'unreachable' // no usable answer from the app
  | 'timeout' // the app took the request but did not finish in time
  | 'still_working' // the work goes on, and the same call will collect the result
  | 'rate_limited' // too many requests
  | 'rejected' // the app refused the request (other 4xx answers)
  | 'app_error' // the app failed or a service it needs is unavailable (5xx answers)
  | 'bad_response' // the answer did not have the expected shape
  | 'cancelled' // the client cancelled the tool call

/** A failure whose message is written for the assistant: it says what happened and what to do next. */
export class AppError extends Error {
  override name = 'AppError'
  readonly kind: AppErrorKind
  /** The HTTP status, when the app answered with one. */
  readonly status: number | undefined

  constructor(kind: AppErrorKind, message: string, status?: number) {
    super(message)
    this.kind = kind
    this.status = status
  }
}

/** Turns any failure into a tool result. Unexpected errors are logged, and the assistant gets no internals. */
export function toErrorResult(error: unknown, logger: Logger): CallToolResult {
  let text = 'Something went wrong inside hire-me-mcp. Trying the same call again may not help.'
  if (error instanceof AppError) {
    text = error.message
  } else {
    logger.error('unexpected_error', { detail: error instanceof Error ? error.stack : String(error) })
  }
  return { isError: true, content: [{ type: 'text', text }] }
}
