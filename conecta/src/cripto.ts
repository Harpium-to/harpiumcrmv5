// AES-256-GCM for everything Conecta stores: the device credentials,
// its Signal keys and recent messages. Format: "v1:" + base64(iv | tag | data).

import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto'

function keyFrom(raw: string): Buffer {
  const hex = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, 'hex') : null
  const key = hex ?? Buffer.from(raw, 'base64')
  if (key.length !== 32) throw new Error('CONECTA_CHAVE precisa ter 32 bytes (64 caracteres hex ou base64).')
  return key
}

export function makeCipher(raw: string) {
  const key = keyFrom(raw)
  return {
    seal(text: string): string {
      const iv = randomBytes(12)
      const c = createCipheriv('aes-256-gcm', key, iv)
      const data = Buffer.concat([c.update(text, 'utf8'), c.final()])
      return `v1:${Buffer.concat([iv, c.getAuthTag(), data]).toString('base64')}`
    },
    open(sealed: string): string {
      if (!sealed.startsWith('v1:')) throw new Error('formato desconhecido')
      const buf = Buffer.from(sealed.slice(3), 'base64')
      const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12))
      d.setAuthTag(buf.subarray(12, 28))
      return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8')
    },
  }
}

export type Cipher = ReturnType<typeof makeCipher>

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** Constant-time string compare. */
export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(sha256(a), 'hex')
  const y = Buffer.from(sha256(b), 'hex')
  return timingSafeEqual(x, y)
}

export function newToken(): string {
  return randomBytes(32).toString('hex')
}
