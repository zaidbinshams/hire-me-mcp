import { loadConfig } from './config.js'
import { createHttpApp } from './http/app.js'
import { logger } from './lib/logger.js'

const LOCAL_HOSTS = ['127.0.0.1', '::1', 'localhost']

const config = loadConfig()
if (!config.MCP_API_KEY && !LOCAL_HOSTS.includes(config.HOST)) {
  throw new Error(
    'Set MCP_API_KEY before making the server reachable from other computers. Make one with: openssl rand -hex 32',
  )
}

const { app, close } = createHttpApp({ config, logger })
const server = app.listen(config.PORT, config.HOST, (error) => {
  if (error) throw error
  logger.info('listening', { host: config.HOST, port: config.PORT, needs_key: Boolean(config.MCP_API_KEY) })
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    // Lets requests that are being answered finish. The host stops the process if that takes too long.
    server.close(() => void close())
    server.closeIdleConnections()
  })
}
