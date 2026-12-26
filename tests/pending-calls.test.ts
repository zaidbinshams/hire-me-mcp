import { expect, test, vi } from 'vitest'
import { PendingCalls } from '../src/lib/pending-calls.js'

test('returns quick work directly, and starts again next time', async () => {
  const calls = new PendingCalls<string>()
  const start = vi.fn(async () => 'result')

  expect(await calls.run('a', start)).toEqual({ done: true, value: 'result' })
  expect(await calls.run('a', start)).toEqual({ done: true, value: 'result' })
  expect(start).toHaveBeenCalledTimes(2)
})

test('a second call collects slow work instead of starting it again', async () => {
  const calls = new PendingCalls<string>({ waitMs: 10 })
  const work = Promise.withResolvers<string>()
  const start = vi.fn(() => work.promise)

  expect(await calls.run('a', start)).toEqual({ done: false })
  work.resolve('result') // finishes while nobody is waiting
  expect(await calls.run('a', start)).toEqual({ done: true, value: 'result' })
  expect(start).toHaveBeenCalledTimes(1)
})

test('a failure while nobody is waiting is reported to the next call, once', async () => {
  const calls = new PendingCalls<string>({ waitMs: 10 })
  const work = Promise.withResolvers<string>()
  const start = vi.fn(() => work.promise)

  await calls.run('a', start)
  work.reject(new Error('failed'))
  await expect(calls.run('a', start)).rejects.toThrow('failed')

  start.mockResolvedValue('second try')
  expect(await calls.run('a', start)).toEqual({ done: true, value: 'second try' })
})

test('forgets a result that nobody collects', async () => {
  const calls = new PendingCalls<string>({ waitMs: 5, keepMs: 5 })
  const work = Promise.withResolvers<string>()
  await calls.run('a', () => work.promise)
  work.resolve('old')
  await new Promise((resolve) => setTimeout(resolve, 50))

  expect(await calls.run('a', async () => 'new')).toEqual({ done: true, value: 'new' })
})
