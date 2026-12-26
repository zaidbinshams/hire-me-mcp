import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as z from 'zod'

const configSchema = z.object({
  GITHUB_REVIEW_URL: z.url({ protocol: /^https?$/ }).default('https://deleteyourgithub.pages.dev'),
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

/** Reads .env from the project folder, if there is one. Variables that are already set win. */
export function loadConfig(): Config {
  // Not the current folder: an MCP client may start the server from anywhere.
  const envFile = fileURLToPath(new URL('../.env', import.meta.url))
  if (existsSync(envFile)) process.loadEnvFile(envFile)
  return parseConfig(process.env)
}
