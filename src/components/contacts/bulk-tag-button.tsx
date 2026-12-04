'use client';

import { useState } from 'react';
import { Loader2, Minus, Plus, Tag as TagIcon } from 'lucide-react';
import { toast } from 'sonner';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { createClient } from '@/lib/supabase/client';
import type { Tag } from '@/types';

/**
 * "Etiquetar" in the Contacts selection bar (C6): put a tag on every
 * selected contact, or take it off. Putting one fires the "Etiqueta
 * adicionada" automations (093) for whoever did not have it yet.
 */
export function BulkTagButton({
  contactIds,
  tags,
  canAct,
  onDone,
}: {
  contactIds: string[];
  tags: Tag[];
  canAct: boolean;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  async function apply(tag: Tag, add: boolean) {
    if (contactIds.length === 0) return;
    setBusy(tag.id);
    const db = createClient();
    const { error } = add
      ? await db
          .from('contact_tags')
          .upsert(
            contactIds.map((id) => ({ contact_id: id, tag_id: tag.id })),
            { onConflict: 'contact_id,tag_id', ignoreDuplicates: true },
          )
      : await db.from('contact_tags').delete().eq('tag_id', tag.id).in('contact_id', contactIds);
    setBusy(null);
    if (error) {
      toast.error(add ? 'Não consegui pôr a etiqueta.' : 'Não consegui tirar a etiqueta.');
      return;
    }
    const n = contactIds.length;
    toast.success(
      add
        ? `"${tag.name}" posta em ${n} ${n === 1 ? 'contato' : 'contatos'}`
        : `"${tag.name}" tirada de ${n} ${n === 1 ? 'contato' : 'contatos'}`,
    );
    setOpen(false);
    onDone();
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={!canAct}
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50"
      >
        <TagIcon className="size-4" />
        Etiquetar
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-0">
        <p className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
          {contactIds.length} {contactIds.length === 1 ? 'contato selecionado' : 'contatos selecionados'}
        </p>
        {tags.length === 0 ? (
          <p className="px-3 py-4 text-center text-sm text-muted-foreground">Nenhuma etiqueta criada ainda.</p>
        ) : (
          <ul className="max-h-64 overflow-y-auto py-1">
            {tags.map((tag) => (
              <li key={tag.id} className="flex items-center gap-2 px-3 py-1">
                <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: tag.color }} />
                <span className="min-w-0 flex-1 truncate text-sm text-popover-foreground">{tag.name}</span>
                {busy === tag.id ? (
                  <Loader2 className="size-4 animate-spin text-muted-foreground" />
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void apply(tag, true)}
                      title={`Pôr "${tag.name}" nos selecionados`}
                      aria-label={`Pôr ${tag.name} nos selecionados`}
                      className="inline-flex h-6 items-center gap-0.5 rounded px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <Plus className="size-3" />
                      Pôr
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void apply(tag, false)}
                      title={`Tirar "${tag.name}" dos selecionados`}
                      aria-label={`Tirar ${tag.name} dos selecionados`}
                      className="inline-flex h-6 items-center gap-0.5 rounded px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <Minus className="size-3" />
                      Tirar
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
