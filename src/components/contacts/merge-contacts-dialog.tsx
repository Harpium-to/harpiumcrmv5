'use client';

import { useEffect, useState } from 'react';
import { Loader2, Merge } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';

interface Person {
  id: string;
  name: string | null;
  phone: string;
  email: string | null;
  created_at: string;
}

interface Group {
  key: string;
  reason: string;
  people: Person[];
}

const REASON: Record<string, string> = {
  phone: 'Mesmo telefone, escrito de outro jeito',
  email: 'Mesmo email',
  name: 'Mesmo nome completo',
  selected: 'Selecionados por você',
};

/**
 * "Juntar duplicados" (C6). Either the CRM's look-alikes
 * (find_duplicate_contacts, 095) or the contacts selected on the
 * screen. For each group you pick who stays; the others are merged into
 * it — conversation, messages, deals, tags, tasks, notes — and removed.
 */
export function MergeContactsDialog({
  open,
  onOpenChange,
  selectedIds,
  onMerged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Merge these (2 or more). Without it, look for duplicates. */
  selectedIds?: string[];
  onMerged: () => void;
}) {
  return open ? (
    <MergeBody onClose={() => onOpenChange(false)} selectedIds={selectedIds} onMerged={onMerged} />
  ) : null;
}

function MergeBody({
  onClose,
  selectedIds,
  onMerged,
}: {
  onClose: () => void;
  selectedIds?: string[];
  onMerged: () => void;
}) {
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [keep, setKeep] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const idsKey = (selectedIds ?? []).join(',');

  useEffect(() => {
    const db = createClient();
    let alive = true;
    const loadPeople = async (ids: string[]) => {
      const { data } = await db.from('contacts').select('id, name, phone, email, created_at').in('id', ids);
      return new Map(((data ?? []) as Person[]).map((p) => [p.id, p]));
    };
    void (async () => {
      let raw: { key: string; reason: string; ids: string[] }[];
      if (idsKey) {
        raw = [{ key: 'selected', reason: 'selected', ids: idsKey.split(',') }];
      } else {
        const { data, error } = await db.rpc('find_duplicate_contacts', { p_limit: 50 });
        if (error) {
          if (alive) setFailed(true);
          return;
        }
        raw = ((data ?? []) as { reason: string; contact_ids: string[] }[]).map((g) => ({
          key: `${g.reason}-${g.contact_ids.join(',')}`,
          reason: g.reason,
          ids: g.contact_ids,
        }));
      }
      const people = await loadPeople([...new Set(raw.flatMap((g) => g.ids))]);
      if (!alive) return;
      setGroups(
        raw
          .map((g) => ({
            key: g.key,
            reason: g.reason,
            people: g.ids
              .map((id) => people.get(id))
              .filter((p): p is Person => Boolean(p))
              .sort((a, b) => a.created_at.localeCompare(b.created_at)),
          }))
          .filter((g) => g.people.length > 1),
      );
    })();
    return () => {
      alive = false;
    };
  }, [idsKey]);

  async function merge(group: Group) {
    const keepId = keep[group.key] ?? group.people[0].id;
    const others = group.people.filter((p) => p.id !== keepId);
    const kept = group.people.find((p) => p.id === keepId);
    const ask =
      `Juntar ${others.length} ${others.length === 1 ? 'contato' : 'contatos'} em "${kept?.name || kept?.phone}"? ` +
      'Conversa, mensagens, negócios, etiquetas, tarefas e notas passam para ele, e os outros somem. Não dá para desfazer.';
    if (!window.confirm(ask)) return;
    setBusy(group.key);
    const db = createClient();
    let done = 0;
    for (const other of others) {
      const { error } = await db.rpc('merge_contacts', { p_keep: keepId, p_drop: other.id });
      if (error) {
        toast.error(`Não consegui juntar ${other.name || other.phone}: ${error.message}`);
        break;
      }
      done += 1;
    }
    setBusy(null);
    if (done > 0) {
      toast.success(done === 1 ? 'Contatos juntados' : `${done + 1} contatos juntados em um`);
      setGroups((prev) => (prev ?? []).filter((g) => g.key !== group.key));
      onMerged();
      if (selectedIds) onClose();
    }
  }

  const empty = groups !== null && groups.length === 0;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{selectedIds ? 'Juntar contatos' : 'Contatos duplicados'}</DialogTitle>
          <DialogDescription>
            Escolha quem fica. Os outros passam tudo para ele (conversa, negócios, etiquetas, tarefas, notas) e
            somem. Os campos vazios de quem fica são preenchidos com os dos outros.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[60vh] space-y-3 overflow-y-auto">
          {failed ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              A busca de duplicados ainda não está disponível neste CRM.
            </p>
          ) : groups === null ? (
            <div className="flex justify-center py-8">
              <Loader2 className="size-5 animate-spin text-primary" />
            </div>
          ) : empty ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {selectedIds ? 'Selecione pelo menos dois contatos.' : 'Nenhum contato parece duplicado. Tudo certo.'}
            </p>
          ) : (
            groups.map((g) => {
              const keepId = keep[g.key] ?? g.people[0].id;
              return (
                <section key={g.key} className="rounded-lg border border-border p-3">
                  <p className="mb-2 text-xs text-muted-foreground">{REASON[g.reason] ?? g.reason}</p>
                  <div className="space-y-1">
                    {g.people.map((p) => (
                      <label
                        key={p.id}
                        className={cn(
                          'flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-sm',
                          keepId === p.id ? 'bg-primary/10' : 'hover:bg-muted/60',
                        )}
                      >
                        <input
                          type="radio"
                          name={`keep-${g.key}`}
                          checked={keepId === p.id}
                          onChange={() => setKeep((prev) => ({ ...prev, [g.key]: p.id }))}
                          className="accent-primary"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-foreground">{p.name || 'Sem nome'}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {p.phone}
                            {p.email ? ` · ${p.email}` : ''} · desde{' '}
                            {new Date(p.created_at).toLocaleDateString('pt-BR')}
                          </span>
                        </span>
                        {keepId === p.id ? <span className="text-[11px] font-medium text-primary">Fica</span> : null}
                      </label>
                    ))}
                  </div>
                  <div className="mt-2 flex justify-end">
                    <Button size="sm" disabled={busy !== null} onClick={() => void merge(g)}>
                      {busy === g.key ? <Loader2 className="size-4 animate-spin" /> : <Merge className="size-4" />}
                      Juntar
                    </Button>
                  </div>
                </section>
              );
            })
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
