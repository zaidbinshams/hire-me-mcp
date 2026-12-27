import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createJobviouslyClient } from './clients/jobviously.js'
import { loadConfig } from './config.js'
import { ApiClient } from './lib/api-client.js'
import { logger } from './lib/logger.js'
import { PendingCalls } from './lib/pending-calls.js'
import { createServer, type ServerDeps } from './server.js'

const config = loadConfig()

// Created once, outside the server, because the SDK may build more than one server per process.
const deps: ServerDeps = {
  reviewClient: new ApiClient({ appName: 'Delete Your GitHub', baseUrl: config.GITHUB_REVIEW_URL, logger }),
  pendingReviews: new PendingCalls(),
  reviewSiteUrl: config.GITHUB_REVIEW_URL,
  jobviouslyClient: config.JOBVIOUSLY_SESSION_ID
    ? createJobviouslyClient({ baseUrl: config.JOBVIOUSLY_URL, logger }, config.JOBVIOUSLY_SESSION_ID)
    : undefined,
  howToSetUp:
    'Ask the user to save a profile on https://jobviously.pages.dev, run "npm run setup" in the hire-me-mcp ' +
    'folder, then restart this MCP client.',
  pendingTailoring: new PendingCalls(),
  resumeFolder: config.RESUME_FOLDER,
  pendingVersions: new PendingCalls(),
  logger,
}

const handle = serveStdio(() => createServer(deps))

// stdout carries the MCP messages, so anything meant for people must go to stderr.
// One console.log here would break the connection.
console.error('hire-me-mcp is ready (stdio)')

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void handle.close())
}
