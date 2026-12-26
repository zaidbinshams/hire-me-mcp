import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ApiClient } from '../src/lib/api-client.js'
import { PendingCalls } from '../src/lib/pending-calls.js'
import { createServer } from '../src/server.js'

// Shaped like a real answer from POST /api/roasts, but shorter.
const appAnswer = {
  tone: 'honest',
  signals: { profile: { login: 'Octocat', followers: 5 }, repos: [], fetched_at: '2026-12-26T00:00:00Z' },
  scores: {
    overall: 62,
    categories: [
      { id: 'readme_quality', label: 'README quality', weight: 25, score: 40, checks: [{ id: 'c1' }] },
      { id: 'consistency', label: 'Consistency', weight: 15, score: null, checks: [] },
    ],
  },
  facts: [{ id: 'F1', kind: 'tests', repo: 'demo', tone: 'bad', text: 'raw fact' }],
  roast: {
    recruiter_view: [{ text: 'A clear focus.', fact_ids: ['F1'] }],
    roast: [{ text: 'No tests anywhere.', fact_ids: ['F1'] }],
    fixes: [
      { title: 'Add tests', reason: 'None found.', steps: 'Use Vitest.', effort: 'medium', repo: 'demo', fact_ids: ['F1'] },
    ],
    repo_feedback: [{ repo: 'demo', text: 'Nice idea.', fact_ids: ['F1'] }],
  },
  model: 'some-model',
  created_at: '2026-12-26T00:00:00Z',
  share_id: 'abc123',
  is_cached: false,
}

const reviewApi = vi.fn<(body: unknown) => Response | Promise<Response>>()
let client: Client
let handler: ReturnType<typeof createMcpHandler>

/** Connects a real MCP client to the real server. Only the app behind it is mocked. */
beforeEach(async () => {
  reviewApi.mockReset().mockImplementation(() => Response.json(appAnswer))
  const logger = { info: vi.fn(), error: vi.fn() }
  const deps = {
    logger,
    reviewSiteUrl: 'https://review.test',
    pendingReviews: new PendingCalls<never>({ waitMs: 200 }),
    reviewClient: new ApiClient({
      appName: 'Delete Your GitHub',
      baseUrl: 'https://review.test',
      logger,
      fetch: async (input, init) => {
        const { pathname } = new URL(String(input))
        if (pathname === '/api/health') return Response.json({ status: 'ok' })
        expect(`${init?.method} ${pathname}`).toBe('POST /api/roasts')
        return reviewApi(JSON.parse(String(init?.body)))
      },
    }),
  }
  handler = createMcpHandler(() => createServer(deps))
  client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode: 'auto' } })
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://test.local/mcp'), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  )
})

afterEach(async () => {
  await client.close()
  await handler.close()
})

const review = (args: Record<string, unknown>) =>
  client.callTool({ name: 'review_github_profile', arguments: args })

function textOf(result: Awaited<ReturnType<typeof review>>): string {
  const [block] = result.content
  return block?.type === 'text' ? block.text : ''
}

test('returns a compact review with a share link', async () => {
  const result = await review({ username: 'octocat' })

  expect(result.isError).toBeFalsy()
  expect(result.structuredContent).toEqual({
    username: 'Octocat',
    tone: 'honest',
    overall_score: 62,
    category_scores: [
      { category: 'README quality', score: 40 },
      { category: 'Consistency', score: null },
    ],
    first_impressions: ['A clear focus.'],
    comments: ['No tests anywhere.'],
    top_fixes: [{ title: 'Add tests', why: 'None found.', how: 'Use Vitest.', effort: 'medium', repo: 'demo' }],
    repo_feedback: [{ repo: 'demo', feedback: 'Nice idea.' }],
    reviewed_at: '2026-12-26T00:00:00Z',
    from_cache: false,
    share_url: 'https://review.test/r/abc123',
  })
  // Clients that ignore structured results still get the same data as text.
  expect(JSON.parse(textOf(result))).toEqual(result.structuredContent)
})

test('sends the defaults, and passes on the chosen options', async () => {
  await review({ username: ' octocat ' })
  await review({ username: 'octocat', tone: 'savage', refresh: true })

  expect(reviewApi.mock.calls).toEqual([
    [{ username: 'octocat', tone: 'honest', refresh: false }],
    [{ username: 'octocat', tone: 'savage', refresh: true }],
  ])
})

test('share_url is null when the app could not save the review', async () => {
  reviewApi.mockImplementation(() => Response.json({ ...appAnswer, share_id: null }))

  expect((await review({ username: 'octocat' })).structuredContent).toMatchObject({ share_url: null })
})

test.each([{ username: 'octocat', tone: 'mean' }, { username: '  ' }, {}])(
  'rejects %j before calling the app',
  async (args) => {
    expect((await review(args)).isError).toBe(true)
    expect(reviewApi).not.toHaveBeenCalled()
  },
)

test("passes on the app's explanation when a user does not exist", async () => {
  reviewApi.mockImplementation(() =>
    Response.json({ code: 'user_not_found', message: 'No such user.', retry_at: null }, { status: 404 }),
  )

  const result = await review({ username: 'nobody' })

  expect(result.isError).toBe(true)
  expect(textOf(result)).toBe('Delete Your GitHub says: No such user.')
})

test('a slow review is collected by calling again, and is requested only once', async () => {
  const answer = Promise.withResolvers<Response>()
  reviewApi.mockImplementation(() => answer.promise)

  const first = await review({ username: 'octocat' })
  expect(first.isError).toBe(true)
  expect(textOf(first)).toContain('call review_github_profile again')

  answer.resolve(Response.json(appAnswer))
  const second = await review({ username: 'Octocat' })
  expect(second.structuredContent).toMatchObject({ overall_score: 62 })
  expect(reviewApi).toHaveBeenCalledTimes(1)
})
