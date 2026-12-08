import type { SupabaseClient } from '@supabase/supabase-js'

import { resolveAuditUserId } from '@/lib/api/v1/contacts'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { normalizePhone } from '@/lib/whatsapp/phone-utils'

// ============================================================
// The contact of a team member's alert number, tagged "Equipe" (098).
//
// The notices go out from the CRM's own WhatsApp, so when the manager
// answers "ok, já vi" the message arrives like a customer's. With the
// number already a contact carrying the "Equipe" tag ("IA nunca
// responde", 097), nothing automatic reacts to it: no AI reply, no
// automation, no card in the funnel.
//
// The contact is found the way the inbound webhook finds it
// (`findExistingContact`: same digits, the Brazilian ninth digit, the
// last 8 digits), so the reply lands on this very contact.
// ============================================================

/**
 * Find or create the contact for `phone` and give it the "Equipe" tag.
 * An existing contact keeps its name. Service role. Returns the
 * contact id.
 */
export async function ensureTeamContact(
  db: SupabaseClient,
  args: { accountId: string; phone: string; name?: string | null },
): Promise<string> {
  const digits = normalizePhone(args.phone)
  if (!digits) throw new Error('Telefone inválido.')

  const { data: tagId, error: tagErr } = await db.rpc('ensure_team_tag', { p_account: args.accountId })
  if (tagErr || typeof tagId !== 'string') {
    throw new Error(`Não consegui criar a etiqueta "Equipe": ${tagErr?.message ?? 'sem retorno'}`)
  }

  let contactId = (await findExistingContact(db, args.accountId, digits))?.id ?? null
  if (!contactId) {
    const owner = await resolveAuditUserId(db, args.accountId)
    const { data, error } = await db
      .from('contacts')
      .insert({
        account_id: args.accountId,
        user_id: owner,
        phone: digits,
        name: args.name?.trim() || digits,
      })
      .select('id')
      .single()
    if (error || !data) {
      // Lost a race with an inbound message from the same number.
      if (isUniqueViolation(error)) {
        contactId = (await findExistingContact(db, args.accountId, digits))?.id ?? null
      }
      if (!contactId) throw new Error(`Não consegui criar o contato: ${error?.message ?? 'sem retorno'}`)
    } else {
      contactId = (data as { id: string }).id
    }
  }

  const { error: linkErr } = await db
    .from('contact_tags')
    .upsert({ contact_id: contactId, tag_id: tagId }, { onConflict: 'contact_id,tag_id', ignoreDuplicates: true })
  if (linkErr && !isUniqueViolation(linkErr)) {
    throw new Error(`Não consegui pôr a etiqueta "Equipe" no contato: ${linkErr.message}`)
  }
  return contactId
}
