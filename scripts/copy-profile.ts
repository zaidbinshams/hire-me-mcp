import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createJobviouslyClient, getProfile, saveProfile } from '../src/clients/jobviously.js'
import { SESSION_CODE } from '../src/config.js'
import type { ApiClientOptions } from '../src/lib/api-client.js'
import { AppError } from '../src/lib/errors.js'

export interface CopyProfileOptions extends Pick<ApiClientOptions, 'baseUrl' | 'logger' | 'fetch'> {
  /** The code of the browser session that has the profile. */
  browserCode: string
  /** The code hire-me-mcp already uses, if the setup was run before. */
  ownCode: string | undefined
  envFile: string
}

/**
 * Gives hire-me-mcp its own Jobviously session, with a copy of the profile from the user's browser.
 * The browser's code is used once, to read the profile, and is never saved.
 */
export async function copyProfile(options: CopyProfileOptions): Promise<void> {
  const { browserCode, envFile, ...clientOptions } = options
  if (!SESSION_CODE.test(browserCode)) throw new Error('That is not a Jobviously code. Nothing was changed.')
  if (browserCode === options.ownCode) {
    throw new Error("That is hire-me-mcp's own code. Use the one from the browser where you saved your profile.")
  }

  const profile = await getProfile(createJobviouslyClient(clientOptions, browserCode)).catch((error: unknown) => {
    if (error instanceof AppError && error.status === 404) {
      throw new Error('There is no saved profile under that code. Save one on the Jobviously website first.')
    }
    throw error
  })

  const ownCode = options.ownCode ?? crypto.randomUUID()
  // Saved first. If the upload then fails, the next run uses the same code instead of leaving a copy behind.
  if (!options.ownCode) saveSetting(envFile, 'JOBVIOUSLY_SESSION_ID', ownCode)
  await saveProfile(createJobviouslyClient(clientOptions, ownCode), profile)
}

/** Sets one line of a .env file and keeps the rest. Only the user may read the file afterwards. */
function saveSetting(envFile: string, name: string, value: string): void {
  const before = existsSync(envFile) ? readFileSync(envFile, 'utf8') : ''
  const lines = before.split('\n').filter((line) => !line.startsWith(`${name}=`))
  const text = `${lines.join('\n').trimEnd()}\n${name}=${value}\n`.trimStart()
  writeFileSync(envFile, text, { mode: 0o600 })
  chmodSync(envFile, 0o600) // `mode` above only applies to a new file
}
