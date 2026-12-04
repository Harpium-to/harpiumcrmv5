"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { CornerDownLeft, Handshake, ListChecks, Loader2, Search, User, type LucideIcon } from "lucide-react";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useModKey } from "@/components/inbox/conversation-shortcuts";
import { useAuth } from "@/hooks/use-auth";
import { useCrmContext } from "@/hooks/use-crm-context";
import { matchPages, searchAll, type SearchGroups, type SearchHit } from "@/lib/busca-global";
import { moveHighlight } from "@/lib/inbox/slash";
import { NAV_ITEMS, visibleNavGroups } from "@/lib/nav";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

const EMPTY: SearchGroups = { contatos: [], negocios: [], tarefas: [] };

const GROUPS: { key: keyof SearchGroups; label: string; icon: LucideIcon }[] = [
  { key: "contatos", label: "Contatos e conversas", icon: User },
  { key: "negocios", label: "Negócios", icon: Handshake },
  { key: "tarefas", label: "Tarefas", icon: ListChecks },
];

/**
 * Busca global (C4): ⌘K / Ctrl+K from anywhere — a contact (Enter opens
 * the conversation, when there is one), a deal, an open task, a screen.
 * Arrows move, Enter opens.
 */
export function BuscaGlobal({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const mod = useModKey();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Buscar"
        title={`Buscar contato, negócio, tarefa ou tela (${mod} K)`}
        // Looks like a field (sunk, square-ish), not like a section
        // pill: the bar's tabs sit right beside it.
        className={cn(
          "inline-flex h-10 items-center gap-2 rounded-xl bg-foreground/[0.05] px-3 text-sm text-muted-foreground ring-1 ring-foreground/10 transition-colors ring-inset hover:bg-foreground/[0.08] hover:text-foreground 2xl:w-44",
          className,
        )}
      >
        <Search className="size-4 shrink-0" />
        <span className="hidden flex-1 text-left 2xl:inline">Buscar…</span>
        <kbd className="hidden rounded border border-border bg-background/60 px-1 text-[10px] text-muted-foreground xl:inline">
          {mod} K
        </kbd>
      </button>
      {open ? <SearchDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function SearchDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const tNav = useTranslations("Sidebar");
  const { accountId, accountRole } = useAuth();
  const viaAgency = useCrmContext(accountId)?.viaAgency ?? false;
  const [q, setQ] = useState("");
  const [groups, setGroups] = useState<SearchGroups>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const term = q.trim();

  useEffect(() => {
    if (term.length < 2 || !accountId) return;
    let alive = true;
    const timer = setTimeout(() => {
      setLoading(true);
      void searchAll(createClient(), accountId, term).then((g) => {
        if (!alive) return;
        setGroups(g);
        setLoading(false);
        setHighlight(0);
      });
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [term, accountId]);

  const pages = useMemo<SearchHit[]>(() => {
    const groupsAllowed = visibleNavGroups(accountRole ?? null, viaAgency);
    const items = NAV_ITEMS.filter((n) => groupsAllowed.includes(n.group));
    return matchPages(items, term, (n) => tNav(n.labelKey))
      .slice(0, 4)
      .map((n) => ({ key: `p-${n.href}`, kind: "pagina" as const, title: tNav(n.labelKey), href: n.href }));
  }, [term, accountRole, viaAgency, tNav]);

  const shown: SearchGroups = term.length < 2 ? EMPTY : groups;
  const flat = useMemo(
    () => [...shown.contatos, ...shown.negocios, ...shown.tarefas, ...pages],
    [shown, pages],
  );
  const active = Math.min(highlight, Math.max(0, flat.length - 1));

  const go = (href: string) => {
    onClose();
    router.push(href);
  };

  const position = new Map(flat.map((hit, i) => [hit.key, i]));
  const row = (hit: SearchHit, Icon: LucideIcon) => {
    const i = position.get(hit.key) ?? -1;
    return (
      <li key={hit.key} role="option" aria-selected={i === active}>
        <div
          className={cn(
            "flex items-center gap-3 rounded-lg px-3 py-2",
            i === active ? "bg-muted" : "hover:bg-muted/60",
          )}
          onMouseEnter={() => setHighlight(i)}
        >
          <button type="button" onClick={() => go(hit.href)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
            <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-foreground">{hit.title}</span>
              {hit.subtitle ? (
                <span className="block truncate text-xs text-muted-foreground">{hit.subtitle}</span>
              ) : null}
            </span>
            {i === active ? <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : null}
          </button>
          {hit.alt ? (
            <button
              type="button"
              onClick={() => go(hit.alt!.href)}
              className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-card hover:text-foreground"
            >
              {hit.alt.label}
            </button>
          ) : null}
        </div>
      </li>
    );
  };

  const nothing = term.length >= 2 && !loading && flat.length === 0;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="top-[15%] translate-y-0 gap-0 p-0 sm:max-w-lg" showCloseButton={false}>
        <DialogTitle className="sr-only">Buscar no CRM</DialogTitle>
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input
            autoFocus
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setHighlight(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setHighlight(moveHighlight(active, e.key === "ArrowDown" ? 1 : -1, flat.length));
              } else if (e.key === "Enter") {
                e.preventDefault();
                const hit = flat[active];
                if (hit) go(hit.href);
              }
            }}
            placeholder="Contato, telefone, negócio, tarefa ou tela"
            aria-label="Buscar no CRM"
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          {loading ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" /> : null}
        </div>
        <div className="max-h-[60vh] overflow-y-auto p-2">
          {term.length < 2 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              Digite pelo menos 2 letras ou números.
            </p>
          ) : nothing ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">Nada encontrado com “{term}”.</p>
          ) : (
            <>
              {GROUPS.map(({ key, label, icon }) =>
                shown[key].length > 0 ? (
                  <section key={key} className="mb-1">
                    <h3 className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      {label}
                    </h3>
                    <ul role="listbox">{shown[key].map((hit) => row(hit, icon))}</ul>
                  </section>
                ) : null,
              )}
              {pages.length > 0 ? (
                <section className="mb-1">
                  <h3 className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Telas
                  </h3>
                  <ul role="listbox">{pages.map((hit) => row(hit, Search))}</ul>
                </section>
              ) : null}
            </>
          )}
        </div>
        <div className="flex items-center gap-3 border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
          <span>↑ ↓ para escolher</span>
          <span>Enter para abrir</span>
          <span>Esc para fechar</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
