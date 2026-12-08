// Settings from the environment. Conecta refuses to start without the
// ones it cannot work without: a half-configured server would accept
// numbers and then lose their sessions.

function required(name: string): string {
  const v = process.env[name]?.trim()
  if (!v) throw new Error(`Falta a variável ${name}.`)
  return v
}

export const env = {
  port: Number(process.env.PORT ?? 8080),
  /** Creates instances (header `admintoken`), as on UAZAPI. */
  adminToken: required('CONECTA_ADMIN_TOKEN'),
  supabaseUrl: required('SUPABASE_URL'),
  supabaseServiceKey: required('SUPABASE_SERVICE_ROLE_KEY'),
  /** 32 bytes, hex (64 chars) or base64: encrypts sessions and messages. */
  chave: required('CONECTA_CHAVE'),
  /** Public address, for the media links handed to the CRM. */
  publicUrl: process.env.CONECTA_PUBLIC_URL?.trim().replace(/\/+$/, '') || null,
  logLevel: process.env.LOG_LEVEL?.trim() || 'warn',
}
