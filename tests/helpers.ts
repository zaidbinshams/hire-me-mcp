import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { onTestFinished, vi } from 'vitest'
import { ApiClient } from '../src/lib/api-client.js'
import { PendingCalls } from '../src/lib/pending-calls.js'
import { createServer, type ServerDeps } from '../src/server.js'

export type ToolResult = Awaited<ReturnType<Client['callTool']>>

/** Connects a real MCP client to the real server. Tests pass in the parts they need; the rest is not set up. */
export async function connect(deps: Partial<ServerDeps>): Promise<Client> {
  const logger = { info: vi.fn(), error: vi.fn() }
  const all: ServerDeps = {
    logger,
    reviewSiteUrl: 'https://review.test',
    reviewClient: new ApiClient({
      appName: 'Delete Your GitHub',
      baseUrl: 'https://review.test',
      logger,
      fetch: () => Promise.reject(new Error('not mocked')),
    }),
    pendingReviews: new PendingCalls(),
    jobviouslyClient: undefined,
    howToSetUp: 'Run "npm run setup".',
    pendingTailoring: new PendingCalls(),
    resumeFolder: '/nowhere',
    pendingVersions: new PendingCalls(),
    ...deps,
  }
  const handler = createMcpHandler(() => createServer(all))
  const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode: 'auto' } })
  onTestFinished(async () => {
    await client.close()
    await handler.close()
  })
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://test.local/mcp'), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  )
  return client
}

export function textOf(result: ToolResult): string {
  const [block] = result.content
  return block?.type === 'text' ? block.text : ''
}
