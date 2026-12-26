import { expect, test, vi } from 'vitest'
import { AppError, toErrorResult } from '../src/lib/errors.js'

test('passes the message of an AppError on to the assistant', () => {
  const logger = { info: vi.fn(), error: vi.fn() }

  const result = toErrorResult(new AppError('waking_up', 'Wait 30 seconds.'), logger)

  expect(result).toEqual({ isError: true, content: [{ type: 'text', text: 'Wait 30 seconds.' }] })
  expect(logger.error).not.toHaveBeenCalled()
})

test('hides an unexpected error from the assistant, but logs it', () => {
  const logger = { info: vi.fn(), error: vi.fn() }

  const result = toErrorResult(new TypeError('secret internals'), logger)

  expect(result.isError).toBe(true)
  expect(JSON.stringify(result)).not.toContain('secret internals')
  expect(JSON.stringify(logger.error.mock.calls)).toContain('secret internals')
})
