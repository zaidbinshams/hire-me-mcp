import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { parseConfig } from '../src/config.js'

test('uses the live app when nothing is set', () => {
  expect(parseConfig({}).GITHUB_REVIEW_URL).toBe('https://deleteyourgithub.pages.dev')
  expect(parseConfig({ GITHUB_REVIEW_URL: '' }).GITHUB_REVIEW_URL).toBe('https://deleteyourgithub.pages.dev')
})

test('names a wrong setting without showing its value', () => {
  const parse = () => parseConfig({ GITHUB_REVIEW_URL: 'my-secret' })

  expect(parse).toThrow(/GITHUB_REVIEW_URL/)
  expect(parse).not.toThrow(/my-secret/)
})

test('the Jobviously code is optional, and a wrong one is not shown', () => {
  expect(parseConfig({}).JOBVIOUSLY_SESSION_ID).toBeUndefined()
  expect(parseConfig({ JOBVIOUSLY_SESSION_ID: 'abcd-1234' }).JOBVIOUSLY_SESSION_ID).toBe('abcd-1234')

  const parse = () => parseConfig({ JOBVIOUSLY_SESSION_ID: 'my secret' })
  expect(parse).toThrow(/JOBVIOUSLY_SESSION_ID.*npm run setup/)
  expect(parse).not.toThrow(/my secret/)
})

test('the resume folder defaults to Downloads and must be a full path', () => {
  expect(parseConfig({}).RESUME_FOLDER).toBe(join(homedir(), 'Downloads'))
  expect(parseConfig({ RESUME_FOLDER: '~/cv' }).RESUME_FOLDER).toBe(join(homedir(), 'cv'))
  expect(() => parseConfig({ RESUME_FOLDER: 'cv' })).toThrow(/RESUME_FOLDER.*full path/)
})

test('checks the settings of the hosted version', () => {
  expect(parseConfig({})).toMatchObject({ HOST: '127.0.0.1', PORT: 3000, ALLOWED_ORIGINS: [], TRUSTED_PROXY_HOPS: 0 })
  expect(parseConfig({ PORT: '10000', ALLOWED_ORIGINS: 'https://a.com, http://localhost:6274' })).toMatchObject({
    PORT: 10000,
    ALLOWED_ORIGINS: ['https://a.com', 'http://localhost:6274'],
  })
  expect(() => parseConfig({ ALLOWED_ORIGINS: 'https://a.com/' })).toThrow(/ALLOWED_ORIGINS/)
  expect(() => parseConfig({ ALLOWED_ORIGINS: '*' })).toThrow(/ALLOWED_ORIGINS/)

  const parse = () => parseConfig({ MCP_API_KEY: 'short-key' })
  expect(parse).toThrow(/MCP_API_KEY.*32/)
  expect(parse).not.toThrow(/short-key/)
})
