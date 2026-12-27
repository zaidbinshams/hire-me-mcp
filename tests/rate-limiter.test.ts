import { expect, test } from 'vitest'
import { RateLimiter } from '../src/http/rate-limiter.js'

test('allows the limit per person and window, then says how long to wait', () => {
  let now = 0
  const limiter = new RateLimiter(2, 60_000, () => now)

  expect([limiter.hit('ada'), limiter.hit('ada')]).toEqual([0, 0])
  now = 15_000
  expect(limiter.hit('ada')).toBe(45)
  expect(limiter.hit('bob')).toBe(0)
  now = 60_000
  expect(limiter.hit('ada')).toBe(0)
})
