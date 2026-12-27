import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { saveTogether, toFileNamePart } from '../src/lib/resume-files.js'

let folder: string
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'hire-me-test-'))))
afterEach(() => rmSync(folder, { recursive: true }))

test('creates the folder and saves the files under one name', async () => {
  const target = join(folder, 'new', 'cv')

  const paths = await saveTogether(target, 'Resume', { pdf: Buffer.from([0xff, 0]), tex: 'source' })

  expect(paths).toEqual({ pdf: join(target, 'Resume.pdf'), tex: join(target, 'Resume.tex') })
  expect(readFileSync(paths['pdf']!)).toEqual(Buffer.from([0xff, 0]))
})

test('never replaces a file, and keeps the numbers of a pair the same', async () => {
  writeFileSync(join(folder, 'Resume.tex'), 'edited by the user')

  const paths = await saveTogether(folder, 'Resume', { pdf: 'pdf', tex: 'source' })

  expect(paths['pdf']).toBe(join(folder, 'Resume (2).pdf'))
  expect(readFileSync(join(folder, 'Resume.tex'), 'utf8')).toBe('edited by the user')
  expect(readdirSync(folder).sort()).toEqual(['Resume (2).pdf', 'Resume (2).tex', 'Resume.tex'])
})

test.each([
  ['Backend Engineer', 'Backend Engineer'],
  ['C++ / C# Developer', 'C++ C# Developer'],
  ['../../etc/passwd', 'etc passwd'],
  ['.hidden', 'hidden'],
  ['Café 東京', 'Café 東京'],
  ['a'.repeat(100), 'a'.repeat(35)],
  ['???', ''],
])('%j becomes the file name part %j', (text, expected) => {
  expect(toFileNamePart(text)).toBe(expected)
})
