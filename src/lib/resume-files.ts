import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_TRIES = 100

/**
 * Saves files that belong together under one name, such as "Resume - Acme.pdf" and "Resume - Acme.tex".
 * Never replaces a file: if one of the names is taken, all get a number, such as "Resume - Acme (2).pdf".
 *
 * @param files contents by extension
 * @returns full paths by extension
 */
export async function saveTogether(
  folder: string,
  name: string,
  files: Record<string, string | Buffer>,
): Promise<Record<string, string>> {
  await mkdir(folder, { recursive: true })
  for (let number = 1; number <= MAX_TRIES; number++) {
    const base = number === 1 ? name : `${name} (${number})`
    const paths = await tryToSave(folder, base, files)
    if (paths) return paths
  }
  throw new Error(`${folder} already has ${MAX_TRIES} files with this name`)
}

async function tryToSave(folder: string, base: string, files: Record<string, string | Buffer>) {
  const paths: Record<string, string> = {}
  for (const [extension, content] of Object.entries(files)) {
    const path = join(folder, `${base}.${extension}`)
    try {
      await writeFile(path, content, { flag: 'wx' }) // 'wx' fails if the file exists
    } catch (error) {
      // Only removes files this call has just made, so a set is never left half finished.
      await Promise.all(Object.values(paths).map((made) => rm(made, { force: true })))
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return undefined
      throw error
    }
    paths[extension] = path
  }
  return paths
}

/** Turns a job title or company into part of a file name. It cannot contain "/" or lead to another folder. */
export function toFileNamePart(text: string): string {
  return text
    .replace(/[^\p{L}\p{N} .,&+#_-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+/, '')
    .slice(0, 35)
    .replace(/[ .]+$/, '')
}
