import type { Client } from '@modelcontextprotocol/client'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createJobviouslyClient } from '../src/clients/jobviously.js'
import { PendingCalls } from '../src/lib/pending-calls.js'
import { connect, textOf } from './helpers.js'

const job = (id: string, title: string) => ({ id, title, company: 'Acme', created_at: 'x', updated_at: 'x' })
const summary = (id: string, created_at: string) => ({
  id,
  job_id: 'x',
  created_at,
  bullets_reworded: 2,
  overview: 'Focus on APIs.',
})

const bullet = { id: 'b1', text: 'Built APIs.', original: 'Built APIs.', changed: false, reason: '', reordered: false }
const savedVersion = {
  id: 'v1',
  job_id: 'job1',
  created_at: '2026-12-01T00:00:00Z',
  resume: {
    overview: 'Focus on APIs.',
    experience: [
      {
        id: 'e1',
        heading: 'Intern, Acme',
        meta: '2025',
        moved_from: null,
        reordered: false,
        bullets: [bullet, { ...bullet, text: 'Built REST APIs.', changed: true, reason: 'The job asks for REST.' }],
      },
    ],
    additional_experience: [],
    leadership: [],
    projects: [],
    skill_groups: [{ category: 'Languages', skills: ['Python'] }],
    job_skills: ['REST'],
    achievements: [],
    certifications: [],
    dropped: [{ section: 'Projects', label: 'Old game' }],
    rejected: [{ entry: 'Intern', original: 'a', proposed: 'b', problems: ['New number'] }],
    warnings: [],
  },
}

/** Answers by path. Anything else gets the app's own 404. */
let answers: Record<string, () => Response | Promise<Response>>
const requests = vi.fn<(path: string, headers: Headers) => void>()
let client: Client

beforeEach(async () => {
  requests.mockReset()
  answers = {
    '/api/jobs': () => Response.json([job('job2', 'Backend'), job('job1', 'Frontend')]),
    '/api/jobs/job1/tailorings': () =>
      Response.json([summary('v3', '2026-12-03T00:00:00.5Z'), summary('v1', '2026-12-01T00:00:00Z')]),
    '/api/jobs/job2/tailorings': () => Response.json([summary('v2', '2026-12-02T00:00:00Z')]),
    '/api/jobs/job1/tailorings/v1': () => Response.json(savedVersion),
    '/api/jobs/job1/tailoring/latex?version=v1': () =>
      new Response('\\documentclass{article}', { headers: { 'X-Page-Count': '1' } }),
  }
  const jobviouslyClient = createJobviouslyClient(
    {
      baseUrl: 'https://jobs.test',
      logger: { info: vi.fn(), error: vi.fn() },
      fetch: async (input, init) => {
        const { pathname, search } = new URL(String(input))
        if (pathname === '/api/health') return Response.json({ status: 'ok' })
        requests(pathname + search, new Headers(init?.headers))
        return answers[pathname + search]?.() ?? Response.json({ detail: 'Job not found.' }, { status: 404 })
      },
    },
    'own-session',
  )
  client = await connect({ jobviouslyClient, pendingVersions: new PendingCalls({ waitMs: 200 }) })
})

const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args })

describe('list_resume_versions', () => {
  test('lists the versions of all jobs, newest first', async () => {
    const result = await call('list_resume_versions')

    expect(result.structuredContent).toMatchObject({
      total_versions: 3,
      versions: [{ version_id: 'v3' }, { version_id: 'v2', job_title: 'Backend' }, { version_id: 'v1' }],
    })
    expect(JSON.parse(textOf(result)).versions[0]).toEqual({
      version_id: 'v3',
      job_id: 'job1',
      job_title: 'Frontend',
      company: 'Acme',
      created_at: '2026-12-03T00:00:00.5Z',
      bullets_reworded: 2,
      overview: 'Focus on APIs.',
    })
    expect(requests.mock.calls.every(([, headers]) => headers.get('x-session-id') === 'own-session')).toBe(true)
  })

  test('limit shortens the list but not the total', async () => {
    const { structuredContent } = await call('list_resume_versions', { limit: 1 })

    expect(structuredContent).toMatchObject({ total_versions: 3, versions: [{ version_id: 'v3' }] })
    expect((structuredContent as { versions: unknown[] }).versions).toHaveLength(1)
  })

  test('job_id asks only about that job', async () => {
    const { structuredContent } = await call('list_resume_versions', { job_id: 'job2' })

    expect(structuredContent).toMatchObject({ total_versions: 1, versions: [{ version_id: 'v2' }] })
    expect(requests).not.toHaveBeenCalledWith('/api/jobs/job1/tailorings', expect.anything())
  })

  test('an unknown job_id is an error, not an empty list', async () => {
    const result = await call('list_resume_versions', { job_id: 'nope' })

    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('without job_id')
  })

  test('works when nothing is saved, or when a job is deleted meanwhile', async () => {
    delete answers['/api/jobs/job1/tailorings']
    expect((await call('list_resume_versions')).structuredContent).toMatchObject({ total_versions: 1 })

    answers['/api/jobs'] = () => Response.json([])
    expect((await call('list_resume_versions')).structuredContent).toEqual({ total_versions: 0, versions: [] })
  })
})

describe('get_resume_version', () => {
  const ids = { job_id: 'job1', version_id: 'v1' }

  test('shows what was reworded, left out and refused', async () => {
    const { structuredContent } = await call('get_resume_version', ids)

    expect(structuredContent).toMatchObject({
      version_id: 'v1',
      experience: [
        {
          heading: 'Intern, Acme',
          details: '2025',
          bullets: [
            { text: 'Built APIs.', reworded_from: null, reason: null },
            { text: 'Built REST APIs.', reworded_from: 'Built APIs.', reason: 'The job asks for REST.' },
          ],
        },
      ],
      left_out: [{ section: 'Projects', label: 'Old game' }],
      refused_rewordings: [{ problems: ['New number'] }],
      latex: null,
      page_count: null,
    })
    expect(requests).toHaveBeenCalledTimes(1)
  })

  test('adds the LaTeX source when asked', async () => {
    const { structuredContent } = await call('get_resume_version', { ...ids, include_latex: true })

    expect(structuredContent).toMatchObject({ latex: '\\documentclass{article}', page_count: 1 })
  })

  test('a slow LaTeX build is collected by calling again', async () => {
    const latex = Promise.withResolvers<Response>()
    const build = vi.fn(() => latex.promise)
    answers['/api/jobs/job1/tailoring/latex?version=v1'] = build
    const args = { ...ids, include_latex: true }

    expect(textOf(await call('get_resume_version', args))).toContain('call get_resume_version again')
    latex.resolve(new Response('source'))
    // Jobviously leaves the page count out when it could not build the PDF.
    expect((await call('get_resume_version', args)).structuredContent).toMatchObject({
      latex: 'source',
      page_count: null,
    })
    expect(build).toHaveBeenCalledTimes(1)
  })

  test("passes on the app's message for an unknown version", async () => {
    const result = await call('get_resume_version', { ...ids, version_id: 'nope' })

    expect(result.isError).toBe(true)
    expect(textOf(result)).toBe('Jobviously says: Job not found.')
  })

  test.each(['../profile', 'a/b', 'a?b', ''])('refuses %j as an id before calling the app', async (version_id) => {
    expect((await call('get_resume_version', { ...ids, version_id })).isError).toBe(true)
    expect(requests).not.toHaveBeenCalled()
  })
})

test('without the setup, both tools say what to do', async () => {
  client = await connect({ jobviouslyClient: undefined })

  for (const result of [
    await call('list_resume_versions'),
    await call('get_resume_version', { job_id: 'job1', version_id: 'v1' }),
  ]) {
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('npm run setup')
  }
})
