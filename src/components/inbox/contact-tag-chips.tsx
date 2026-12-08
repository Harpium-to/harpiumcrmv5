"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { BotOff, Loader2, Plus, X } from "lucide-react";
import { toast } from "sonner";

import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAccountTags } from "@/hooks/use-account-tags";
import { useAuth } from "@/hooks/use-auth";
import { createClient } from "@/lib/supabase/client";
import type { Tag } from "@/types";

import { CONTACT_TAGS_EVENT } from "./contexto-card";

// ============================================================
// The contact's tags beside their name, at the top of the conversation
// (090, Fase 6): chips with an "x", and a "+" that finds a tag or
// creates one. Tags decide which agent answers (Fase 5), so putting one
// on is one click away from where the conversation happens.
//
// The "+" (TagPicker) is shared with the contact panel's Etiquetas;
// either side tells the other through CONTACT_TAGS_EVENT.
// ============================================================

/** Chips shown before "+N" (2 since Fase 3: the header stays calm). */
const VISIBLE = 2;
/** Colour of a tag created here (the Settings palette's emerald). */
const NEW_TAG_COLOR = "#10b981";

interface Linked {
  /** contact_tags.id */
  linkId: string;
  tag: Tag;
}

/** Tell every view of this contact's tags (chips, panel, Contexto) to reload. */
export function notifyContactTags(contactId: string) {
  window.dispatchEvent(new CustomEvent(CONTACT_TAGS_EVENT, { detail: { contactId } }));
}

/** Take one tag off the contact; false when it failed (and said so). */
export async function removeContactTag(contactId: string, linkId: string): Promise<boolean> {
  const { error } = await createClient().from("contact_tags").delete().eq("id", linkId);
  if (error) {
    toast.error("Não consegui tirar a etiqueta.");
    return false;
  }
  notifyContactTags(contactId);
  return true;
}

export function ContactTagChips({ contactId }: { contactId: string }) {
  const [linked, setLinked] = useState<{ contactId: string; rows: Linked[] } | null>(null);

  const load = useCallback(async () => {
    const { data } = await createClient()
      .from("contact_tags")
      .select("id, tags(*)")
      .eq("contact_id", contactId);
    const rows = ((data ?? []) as { id: string; tags: Tag | Tag[] | null }[])
      .map((r) => ({ linkId: r.id, tag: Array.isArray(r.tags) ? r.tags[0] : r.tags }))
      .filter((r): r is Linked => !!r.tag)
      .sort((a, b) => a.tag.name.localeCompare(b.tag.name));
    setLinked({ contactId, rows });
  }, [contactId]);

  useEffect(() => {
    // load() sets state only after its query comes back, never during
    // the effect itself.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    // The Contexto card and the contact panel change tags too.
    const onChange = (e: Event) => {
      if ((e as CustomEvent<{ contactId?: string }>).detail?.contactId === contactId) void load();
    };
    window.addEventListener(CONTACT_TAGS_EVENT, onChange);
    return () => window.removeEventListener(CONTACT_TAGS_EVENT, onChange);
  }, [contactId, load]);

  const rows = useMemo(
    () => (linked?.contactId === contactId ? linked.rows : []),
    [linked, contactId],
  );
  const onContact = useMemo(() => new Set(rows.map((r) => r.tag.id)), [rows]);

  const shown = rows.slice(0, VISIBLE);
  const hidden = rows.slice(VISIBLE);

  return (
    <div className="hidden min-w-0 items-center gap-1 md:flex">
      {shown.map((row) => (
        <span
          key={row.linkId}
          className="group inline-flex max-w-[9rem] items-center gap-0.5 rounded-full py-0.5 pl-2 pr-1 text-[11px] font-medium"
          style={{ backgroundColor: `${row.tag.color}20`, color: row.tag.color }}
        >
          {row.tag.ai_never_reply ? (
            <BotOff className="h-3 w-3 shrink-0" aria-label="IA nunca responde" />
          ) : null}
          <span className="truncate">{row.tag.name}</span>
          <button
            type="button"
            onClick={() => void removeContactTag(contactId, row.linkId)}
            className="rounded-full p-0.5 opacity-0 transition-opacity hover:opacity-100 focus-visible:opacity-100 group-hover:opacity-60"
            aria-label={`Tirar a etiqueta ${row.tag.name}`}
            title="Tirar a etiqueta"
          >
            <X className="h-2.5 w-2.5" />
          </button>
        </span>
      ))}
      {hidden.length > 0 ? (
        <span
          className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground"
          title={hidden.map((r) => r.tag.name).join(", ")}
        >
          +{hidden.length}
        </span>
      ) : null}

      <TagPicker contactId={contactId} onContact={onContact} />
    </div>
  );
}

/**
 * The "+" that finds a tag of this CRM or creates one, and puts it on
 * the contact. `label` turns the round "+" into a "+ Adicionar" button.
 */
export function TagPicker({
  contactId,
  onContact,
  label,
  className,
  align = "start",
}: {
  contactId: string;
  /** Ids of the tags the contact already has: left out of the list. */
  onContact: Set<string>;
  label?: string;
  className?: string;
  align?: "start" | "end";
}) {
  const { user, accountId, canEditSettings } = useAuth();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const { tags, reload: reloadTags } = useAccountTags(open);

  const q = query.trim().toLowerCase();
  const options = tags.filter((t) => !onContact.has(t.id) && (!q || t.name.toLowerCase().includes(q)));
  const exact = tags.some((t) => t.name.trim().toLowerCase() === q);

  const add = async (tag: Tag) => {
    setBusy(true);
    try {
      const { error } = await createClient()
        .from("contact_tags")
        .insert({ contact_id: contactId, tag_id: tag.id });
      if (error && error.code !== "23505") {
        toast.error("Não consegui pôr a etiqueta.");
        return;
      }
      setQuery("");
      setOpen(false);
      notifyContactTags(contactId);
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    const name = query.trim();
    if (!name || !user || !accountId) return;
    setBusy(true);
    try {
      const { data, error } = await createClient()
        .from("tags")
        .insert({ user_id: user.id, account_id: accountId, name, color: NEW_TAG_COLOR })
        .select("*")
        .single();
      if (error || !data) {
        toast.error("Não consegui criar a etiqueta.");
        return;
      }
      await reloadTags();
      await add(data as Tag);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger
        className={
          className ??
          (label
            ? "inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium normal-case tracking-normal text-primary transition-colors hover:bg-primary/10"
            : "inline-flex h-5 w-5 items-center justify-center rounded-full border border-dashed border-border text-muted-foreground hover:border-primary hover:text-primary")
        }
        aria-label="Pôr etiqueta"
        title="Pôr etiqueta"
      >
        <Plus className="h-3 w-3" />
        {label}
      </PopoverTrigger>
      <PopoverContent className="w-60 p-2" align={align} sideOffset={6}>
        <Input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar ou criar etiqueta"
          className="h-8 text-xs"
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            if (options[0]) void add(options[0]);
            else if (q && !exact && canEditSettings) void create();
          }}
        />
        <div className="mt-2 max-h-56 space-y-0.5 overflow-y-auto">
          {options.map((tag) => (
            <button
              key={tag.id}
              type="button"
              disabled={busy}
              onClick={() => void add(tag)}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs hover:bg-muted"
            >
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: tag.color }} />
              <span className="truncate">{tag.name}</span>
            </button>
          ))}
          {q && !exact ? (
            canEditSettings ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void create()}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-primary hover:bg-muted"
              >
                {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
                <span className="truncate">Criar “{query.trim()}”</span>
              </button>
            ) : (
              <p className="px-2 py-1 text-[11px] text-muted-foreground">
                Só quem administra o CRM cria etiquetas novas.
              </p>
            )
          ) : null}
          {!q && options.length === 0 ? (
            <p className="px-2 py-1 text-[11px] text-muted-foreground">
              {tags.length === 0 ? "Nenhuma etiqueta ainda: digite para criar." : "O contato já tem todas."}
            </p>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
