import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as z from 'zod'

/** Jobviously's rule for session codes. */
export const SESSION_CODE = /^[A-Za-z0-9_-]{8,64}$/

function isOrigin(text: string): boolean {
  return URL.canParse(text) && new URL(text).origin === text
}

const configSchema = z.object({
  GITHUB_REVIEW_URL: z.url({ protocol: /^https?$/ }).default('https://deleteyourgithub.pages.dev'),
  JOBVIOUSLY_URL: z.url({ protocol: /^https?$/ }).default('https://jobviously-do4z.onrender.com'),
  // Secret: whoever has it can read the resumes. Without it, only the resume tools stop working.
  JOBVIOUSLY_SESSION_ID: z.string().regex(SESSION_CODE, 'is not a valid code. Run "npm run setup" again').optional(),
  RESUME_FOLDER: z
    .string()
    .default('~/Downloads')
    .transform((folder) => folder.replace(/^~(?=$|[\\/])/, homedir()))
    // The client decides which folder the server starts in, so a relative path could end up anywhere.
    .refine(isAbsolute, 'must be a full path, or start with ~/'),

  // The rest is only for the hosted version (src/http.ts).
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65_535).default(3000),
  MCP_API_KEY: z.string().min(32, 'must have at least 32 characters. Make one with: openssl rand -hex 32').optional(),
  ALLOWED_ORIGINS: z
    .string()
    .default('')
    .transform((list) => list.split(',').map((origin) => origin.trim()).filter(Boolean))
    // An origin with a path or a final "/" would never match what browsers send.
    .refine((list) => list.every(isOrigin), 'must be addresses like https://example.com, separated by commas'),
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
})

export type Config = z.infer<typeof configSchema>

/** Checks the settings. Throws an error that names the wrong ones, but never shows their values. */
export function parseConfig(env: NodeJS.ProcessEnv): Config {
  // An empty line in .env, such as "NAME=", means "not set".
  const filled = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''))
  const parsed = configSchema.safeParse(filled)
  if (parsed.success) return parsed.data
  const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
  throw new Error(`Check these settings: ${problems.join('; ')}`)
}

/** The project folder's .env. Not the current folder's: an MCP client may start the server from anywhere. */
export const ENV_FILE = fileURLToPath(new URL('../.env', import.meta.url))

/** Reads .env from the project folder, if there is one. Variables that are already set win. */
export function loadConfig(): Config {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE)
  return parseConfig(process.env)
}
