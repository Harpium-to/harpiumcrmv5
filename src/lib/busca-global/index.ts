import type { SupabaseClient } from '@supabase/supabase-js'

// ============================================================
// Busca global (⌘K) and the "Novo" menu (C4). The search reads through
// the person's own session (RLS), in the CRM they are in, a few of each
// kind; the pure parts are here so they can be tested.
// ============================================================

export type NovoKind = 'contato' | 'negocio' | 'tarefa' | 'horario'

/** Where each "Novo" opens its form. */
export const NOVO_TARGET: Record<NovoKind, { path: string; tab?: string }> = {
  contato: { path: '/contacts' },
  negocio: { path: '/pipelines' },
  tarefa: { path: '/dashboard', tab: 'tarefas' },
  horario: { path: '/agenda' },
}

/** The page's own form opens on this event (already on the page), or on
 *  `?novo=<kind>` when it is reached by a link. */
export const NOVO_EVENT = 'harpium:novo'

export function novoHref(kind: NovoKind): string {
  const t = NOVO_TARGET[kind]
  const q = new URLSearchParams()
  if (t.tab) q.set('tab', t.tab)
  q.set('novo', kind)
  return `${t.path}?${q.toString()}`
}

/** Already where the form lives: open it there, no navigation. */
export function isOnNovoPage(kind: NovoKind, pathname: string, tab: string | null, defaultTab?: string): boolean {
  const t = NOVO_TARGET[kind]
  if (pathname !== t.path) return false
  return !t.tab || (tab ?? defaultTab) === t.tab
}

/** Free text for an ilike inside `.or()`: no PostgREST syntax gets through. */
export function orTerm(q: string): string {
  return q.replace(/[,()%*\\"':]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
}

export interface SearchHit {
  key: string
  kind: 'pagina' | 'contato' | 'negocio' | 'tarefa'
  title: string
  subtitle?: string
  href: string
  /** A second place to go (the contact's sheet when Enter opens the chat). */
  alt?: { label: string; href: string }
}

export interface SearchGroups {
  contatos: SearchHit[]
  negocios: SearchHit[]
  tarefas: SearchHit[]
}

const EMPTY: SearchGroups = { contatos: [], negocios: [], tarefas: [] }

const label = (c: { name?: string | null; phone?: string | null } | null | undefined) =>
  c?.name?.trim() || c?.phone || 'Sem nome'

function one<T>(v: T | T[] | null | undefined): T | null {
  if (Array.isArray(v)) return v[0] ?? null
  return v ?? null
}

/** Contacts (by name, phone, e-mail), open deals, open tasks — five of each. */
export async function searchAll(db: SupabaseClient, accountId: string, q: string): Promise<SearchGroups> {
  const term = orTerm(q)
  if (term.length < 2) return EMPTY
  const digits = term.replace(/\D/g, '')
  const contactOr = [
    `name.ilike.*${term}*`,
    `email.ilike.*${term}*`,
    ...(digits.length >= 3 ? [`phone.ilike.*${digits}*`] : []),
  ].join(',')

  const [contacts, deals, tasks] = await Promise.all([
    db
      .from('contacts')
      .select('id, name, phone, email, company')
      .eq('account_id', accountId)
      .or(contactOr)
      .order('updated_at', { ascending: false })
      .limit(5),
    db
      .from('deals')
      .select('id, title, value, status, contact:contacts(name, phone), stage:pipeline_stages(name)')
      .eq('account_id', accountId)
      .ilike('title', `%${term}%`)
      .order('updated_at', { ascending: false })
      .limit(5),
    db
      .from('contact_tasks')
      .select('id, title, due_at, contact_id, conversation_id, contact:contacts(name, phone)')
      .eq('account_id', accountId)
      .is('done_at', null)
      .ilike('title', `%${term}%`)
      .order('due_at', { ascending: true, nullsFirst: false })
      .limit(5),
  ])

  const contactRows = (contacts.data ?? []) as {
    id: string
    name: string | null
    phone: string | null
    email: string | null
    company: string | null
  }[]
  // The conversation of each contact found: Enter opens the chat.
  const convByContact = new Map<string, string>()
  if (contactRows.length > 0) {
    const { data } = await db
      .from('conversations')
      .select('id, contact_id')
      .eq('account_id', accountId)
      .in(
        'contact_id',
        contactRows.map((c) => c.id),
      )
    for (const r of (data ?? []) as { id: string; contact_id: string }[]) convByContact.set(r.contact_id, r.id)
  }

  return {
    contatos: contactRows.map((c) => {
      const conv = convByContact.get(c.id)
      const sheet = `/contacts?contact=${c.id}`
      return {
        key: `c-${c.id}`,
        kind: 'contato' as const,
        title: label(c),
        subtitle: [c.phone, c.company || c.email].filter(Boolean).join(' · ') || undefined,
        href: conv ? `/inbox?c=${conv}` : sheet,
        alt: conv ? { label: 'Ficha', href: sheet } : undefined,
      }
    }),
    negocios: ((deals.data ?? []) as Record<string, unknown>[]).map((d) => {
      const contact = one(d.contact as { name?: string; phone?: string } | null)
      const stage = one(d.stage as { name?: string } | null)
      const status = d.status === 'won' ? 'ganho' : d.status === 'lost' ? 'perdido' : stage?.name
      return {
        key: `d-${d.id}`,
        kind: 'negocio' as const,
        title: String(d.title ?? ''),
        subtitle: [contact ? label(contact) : null, status].filter(Boolean).join(' · ') || undefined,
        href: `/pipelines?deal=${d.id}`,
      }
    }),
    tarefas: ((tasks.data ?? []) as Record<string, unknown>[]).map((t) => {
      const contact = one(t.contact as { name?: string; phone?: string } | null)
      const due = t.due_at
        ? new Date(String(t.due_at)).toLocaleString('pt-BR', {
            day: '2-digit',
            month: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          })
        : null
      return {
        key: `t-${t.id}`,
        kind: 'tarefa' as const,
        title: String(t.title ?? ''),
        subtitle: [contact ? label(contact) : null, due].filter(Boolean).join(' · ') || undefined,
        href: t.conversation_id ? `/inbox?c=${t.conversation_id}` : `/contacts?contact=${t.contact_id}`,
      }
    }),
  }
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()

/** Screens whose name has a word starting with what was typed. */
export function matchPages<T>(items: readonly T[], q: string, name: (item: T) => string): T[] {
  const needle = fold(q.trim())
  if (!needle) return []
  return items.filter((item) => {
    const n = fold(name(item))
    return n.startsWith(needle) || n.split(/\s+/).some((w) => w.startsWith(needle))
  })
}
