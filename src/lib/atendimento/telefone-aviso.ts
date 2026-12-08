// ============================================================
// The "WhatsApp para avisos" number as people type it (098).
// Pure: used by the screen and by the API.
// ============================================================

/** A saved number, as GET /api/account/alert-whatsapp returns it. */
export interface AlertNumber {
  user_id: string
  /** Digits with the country code. */
  phone: string
  /** When a test notice went out; null = not tested. */
  verified_at: string | null
}

export const MISSING_098 =
  'Os avisos pelo WhatsApp ainda não estão ligados neste sistema (falta aplicar a migration 098).'

/**
 * Digits with the country code, or null when it cannot be a WhatsApp
 * number. Without "+" (or "00"), 10 or 11 digits are a Brazilian
 * number typed with the area code: "(11) 99999-1234" → 5511999991234.
 * A leading 0 (trunk) is dropped.
 */
export function normalizeAlertPhone(input: string | null | undefined): string | null {
  const raw = (input ?? '').trim()
  if (!raw) return null
  let digits = raw.replace(/\D/g, '')
  if (raw.startsWith('+')) {
    // international as typed
  } else if (digits.startsWith('00')) {
    digits = digits.slice(2)
  } else {
    digits = digits.replace(/^0+/, '')
    if (digits.length === 10 || digits.length === 11) digits = `55${digits}`
  }
  return /^[1-9]\d{9,14}$/.test(digits) ? digits : null
}

/** "5511999991234" → "+55 (11) 99999-1234"; other countries as "+<digits>". */
export function formatAlertPhone(digits: string | null | undefined): string {
  const d = (digits ?? '').replace(/\D/g, '')
  if (!d) return ''
  const br = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(d)
  if (br) return `+55 (${br[1]}) ${br[2]}-${br[3]}`
  return `+${d}`
}
