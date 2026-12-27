import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { ENV_FILE, loadConfig } from '../src/config.js'
import { copyProfile } from './copy-profile.js'

/** Asks without showing what is typed, because the code works like a password. */
async function askSecret(question: string): Promise<string> {
  process.stdout.write(question)
  const hidden = new Writable({ write: (_chunk, _encoding, done) => done() })
  const prompt = createInterface({ input: process.stdin, output: hidden, terminal: process.stdin.isTTY })
  // Ctrl+C or a closed terminal would otherwise leave the question waiting forever.
  const closed = new Promise<never>((_, reject) => prompt.once('close', () => reject(new Error('Cancelled.'))))
  try {
    return (await Promise.race([prompt.question(''), closed])).trim()
  } finally {
    prompt.close()
    process.stdout.write('\n')
  }
}

console.log(`This copies your Jobviously profile into a separate session for hire-me-mcp.

1. Open https://jobviously.pages.dev in the browser where you saved your profile.
2. Press F12 and open the Console tab.
3. Type this and press Enter, then copy the result without the quotes:

   localStorage.getItem('jobviously.sessionId')

The code works like a password, so do not share it. It is not shown or saved here.
`)

try {
  const config = loadConfig()
  const browserCode = await askSecret('Paste the code, then press Enter (nothing will appear): ')
  console.log('Copying your profile. This can take a minute if Jobviously is asleep.')
  await copyProfile({
    browserCode,
    ownCode: config.JOBVIOUSLY_SESSION_ID,
    baseUrl: config.JOBVIOUSLY_URL,
    envFile: ENV_FILE,
    logger: { info: () => {}, error: () => {} },
  })
  console.log('Done. Restart your MCP client to use the resume tools.')
} catch (error) {
  console.error(error instanceof Error ? error.message : 'The setup failed.')
  process.exitCode = 1
}
