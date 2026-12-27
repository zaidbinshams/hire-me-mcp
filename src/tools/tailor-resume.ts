import type { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod'
import {
  analyzeJob,
  findOrCreateJob,
  getLatex,
  getPdf,
  getProfile,
  tailorJob,
  type Analysis,
  type Job,
  type NewJob,
  type ResumeVersion,
} from '../clients/jobviously.js'
import type { ApiClient } from '../lib/api-client.js'
import { AppError, toErrorResult } from '../lib/errors.js'
import type { Logger } from '../lib/logger.js'
import type { CallRunner } from '../lib/pending-calls.js'
import { saveTogether, toFileNamePart } from '../lib/resume-files.js'
import { toDataResult } from '../lib/results.js'
import { requireJobviously } from './list-resume-versions.js'

export interface TailorResumeDeps {
  jobviouslyClient: ApiClient | undefined
  howToSetUp: string
  pendingTailoring: CallRunner<Tailored>
  /** Where the PDF and LaTeX files go. undefined on a hosted server, which has no folder of the user's. */
  resumeFolder: string | undefined
  logger: Logger
}

export interface Tailored {
  job: Job
  analysis: Analysis
  version: ResumeVersion
  files: ResumeFiles
}

interface ResumeFiles {
  pdfPath: string | null
  texPath: string | null
  latex: string | null
  pages: number | null
  problems: string[]
}

const inputSchema = z.object({
  job_description: z
    .string()
    .trim()
    .min(30)
    .max(20_000)
    .describe('The full text of the job description, copied word for word. Not a link and not a summary.'),
  job_title: z.string().trim().min(1).max(120).describe('For example "Backend Engineer"'),
  company: z.string().trim().max(120).default('').describe('Leave out if unknown'),
  include_latex: z
    .boolean()
    .default(true)
    .describe('Return the LaTeX source too. Set false for a shorter answer. get_resume_version can return it later.'),
})

const skill = z.object({ name: z.string(), importance: z.enum(['required', 'preferred']) })

const outputSchema = z.object({
  job_id: z.string(),
  version_id: z.string().describe('For get_resume_version'),
  match_score: z
    .number()
    .nullable()
    .describe('0 to 100: how well the profile matches the job. null if the description names no known skills'),
  matched_skills: z.array(skill),
  missing_skills: z
    .array(skill)
    .describe('Asked for, but not in the profile. They were not added. Only the user knows if they have them.'),
  overview: z.string().describe('What the resume emphasizes and why'),
  reworded_bullets: z.array(
    z.object({ entry: z.string(), before: z.string(), after: z.string(), reason: z.string() }),
  ),
  left_out: z.array(z.object({ section: z.string(), label: z.string() })).describe('In the profile, but not used here'),
  refused_rewordings: z
    .array(z.object({ entry: z.string(), original: z.string(), proposed: z.string(), problems: z.array(z.string()) }))
    .describe('Rewordings Jobviously refused because they claimed something new. The resume keeps the original.'),
  warnings: z.array(z.string()),
  pdf_path: z.string().nullable().describe("The PDF on the user's computer, or null if there is none"),
  tex_path: z.string().nullable(),
  page_count: z.number().nullable(),
  file_problems: z.array(z.string()).describe('Why a file is missing. The resume itself is saved in Jobviously.'),
  latex: z.string().nullable(),
})

export function registerTailorResume(server: McpServer, deps: TailorResumeDeps): void {
  server.registerTool(
    'tailor_resume',
    {
      title: 'Tailor a resume',
      description:
        "Tailors the user's resume to a job description with Jobviously. It picks, orders and rewords what is in " +
        "the user's saved profile, and never invents experience. Saves a new version in Jobviously" +
        (deps.resumeFolder ? ' and a PDF and .tex file on this computer' : '') +
        '. Returns the match score, missing skills, every reworded bullet and ' +
        (deps.resumeFolder ? 'the file paths' : 'the LaTeX source') +
        '. Show the user the changes so they can check them. It usually takes about a minute. If it ' +
        'says the work is still running, call it again with the same arguments to collect the result. After that, ' +
        'another call makes another version and uses the limited AI quota again.',
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ include_latex, ...input }) => {
      try {
        const client = requireJobviously(deps)
        const wanted = { title: input.job_title, company: input.company, text: input.job_description }
        const outcome = await deps.pendingTailoring.run(JSON.stringify(wanted), () => tailor(client, wanted, deps))
        if (outcome.done) return toDataResult(summarize(outcome.value, include_latex))
        throw new AppError(
          'still_working',
          'The resume is still being tailored. Wait 20 seconds, then call tailor_resume again with exactly the ' +
            'same arguments to collect it. This does not start a second one.',
        )
      } catch (error) {
        return toErrorResult(error, deps.logger)
      }
    },
  )
}

async function tailor(client: ApiClient, wanted: NewJob, deps: TailorResumeDeps): Promise<Tailored> {
  await requireProfile(client, deps.howToSetUp)
  const job = await findOrCreateJob(client, wanted)
  const analysis = await analyzeJob(client, job.id)
  const version = await tailorJob(client, job.id)
  return { job, analysis, version, files: await makeFiles(client, job, version.id, deps) }
}

/** Checked first, so a missing profile does not leave an unused job behind. */
async function requireProfile(client: ApiClient, howToSetUp: string): Promise<void> {
  try {
    await getProfile(client)
  } catch (error) {
    if (!(error instanceof AppError) || error.status !== 404) throw error
    throw new AppError('not_set_up', `There is no resume profile to tailor yet. ${howToSetUp}`)
  }
}

/** Never fails: by now the AI quota is spent and the resume is saved, so a file problem must not hide the result. */
async function makeFiles(
  client: ApiClient,
  job: Job,
  versionId: string,
  { resumeFolder, logger }: TailorResumeDeps,
): Promise<ResumeFiles> {
  const problems: string[] = []
  const attempt = async <T>(what: string, work: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await work()
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      logger.error('resume_file', { what, reason: error instanceof AppError ? error.kind : (code ?? 'unknown') })
      problems.push(`${what}: ${error instanceof AppError ? error.message : (code ?? 'unexpected error')}`)
      return undefined
    }
  }

  // One after the other: each is a build on a small free server.
  const pdf = resumeFolder
    ? await attempt('Making the PDF failed', () => getPdf(client, job.id, versionId))
    : undefined
  const latex = await attempt('Getting the LaTeX failed', () => getLatex(client, job.id, versionId))

  const contents = { ...(pdf && { pdf: pdf.data }), ...(latex && { tex: latex.source }) }
  const name = ['Resume', toFileNamePart(job.title), toFileNamePart(job.company)].filter(Boolean).join(' - ')
  const paths =
    resumeFolder && Object.keys(contents).length > 0
      ? await attempt(`Saving to ${resumeFolder} failed`, () => saveTogether(resumeFolder, name, contents))
      : undefined
  return {
    pdfPath: paths?.['pdf'] ?? null,
    texPath: paths?.['tex'] ?? null,
    latex: latex?.source ?? null,
    pages: pdf?.pages ?? latex?.pages ?? null,
    problems,
  }
}

function summarize(
  { job, analysis, version, files }: Tailored,
  includeLatex: boolean,
): z.infer<typeof outputSchema> {
  const { resume } = version
  // A skill the user added for this job only is on the resume, so it counts as matched.
  const isMatched = ({ in_profile, choice }: Analysis['keywords'][number]) => in_profile || choice === 'this_job'
  const toSkill = ({ name, importance }: Analysis['keywords'][number]) => ({ name, importance })
  const entries = [...resume.experience, ...resume.additional_experience, ...resume.leadership, ...resume.projects]
  return {
    job_id: job.id,
    version_id: version.id,
    match_score: analysis.score,
    matched_skills: analysis.keywords.filter(isMatched).map(toSkill),
    missing_skills: analysis.keywords.filter((keyword) => !isMatched(keyword)).map(toSkill),
    overview: resume.overview,
    reworded_bullets: entries.flatMap(({ heading, bullets }) =>
      bullets
        .filter(({ changed }) => changed)
        .map(({ text, original, reason }) => ({ entry: heading, before: original, after: text, reason })),
    ),
    left_out: resume.dropped,
    refused_rewordings: resume.rejected,
    warnings: resume.warnings,
    pdf_path: files.pdfPath,
    tex_path: files.texPath,
    page_count: files.pages,
    file_problems: files.problems,
    latex: includeLatex ? files.latex : null,
  }
}
