import type { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod'
import { idSchema, listJobs, listVersions, type Job } from '../clients/jobviously.js'
import type { ApiClient } from '../lib/api-client.js'
import { AppError, toErrorResult } from '../lib/errors.js'
import type { Logger } from '../lib/logger.js'
import { toDataResult } from '../lib/results.js'

export interface ListVersionsDeps {
  /** undefined when we do not have the user's Jobviously code. */
  jobviouslyClient: ApiClient | undefined
  /** Tells the assistant how the user can connect their profile. */
  howToSetUp: string
  logger: Logger
}

// Jobviously has no single "all versions" call, so each job is asked separately, a few at a time.
const JOBS_AT_ONCE = 5

const inputSchema = z.object({
  job_id: idSchema.optional().describe('Only list versions made for this job. Leave out to list all jobs.'),
  limit: z.number().int().min(1).max(50).default(10).describe('How many versions to return, newest first'),
})

const outputSchema = z.object({
  versions: z
    .array(
      z.object({
        version_id: z.string(),
        job_id: z.string(),
        job_title: z.string(),
        company: z.string().describe('Empty if unknown'),
        created_at: z.string(),
        bullets_reworded: z.number(),
        overview: z.string().describe('What this version emphasizes for the job'),
      }),
    )
    .describe('Newest first'),
  total_versions: z.number().describe('How many exist in total, which can be more than were returned'),
})

export function registerListResumeVersions(server: McpServer, deps: ListVersionsDeps): void {
  server.registerTool(
    'list_resume_versions',
    {
      title: 'List resume versions',
      description:
        "Lists the user's tailored resumes saved in Jobviously, newest first, with the job each was made for. " +
        'Use it to find a past version. It returns the ids that get_resume_version needs.',
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ job_id, limit }, ctx) => {
      try {
        const client = requireJobviously(deps)
        const { signal } = ctx.mcpReq
        const jobs = (await listJobs(client, signal)).filter((job) => !job_id || job.id === job_id)
        if (job_id && jobs.length === 0) {
          throw new AppError(
            'rejected',
            'There is no saved job with this job_id. Call list_resume_versions without job_id to see what exists.',
          )
        }
        const versions = await versionsOf(client, jobs, signal)
        return toDataResult({
          versions: versions.slice(0, limit),
          total_versions: versions.length,
        } satisfies z.infer<typeof outputSchema>)
      } catch (error) {
        return toErrorResult(error, deps.logger)
      }
    },
  )
}

export function requireJobviously(deps: Pick<ListVersionsDeps, 'jobviouslyClient' | 'howToSetUp'>): ApiClient {
  if (deps.jobviouslyClient) return deps.jobviouslyClient
  throw new AppError('not_set_up', `The resume tools are not set up yet. ${deps.howToSetUp}`)
}

async function versionsOf(client: ApiClient, jobs: Job[], signal: AbortSignal) {
  const found = []
  for (let start = 0; start < jobs.length; start += JOBS_AT_ONCE) {
    const group = jobs.slice(start, start + JOBS_AT_ONCE)
    const results = await Promise.all(
      group.map(async (job) =>
        (await listVersions(client, job.id, signal)).map((version) => ({
          version_id: version.id,
          job_id: job.id,
          job_title: job.title,
          company: job.company,
          created_at: version.created_at,
          bullets_reworded: version.bullets_reworded,
          overview: version.overview,
        })),
      ),
    )
    found.push(...results.flat())
  }
  return found.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
}
