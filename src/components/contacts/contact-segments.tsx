'use client';

import { useCallback, useEffect, useState } from 'react';
import { Bookmark, BookmarkPlus, Loader2, X } from 'lucide-react';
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/hooks/use-auth';
import {
  hasAnyFilter,
  parseFilters,
  sameFilters,
  segmentFilters,
  type ContactFilters,
} from '@/lib/contacts/filtros';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';

interface Segment {
  id: string;
  name: string;
  filters: unknown;
}

/**
 * "Segmentos" (C6): the Contacts filters saved with a name, shared by
 * the team. Picking one applies it; "Salvar filtro" keeps the current
 * one. Hidden until migration 095 is applied.
 */
export function ContactSegments({
  filters,
  onApply,
  canEdit,
}: {
  filters: ContactFilters;
  onApply: (f: ContactFilters) => void;
  canEdit: boolean;
}) {
  const { accountId } = useAuth();
  const [segments, setSegments] = useState<Segment[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [saveOpen, setSaveOpen] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    if (!accountId) return;
    void createClient()
      .from('contact_segments')
      .select('id, name, filters')
      .order('name')
      .then(({ data, error }) => {
        if (error) {
          setAvailable(false);
          return;
        }
        setSegments((data ?? []) as Segment[]);
      });
  }, [accountId]);

  useEffect(() => {
    load();
  }, [load]);

  if (!available) return null;

  const current = segments?.find((s) => sameFilters(parseFilters(s.filters), filters)) ?? null;

  async function save() {
    const trimmed = name.trim();
    if (!trimmed || !accountId) return;
    setSaving(true);
    const { error } = await createClient()
      .from('contact_segments')
      .insert({ account_id: accountId, name: trimmed, filters: segmentFilters(filters) });
    setSaving(false);
    if (error) {
      toast.error(error.code === '23505' ? 'Já existe um segmento com esse nome.' : 'Não consegui salvar o segmento.');
      return;
    }
    toast.success(`Segmento "${trimmed}" salvo`);
    setSaveOpen(false);
    setName('');
    load();
  }

  async function remove(s: Segment) {
    if (!window.confirm(`Apagar o segmento "${s.name}"? Os contatos não mudam.`)) return;
    const { error } = await createClient().from('contact_segments').delete().eq('id', s.id);
    if (error) {
      toast.error('Não consegui apagar o segmento.');
      return;
    }
    load();
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          className={cn(
            'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-sm text-muted-foreground hover:bg-muted',
            current && 'border-primary/50 text-primary',
          )}
        >
          <Bookmark className="size-4" />
          {current ? current.name : 'Segmentos'}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64 border-border bg-popover">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="text-xs text-muted-foreground">Segmentos salvos</DropdownMenuLabel>
            {segments === null ? (
              <p className="px-2 py-1.5 text-xs text-muted-foreground">Carregando…</p>
            ) : segments.length === 0 ? (
              <p className="px-2 py-1.5 text-xs text-muted-foreground">
                Nenhum ainda. Monte um filtro e salve com um nome.
              </p>
            ) : (
              segments.map((s) => (
                <DropdownMenuItem
                  key={s.id}
                  onClick={() => onApply(parseFilters(s.filters))}
                  className={cn('group text-sm', current?.id === s.id && 'text-primary')}
                >
                  <span className="min-w-0 flex-1 truncate">{s.name}</span>
                  {canEdit ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void remove(s);
                      }}
                      aria-label={`Apagar o segmento ${s.name}`}
                      className="rounded p-0.5 text-muted-foreground opacity-0 hover:text-destructive group-hover:opacity-100 group-data-[highlighted]:opacity-100"
                    >
                      <X className="size-3.5" />
                    </button>
                  ) : null}
                </DropdownMenuItem>
              ))
            )}
          </DropdownMenuGroup>
          {canEdit ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={!hasAnyFilter(filters) || current !== null}
                onClick={() => setSaveOpen(true)}
                className="text-sm"
              >
                <BookmarkPlus className="size-4" />
                Salvar o filtro atual…
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Salvar segmento</DialogTitle>
            <DialogDescription>
              Guarda os filtros de agora com um nome. A equipe toda vê. &quot;Meus&quot; vale para quem abrir.
            </DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void save();
              }
            }}
            placeholder="Ex.: Quentes sem conversa há 15 dias"
            aria-label="Nome do segmento"
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setSaveOpen(false)}>
              Cancelar
            </Button>
            <Button disabled={!name.trim() || saving} onClick={() => void save()}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              Salvar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
