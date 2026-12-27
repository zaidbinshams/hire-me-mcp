import { readFileSync } from 'node:fs'
import { McpServer } from '@modelcontextprotocol/server'
import { registerGetResumeVersion, type GetVersionDeps } from './tools/get-resume-version.js'
import { registerListResumeVersions, type ListVersionsDeps } from './tools/list-resume-versions.js'
import { registerReviewGithubProfile, type ReviewToolDeps } from './tools/review-github-profile.js'
import { registerTailorResume, type TailorResumeDeps } from './tools/tailor-resume.js'

// package.json sits one level above both src/ and dist/, so this works before and after a build.
const packageJson = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string }

export const VERSION = packageJson.version

export type ServerDeps = ReviewToolDeps & TailorResumeDeps & ListVersionsDeps & GetVersionDeps

/**
 * Builds the MCP server. It knows nothing about how clients connect to it,
 * so the local (stdio) and remote (HTTP) versions can share it.
 */
export function createServer(deps: ServerDeps): McpServer {
  const server = new McpServer(
    { name: 'hire-me-mcp', version: VERSION },
    {
      // Clients may show this to the assistant as background about the whole server.
      instructions:
        'Tools for job seekers. They call apps on free servers that sleep when idle, so a first call can be slow.',
    },
  )
  registerReviewGithubProfile(server, deps)
  registerTailorResume(server, deps)
  registerListResumeVersions(server, deps)
  registerGetResumeVersion(server, deps)
  return server
}
