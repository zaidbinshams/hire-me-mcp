import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Client } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createJobviouslyClient } from '../src/clients/jobviously.js'
import { PendingCalls } from '../src/lib/pending-calls.js'
import { connect, textOf } from './helpers.js'

const text = 'We need a backend engineer who knows Python and Docker.'
const input = { job_title: 'Backend Engineer', company: 'Acme', job_description: text }
const job = { id: 'job1', title: 'Backend Engineer', company: 'Acme' }
const keyword = { name: 'Python', importance: 'required', mentions: 1, evidence: [], in_profile: true, choice: null }
const bullet = { text: 'Built APIs.', original: 'Built APIs.', changed: false, reason: '' }
const version = {
  id: 'v1',
  job_id: 'job1',
  created_at: '2026-12-01T00:00:00Z',
  resume: {
    overview: 'Focus on APIs.',
    experience: [
      {
        heading: 'Intern, Acme',
        meta: '',
        bullets: [bullet, { ...bullet, text: 'Built REST APIs.', changed: true, reason: 'The job asks for REST.' }],
      },
    ],
    additional_experience: [],
    leadership: [],
    projects: [],
    skill_groups: [],
    job_skills: [],
    achievements: [],
    certifications: [],
    dropped: [{ section: 'Projects', label: 'Old game' }],
    rejected: [],
    warnings: [],
  },
}

let folder: string
let client: Client
let answers: Record<string, () => Response | Promise<Response>>
const requests = vi.fn<(request: string, body?: unknown) => void>()
const requestsTo = (request: string) => requests.mock.calls.filter(([made]) => made === request)

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'hire-me-test-'))
  requests.mockReset()
  answers = {
    'GET /api/profile': () => Response.json({ contact: {} }),
    'GET /api/jobs': () => Response.json([]),
    'POST /api/jobs': () => Response.json(job, { status: 201 }),
    'GET /api/jobs/job1/analysis': () =>
      Response.json({
        score: 50,
        keywords: [
          keyword,
          { ...keyword, name: 'Docker', in_profile: false },
          { ...keyword, name: 'REST', in_profile: false, choice: 'this_job', importance: 'preferred' },
        ],
      }),
    'POST /api/jobs/job1/tailor': () => Response.json(version, { status: 201 }),
    'GET /api/jobs/job1/tailoring/pdf': () =>
      new Response('%PDF', { headers: { 'Content-Type': 'application/pdf', 'X-Page-Count': '1' } }),
    'GET /api/jobs/job1/tailoring/latex': () => new Response('\\documentclass{article}'),
  }
  client = await connectWith(folder)
})

afterEach(() => rmSync(folder, { recursive: true }))

function connectWith(resumeFolder: string | undefined): Promise<Client> {
  const jobviouslyClient = createJobviouslyClient(
    {
      baseUrl: 'https://jobs.test',
      logger: { info: vi.fn(), error: vi.fn() },
      fetch: async (url, init) => {
        const { pathname } = new URL(String(url))
        if (pathname === '/api/health') return Response.json({ status: 'ok' })
        const request = `${init?.method} ${pathname}`
        requests(request, init?.body ? JSON.parse(String(init.body)) : undefined)
        return answers[request]?.() ?? Response.json({ detail: 'Not found.' }, { status: 404 })
      },
    },
    'own-session',
  )
  return connect({ jobviouslyClient, resumeFolder, pendingTailoring: new PendingCalls({ waitMs: 300 }) })
}

const tailor = (args: Record<string, unknown> = {}) =>
  client.callTool({ name: 'tailor_resume', arguments: { ...input, ...args } })

test('saves the job, tailors it, saves the files and explains the changes', async () => {
  const result = await tailor()

  expect(result.structuredContent).toEqual({
    job_id: 'job1',
    version_id: 'v1',
    match_score: 50,
    matched_skills: [
      { name: 'Python', importance: 'required' },
      { name: 'REST', importance: 'preferred' },
    ],
    missing_skills: [{ name: 'Docker', importance: 'required' }],
    overview: 'Focus on APIs.',
    reworded_bullets: [
      { entry: 'Intern, Acme', before: 'Built APIs.', after: 'Built REST APIs.', reason: 'The job asks for REST.' },
    ],
    left_out: [{ section: 'Projects', label: 'Old game' }],
    refused_rewordings: [],
    warnings: [],
    pdf_path: join(folder, 'Resume - Backend Engineer - Acme.pdf'),
    tex_path: join(folder, 'Resume - Backend Engineer - Acme.tex'),
    page_count: 1,
    file_problems: [],
    latex: '\\documentclass{article}',
  })
  expect(readFileSync(join(folder, 'Resume - Backend Engineer - Acme.pdf'), 'utf8')).toBe('%PDF')
  expect(requests).toHaveBeenCalledWith('POST /api/jobs', { title: 'Backend Engineer', company: 'Acme', text })
})

test('include_latex: false leaves the source out of the answer but still saves the file', async () => {
  const { structuredContent } = await tailor({ include_latex: false })

  expect(structuredContent).toMatchObject({ latex: null, tex_path: expect.stringContaining('.tex') })
})

test('reuses a job that differs only in spacing and case', async () => {
  answers['GET /api/jobs'] = () => Response.json([{ ...job, title: 'backend engineer' }])
  answers['GET /api/jobs/job1'] = () => Response.json({ ...job, text: text.replaceAll(' ', '\n') })

  expect((await tailor()).isError).toBeFalsy()
  expect(requestsTo('POST /api/jobs')).toHaveLength(0)
})

test('makes a new job when the description is different', async () => {
  answers['GET /api/jobs'] = () => Response.json([{ ...job, id: 'old1' }])
  answers['GET /api/jobs/old1'] = () => Response.json({ ...job, text: 'Something else entirely.' })

  await tailor()
  expect(requestsTo('POST /api/jobs')).toHaveLength(1)
})

test('without a profile it explains the setup and leaves no job behind', async () => {
  delete answers['GET /api/profile']

  const result = await tailor()

  expect(result.isError).toBe(true)
  expect(textOf(result)).toContain('npm run setup')
  expect(requests).toHaveBeenCalledTimes(1)
})

test('a slow AI answer is collected by calling again, and is asked for only once', async () => {
  const answer = Promise.withResolvers<Response>()
  answers['POST /api/jobs/job1/tailor'] = () => answer.promise

  expect(textOf(await tailor())).toContain('call tailor_resume again')
  answer.resolve(Response.json(version))

  expect((await tailor()).structuredContent).toMatchObject({ version_id: 'v1' })
  expect(requestsTo('POST /api/jobs/job1/tailor')).toHaveLength(1)
  expect(readdirSync(folder)).toHaveLength(2)
})

test("passes on the app's message when the AI limit is reached, and does not retry", async () => {
  answers['POST /api/jobs/job1/tailor'] = () =>
    Response.json({ detail: 'Please try again in about 10 minutes.' }, { status: 429, headers: { 'Retry-After': '600' } })

  const result = await tailor()

  expect(textOf(result)).toBe('Jobviously says: Please try again in about 10 minutes.')
  expect(requestsTo('POST /api/jobs/job1/tailor')).toHaveLength(1)
})

test('a failed PDF does not hide the resume', async () => {
  answers['GET /api/jobs/job1/tailoring/pdf'] = () => Response.json({ detail: 'No PDF.' }, { status: 422 })

  const { isError, structuredContent } = await tailor()

  expect(isError).toBeFalsy()
  expect(structuredContent).toMatchObject({
    version_id: 'v1',
    pdf_path: null,
    tex_path: expect.stringContaining('.tex'),
    file_problems: ['Making the PDF failed: Jobviously says: No PDF.'],
  })
})

test('without a folder, as on a hosted server, it returns the LaTeX and builds no PDF', async () => {
  client = await connectWith(undefined)

  const { structuredContent } = await tailor()

  expect(structuredContent).toMatchObject({
    pdf_path: null,
    tex_path: null,
    latex: '\\documentclass{article}',
    file_problems: [],
  })
  expect(requestsTo('GET /api/jobs/job1/tailoring/pdf')).toHaveLength(0)
  const { tools } = await client.listTools()
  expect(tools.find(({ name }) => name === 'tailor_resume')?.description).not.toContain('on this computer')
})

test('a folder that cannot be written to does not hide the resume', async () => {
  const notAFolder = join(folder, 'file')
  writeFileSync(notAFolder, '')
  client = await connectWith(notAFolder)

  const { isError, structuredContent } = await tailor()

  expect(isError).toBeFalsy()
  expect(structuredContent).toMatchObject({
    version_id: 'v1',
    pdf_path: null,
    latex: '\\documentclass{article}',
    file_problems: [expect.stringContaining('Saving to')],
  })
})
