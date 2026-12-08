import { NextResponse } from 'next/server'

import { ForbiddenError, UnauthorizedError, toErrorResponse } from '@/lib/auth/account'

import { LeitorError } from './leitor'

/**
 * Errors of the photo-reader routes: ours keep their status, auth keeps
 * its own, and anything else came from the connection server (502).
 */
export function leitorErrorResponse(err: unknown, where: string): Response {
  if (err instanceof LeitorError) {
    return NextResponse.json({ error: err.message }, { status: err.status })
  }
  if (err instanceof UnauthorizedError || err instanceof ForbiddenError) {
    return toErrorResponse(err)
  }
  if (err instanceof Error) {
    console.error(`[${where}]`, err.message)
    return NextResponse.json({ error: err.message }, { status: 502 })
  }
  return toErrorResponse(err)
}

/** Digits of a phone typed for the 8-digit code, or null. */
export function phoneFromBody(body: unknown): string | null {
  const raw = (body as { phone?: unknown } | null)?.phone
  if (typeof raw !== 'string') return null
  const digits = raw.replace(/\D/g, '')
  return digits.length >= 10 && digits.length <= 15 ? digits : null
}
