import type { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod'
import { getLatex, getVersion, idSchema, type Latex, type ResumeVersion } from '../clients/jobviously.js'
import type { ApiClient } from '../lib/api-client.js'
import { AppError, toErrorResult } from '../lib/errors.js'
import type { Logger } from '../lib/logger.js'
import type { CallRunner } from '../lib/pending-calls.js'
import { toDataResult } from '../lib/results.js'
import { requireJobviously } from './list-resume-versions.js'

export interface GetVersionDeps {
  jobviouslyClient: ApiClient | undefined
  howToSetUp: string
  pendingVersions: CallRunner<VersionWithLatex>
  logger: Logger
}

export interface VersionWithLatex {
  version: ResumeVersion
  /** null when it was not asked for. */
  latex: Latex | null
}

const inputSchema = z.object({
  job_id: idSchema.describe('From list_resume_versions'),
  version_id: idSchema.describe('From list_resume_versions'),
  include_latex: z
    .boolean()
    .default(false)
    .describe('Also return the full LaTeX source. It is long and slower to make, so only ask for it when needed.'),
})

const entries = z.array(
  z.object({
    heading: z.string(),
    details: z.string().describe('Dates and place, or technologies. Can be empty.'),
    bullets: z.array(
      z.object({
        text: z.string(),
        reworded_from: z.string().nullable().describe('The original wording, or null if unchanged'),
        reason: z.string().nullable().describe('Why it was reworded, or null if unchanged'),
      }),
    ),
  }),
)

const outputSchema = z.object({
  version_id: z.string(),
  job_id: z.string(),
  created_at: z.string(),
  overview: z.string().describe('What this version emphasizes for the job'),
  experience: entries,
  additional_experience: entries,
  leadership: entries,
  projects: entries,
  skill_groups: z.array(z.object({ category: z.string(), skills: z.array(z.string()) })),
  job_skills: z.array(z.string()).describe('Skills the user added for this job only'),
  achievements: z.array(z.string()),
  certifications: z.array(z.string()),
  left_out: z
    .array(z.object({ section: z.string(), label: z.string() }))
    .describe("In the user's profile, but not in this version"),
  refused_rewordings: z
    .array(z.object({ entry: z.string(), original: z.string(), proposed: z.string(), problems: z.array(z.string()) }))
    .describe('Rewordings Jobviously refused because they claimed something new. The resume keeps the original.'),
  warnings: z.array(z.string()),
  latex: z.string().nullable().describe('null unless include_latex was true'),
  page_count: z.number().nullable().describe('null unless include_latex was true and the pages could be counted'),
})

export function registerGetResumeVersion(server: McpServer, deps: GetVersionDeps): void {
  server.registerTool(
    'get_resume_version',
    {
      title: 'Get a resume version',
      description:
        'Returns one tailored resume saved in Jobviously: its content, what was reworded and why, and what was ' +
        'left out. Get the ids from list_resume_versions first. If it says the resume is still being prepared, ' +
        'call it again with the same arguments to collect it.',
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ job_id, version_id, include_latex }) => {
      try {
        const client = requireJobviously(deps)
        const key = JSON.stringify([job_id, version_id, include_latex])
        const outcome = await deps.pendingVersions.run(key, async () => {
          const version = await getVersion(client, job_id, version_id)
          return { version, latex: include_latex ? await getLatex(client, job_id, version_id) : null }
        })
        if (outcome.done) return toDataResult(summarize(outcome.value))
        throw new AppError(
          'still_working',
          'The resume is still being prepared. Wait 20 seconds, then call get_resume_version again with exactly ' +
            'the same arguments to collect it.',
        )
      } catch (error) {
        return toErrorResult(error, deps.logger)
      }
    },
  )
}

function summarize({ version, latex }: VersionWithLatex): z.infer<typeof outputSchema> {
  const { resume } = version
  return {
    version_id: version.id,
    job_id: version.job_id,
    created_at: version.created_at,
    overview: resume.overview,
    experience: summarizeEntries(resume.experience),
    additional_experience: summarizeEntries(resume.additional_experience),
    leadership: summarizeEntries(resume.leadership),
    projects: summarizeEntries(resume.projects),
    skill_groups: resume.skill_groups,
    job_skills: resume.job_skills,
    achievements: resume.achievements,
    certifications: resume.certifications,
    left_out: resume.dropped,
    refused_rewordings: resume.rejected,
    warnings: resume.warnings,
    latex: latex?.source ?? null,
    page_count: latex?.pages ?? null,
  }
}

function summarizeEntries(list: ResumeVersion['resume']['experience']): z.infer<typeof entries> {
  return list.map(({ heading, meta, bullets }) => ({
    heading,
    details: meta,
    bullets: bullets.map(({ text, original, changed, reason }) => ({
      text,
      reworded_from: changed ? original : null,
      reason: changed ? reason : null,
    })),
  }))
}
