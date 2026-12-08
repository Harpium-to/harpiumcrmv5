// Downloaded media, served for 2 days under an unguessable link — the
// same promise UAZAPI makes for `message/download`. The CRM copies the
// file into its own storage right away.

import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DIR = join(tmpdir(), 'conecta-arquivos')
const KEEP_MS = 2 * 24 * 60 * 60 * 1000
const ID = /^[a-f0-9]{48}$/

export async function guardarArquivo(body: Buffer, mime: string): Promise<string> {
  await mkdir(DIR, { recursive: true })
  const id = randomBytes(24).toString('hex')
  await writeFile(join(DIR, id), body)
  await writeFile(join(DIR, `${id}.mime`), mime)
  return id
}

export async function lerArquivo(id: string): Promise<{ body: Buffer; mime: string } | null> {
  if (!ID.test(id)) return null
  try {
    const [body, mime] = await Promise.all([readFile(join(DIR, id)), readFile(join(DIR, `${id}.mime`), 'utf8')])
    return { body, mime }
  } catch {
    return null
  }
}

export async function limparArquivos(): Promise<void> {
  const names = await readdir(DIR).catch(() => [] as string[])
  const now = Date.now()
  for (const name of names) {
    const path = join(DIR, name)
    const info = await stat(path).catch(() => null)
    if (info && now - info.mtimeMs > KEEP_MS) await rm(path, { force: true })
  }
}
