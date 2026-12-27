import { createHash, timingSafeEqual } from 'node:crypto'
import type { RequestHandler } from 'express'
import type { RateLimiter } from './rate-limiter.js'

const sha256 = (text: string) => createHash('sha256').update(text).digest()

/** Lets web pages call the server only if their address is on the list. Programs that are not browsers send no Origin. */
export function allowOrigins(origins: string[]): RequestHandler {
  return (req, res, next) => {
    const { origin } = req.headers
    if (origin === undefined) return next()
    res.vary('Origin')
    if (!origins.includes(origin)) {
      res.status(403).json({ error: 'This website may not use this server.' })
      return
    }
    res.set({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Expose-Headers': 'Retry-After, WWW-Authenticate' })
    if (req.method !== 'OPTIONS') return next()
    // The browser asks first which headers it may send. The key check still protects the real request.
    res
      .set({
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': req.get('Access-Control-Request-Headers') ?? '',
        'Access-Control-Max-Age': '3600',
      })
      .sendStatus(204)
  }
}

export function limitRequests(limiter: RateLimiter): RequestHandler {
  return (req, res, next) => {
    const wait = limiter.hit(req.ip ?? 'unknown')
    if (wait === 0) return next()
    res
      .status(429)
      .set('Retry-After', String(wait))
      .json({ error: `Too many requests. Try again in ${wait} seconds.` })
  }
}

/** Checks `Authorization: Bearer <key>`. */
export function requireApiKey(apiKey: string): RequestHandler {
  const expected = sha256(apiKey)
  return (req, res, next) => {
    const [, sent = ''] = /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? '') ?? []
    // Compares hashes in constant time, so response times give no hints about the key.
    if (timingSafeEqual(sha256(sent), expected)) return next()
    res
      .status(401)
      .set('WWW-Authenticate', 'Bearer')
      .json({ error: 'Send the API key in this header: Authorization: Bearer <key>' })
  }
}
