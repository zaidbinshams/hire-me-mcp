import type { CallToolResult } from '@modelcontextprotocol/server'

/** A successful result. It holds the data twice: clients that do not read structured results use the text. */
export function toDataResult(data: Record<string, unknown>): CallToolResult {
  return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] }
}
