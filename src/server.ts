import { readFileSync } from 'node:fs'
import { McpServer } from '@modelcontextprotocol/server'

// package.json sits one level above both src/ and dist/, so this works before and after a build.
const packageJson = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string }

/**
 * Builds the MCP server. It knows nothing about how clients connect to it,
 * so the local (stdio) and remote (HTTP) versions can share it.
 */
export function createServer(): McpServer {
  return new McpServer(
    { name: 'hire-me-mcp', version: packageJson.version },
    {
      // Clients may show this to the assistant as background about the whole server.
      instructions:
        'Tools for job seekers: tailor a resume to a job description, and review a public GitHub profile.',
    },
  )
}
