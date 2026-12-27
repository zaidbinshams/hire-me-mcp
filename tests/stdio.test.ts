import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { afterEach, expect, test } from 'vitest'

let client: Client | undefined

afterEach(async () => {
  await client?.close()
  client = undefined
})

// 'legacy' clients speak the 2025 version of MCP, 'auto' picks the newest both sides know.
test.each(['legacy', 'auto'] as const)('a %s client can connect over stdio', async (mode) => {
  client = new Client({ name: 'test-client', version: '1.0.0' }, { versionNegotiation: { mode } })

  // Starts the server as a child process, the same way Claude Code does.
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', 'src/index.ts'] }),
  )

  expect(client.getServerVersion()).toMatchObject({ name: 'hire-me-mcp', version: '0.1.0' })
  const { tools } = await client.listTools()
  expect(tools.map((tool) => tool.name)).toEqual([
    'review_github_profile',
    'tailor_resume',
    'list_resume_versions',
    'get_resume_version',
  ])
})
