import * as z from 'zod'
import { ApiClient, type ApiClientOptions } from '../lib/api-client.js'
import { AppError } from '../lib/errors.js'

/** A client for one Jobviously session. The code works like a password, so it only ever goes into this header. */
export function createJobviouslyClient(
  options: Omit<ApiClientOptions, 'appName' | 'headers'>,
  sessionCode: string,
): ApiClient {
  return new ApiClient({ ...options, appName: 'Jobviously', headers: { 'X-Session-Id': sessionCode } })
}

/** An id that is safe to put in a path: it cannot contain "/" or "..". */
export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'must be an id from list_resume_versions')

const jobSchema = z.object({ id: idSchema, title: z.string(), company: z.string() })
const versionSummarySchema = z.object({
  id: idSchema,
  created_at: z.string(),
  bullets_reworded: z.number(),
  overview: z.string(),
})

const entriesSchema = z.array(
  z.object({
    heading: z.string(),
    meta: z.string(),
    bullets: z.array(
      z.object({ text: z.string(), original: z.string(), changed: z.boolean(), reason: z.string() }),
    ),
  }),
)

const versionSchema = z.object({
  id: z.string(),
  job_id: z.string(),
  created_at: z.string(),
  resume: z.object({
    overview: z.string(),
    experience: entriesSchema,
    additional_experience: entriesSchema,
    leadership: entriesSchema,
    projects: entriesSchema,
    skill_groups: z.array(z.object({ category: z.string(), skills: z.array(z.string()) })),
    job_skills: z.array(z.string()),
    achievements: z.array(z.string()),
    certifications: z.array(z.string()),
    dropped: z.array(z.object({ section: z.string(), label: z.string() })),
    rejected: z.array(
      z.object({ entry: z.string(), original: z.string(), proposed: z.string(), problems: z.array(z.string()) }),
    ),
    warnings: z.array(z.string()),
  }),
})

const analysisSchema = z.object({
  score: z.number().nullable(),
  keywords: z.array(
    z.object({
      name: z.string(),
      importance: z.enum(['required', 'preferred']),
      in_profile: z.boolean(),
      choice: z.enum(['this_job', 'ignored']).nullable(),
    }),
  ),
})

export type Analysis = z.infer<typeof analysisSchema>
export type Job = z.infer<typeof jobSchema>
export type VersionSummary = z.infer<typeof versionSummarySchema>
export type ResumeVersion = z.infer<typeof versionSchema>

// Only checked to be an object: it is copied exactly as it is, never read.
const profileSchema = z.looseObject({})

export type Profile = z.infer<typeof profileSchema>

/** Newest first. */
export function listJobs(client: ApiClient, signal?: AbortSignal): Promise<Job[]> {
  return client.json({ path: '/api/jobs', schema: z.array(jobSchema), ...(signal && { signal }) })
}

export interface NewJob {
  title: string
  company: string
  text: string
}

/** Saves a job, or returns the one that is already saved with the same title, company and description. */
export async function findOrCreateJob(client: ApiClient, wanted: NewJob): Promise<Job> {
  const sameName = (await listJobs(client)).filter(
    (job) => simplify(job.title) === simplify(wanted.title) && simplify(job.company) === simplify(wanted.company),
  )
  for (const job of sameName) {
    const { text } = await client.json({ path: `/api/jobs/${job.id}`, schema: z.object({ text: z.string() }) })
    if (simplify(text) === simplify(wanted.text)) return job
  }
  return client.json({ method: 'POST', path: '/api/jobs', body: wanted, schema: jobSchema })
}

/** Ignores differences in case and spacing, which an assistant may change when it copies text. */
function simplify(text: string): string {
  return text.toLowerCase().split(/\s+/).filter(Boolean).join(' ')
}

/** How well the profile matches the job. No AI involved. */
export function analyzeJob(client: ApiClient, jobId: string): Promise<Analysis> {
  return client.json({ path: `/api/jobs/${jobId}/analysis`, schema: analysisSchema })
}

// The app tries several AI models, for up to a minute each.
const TAILOR_TIMEOUT_MS = 240_000

/** Asks the AI for a new version, which Jobviously saves. */
export function tailorJob(client: ApiClient, jobId: string): Promise<ResumeVersion> {
  return client.json({
    method: 'POST',
    path: `/api/jobs/${jobId}/tailor`,
    schema: versionSchema,
    timeoutMs: TAILOR_TIMEOUT_MS,
  })
}

/** One job's saved versions. Empty if the job was deleted a moment ago. */
export async function listVersions(client: ApiClient, jobId: string, signal?: AbortSignal): Promise<VersionSummary[]> {
  try {
    return await client.json({
      path: `/api/jobs/${jobId}/tailorings`,
      schema: z.array(versionSummarySchema),
      ...(signal && { signal }),
    })
  } catch (error) {
    if (error instanceof AppError && error.status === 404) return []
    throw error
  }
}

export function getVersion(client: ApiClient, jobId: string, versionId: string): Promise<ResumeVersion> {
  return client.json({ path: `/api/jobs/${jobId}/tailorings/${versionId}`, schema: versionSchema })
}

export interface Latex {
  source: string
  /** null when Jobviously could not build a PDF from the source to count them. */
  pages: number | null
}

export interface Pdf {
  data: Buffer
  pages: number | null
}

// The app builds the PDF several times to make it fit on one page.
const BUILD_TIMEOUT_MS = 130_000

export async function getLatex(client: ApiClient, jobId: string, versionId: string): Promise<Latex> {
  const { body, pages } = await download(client, 'latex', jobId, versionId)
  return { source: body.toString(), pages }
}

export async function getPdf(client: ApiClient, jobId: string, versionId: string): Promise<Pdf> {
  const { body, pages } = await download(client, 'pdf', jobId, versionId)
  return { data: body, pages }
}

async function download(client: ApiClient, format: 'latex' | 'pdf', jobId: string, versionId: string) {
  const { body, headers } = await client.file({
    path: `/api/jobs/${jobId}/tailoring/${format}?${new URLSearchParams({ version: versionId })}`,
    timeoutMs: BUILD_TIMEOUT_MS,
  })
  return { body, pages: Number(headers.get('x-page-count')) || null }
}

export function getProfile(client: ApiClient): Promise<Profile> {
  return client.json({ path: '/api/profile', schema: profileSchema })
}

export function saveProfile(client: ApiClient, profile: Profile): Promise<Profile> {
  return client.json({ method: 'PUT', path: '/api/profile', body: profile, schema: profileSchema })
}
