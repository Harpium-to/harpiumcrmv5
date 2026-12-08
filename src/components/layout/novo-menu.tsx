"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CalendarPlus, Handshake, ListPlus, Plus, UserPlus } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { isOnNovoPage, NOVO_EVENT, novoHref, type NovoKind } from "@/lib/busca-global";
import { defaultSectionFor } from "@/lib/nav";
import { cn } from "@/lib/utils";

const ITEMS: { kind: NovoKind; label: string; icon: typeof Plus }[] = [
  { kind: "contato", label: "Contato", icon: UserPlus },
  { kind: "negocio", label: "Negócio", icon: Handshake },
  { kind: "tarefa", label: "Tarefa", icon: ListPlus },
  { kind: "horario", label: "Horário na agenda", icon: CalendarPlus },
];

/** "Novo" in the top bar (C4): the four things made all day, from any
 *  screen, each in its own page's form. Not for read-only members. */
export function NovoMenu({ className }: { className?: string }) {
  const canCreate = useCan("send-messages");
  const { accountRole } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  if (!canCreate) return null;

  const go = (kind: NovoKind) => {
    const defaultTab = defaultSectionFor(pathname, accountRole);
    if (isOnNovoPage(kind, pathname, params.get("tab"), defaultTab)) {
      window.dispatchEvent(new CustomEvent(NOVO_EVENT, { detail: { kind } }));
    } else {
      router.push(novoHref(kind));
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Novo"
        title="Novo contato, negócio, tarefa ou horário"
        // An action, not a section: the accent, lightly, so it never
        // reads as one of the screen's tabs beside it.
        className={cn(
          "inline-flex h-10 items-center gap-1.5 rounded-full bg-primary/12 px-3 text-sm font-medium text-primary ring-1 ring-primary/25 transition-colors ring-inset hover:bg-primary/18 data-popup-open:bg-primary/18",
          className,
        )}
      >
        <Plus className="size-4" />
        <span className="hidden 2xl:inline">Novo</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52 border-border bg-popover">
        {ITEMS.map(({ kind, label, icon: Icon }) => (
          <DropdownMenuItem key={kind} onClick={() => go(kind)} className="text-sm">
            <Icon className="h-4 w-4" />
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
