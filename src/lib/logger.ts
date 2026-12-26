export type LogFields = Record<string, string | number | boolean | undefined>

export interface Logger {
  info(event: string, fields?: LogFields): void
  error(event: string, fields?: LogFields): void
}

function write(level: 'info' | 'error', event: string, fields: LogFields = {}): void {
  // stderr, because stdout carries the MCP messages.
  console.error(JSON.stringify({ time: new Date().toISOString(), level, event, ...fields }))
}

/** One JSON object per line. Never pass headers, request bodies or response bodies: they hold private data. */
export const logger: Logger = {
  info: (event, fields) => write('info', event, fields),
  error: (event, fields) => write('error', event, fields),
}
