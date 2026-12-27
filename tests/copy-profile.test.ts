import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { copyProfile } from '../scripts/copy-profile.js'

const BROWSER = 'browser-code'
// The unknown field stands for anything Jobviously may add later: it must be copied too.
const profile = { contact: { name: 'Ada' }, experience: [{ id: 'e1', bullets: [] }], something_new: [1] }

let folder: string
let envFile: string
let saved: Map<string, unknown>
let isUploadBroken: boolean
const logger = { info: vi.fn(), error: vi.fn() }

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'hire-me-test-'))
  envFile = join(folder, '.env')
  saved = new Map([[BROWSER, profile]])
  isUploadBroken = false
})

afterEach(() => rmSync(folder, { recursive: true }))

/** A small Jobviously: one profile per session code. */
const fakeFetch: typeof fetch = async (input, init) => {
  if (new URL(String(input)).pathname === '/api/health') return Response.json({ status: 'ok' })
  const code = new Headers(init?.headers).get('x-session-id')!
  if (init?.method === 'PUT') {
    if (isUploadBroken) return Response.json({ detail: 'Broken.' }, { status: 500 })
    saved.set(code, JSON.parse(String(init.body)))
  }
  return saved.has(code)
    ? Response.json(saved.get(code))
    : Response.json({ detail: 'No profile saved yet.' }, { status: 404 })
}

const copy = (browserCode = BROWSER, ownCode?: string) =>
  copyProfile({ browserCode, ownCode, envFile, baseUrl: 'https://jobs.test', logger, fetch: fakeFetch })

const savedCode = () => /^JOBVIOUSLY_SESSION_ID=(.+)$/m.exec(readFileSync(envFile, 'utf8'))?.[1]

test('copies the whole profile into a new session, and saves only the new code', async () => {
  writeFileSync(envFile, 'OTHER=1\nJOBVIOUSLY_SESSION_ID=\n', { mode: 0o644 })

  await copy()

  const code = savedCode()!
  expect(code).not.toBe(BROWSER)
  expect(saved.get(code)).toEqual(profile)
  const env = readFileSync(envFile, 'utf8')
  expect(env).toBe(`OTHER=1\nJOBVIOUSLY_SESSION_ID=${code}\n`)
  expect(statSync(envFile).mode & 0o777).toBe(0o600)
  expect(JSON.stringify([logger.info.mock.calls, logger.error.mock.calls])).not.toMatch(
    new RegExp(`${BROWSER}|${code}`),
  )
})

test('a second run updates the copy in the same session', async () => {
  await copy()
  const code = savedCode()!
  saved.set(BROWSER, { contact: { name: 'Ada Lovelace' } })

  await copy(BROWSER, code)

  expect(savedCode()).toBe(code)
  expect(saved.get(code)).toEqual({ contact: { name: 'Ada Lovelace' } })
  expect(saved.size).toBe(2)
})

test('keeps the new code when the upload fails, so the next run can use it', async () => {
  isUploadBroken = true

  await expect(copy()).rejects.toThrow('Broken.')

  expect(savedCode()).toBeDefined()
})

test.each([
  ['not a code!', undefined, 'not a Jobviously code'],
  ['own-code-1', 'own-code-1', "hire-me-mcp's own code"],
  ['unknown-code', undefined, 'no saved profile'],
])('explains the problem with %j and changes nothing', async (browserCode, ownCode, message) => {
  await expect(copy(browserCode, ownCode)).rejects.toThrow(message)

  expect(() => statSync(envFile)).toThrow()
  expect(saved.size).toBe(1)
})
