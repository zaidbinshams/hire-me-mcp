import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createServer } from './server.js'

const handle = serveStdio(createServer)

// stdout carries the MCP messages, so anything meant for people must go to stderr.
// One console.log here would break the connection.
console.error('hire-me-mcp is ready (stdio)')

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void handle.close())
}
