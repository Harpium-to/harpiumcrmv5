"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

const KEY = (id: string) => `harpium.inbox.painel.${id}.aberto`;

function readOpen(id: string, fallback: boolean): boolean {
  try {
    const stored = window.localStorage.getItem(KEY(id));
    if (stored === "1") return true;
    if (stored === "0") return false;
  } catch {
    // Private mode: just the default.
  }
  return fallback;
}

/**
 * One fold of the contact panel (plano-agente-autonomo, Fase 3): the
 * title row opens and closes it, and each person's choice is kept per
 * section. Closed by default, so the panel shows the contact first and
 * the rest only on request. The content is not mounted while closed.
 */
export function SidebarSection({
  id,
  icon,
  title,
  count,
  action,
  defaultOpen = false,
  className,
  children,
}: {
  id: string;
  icon: ReactNode;
  title: ReactNode;
  /** Shown beside the title while closed, e.g. how many deals. */
  count?: number;
  /** A button kept on the title row (e.g. "+ Negócio"); never toggles. */
  action?: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();

  // The stored choice is read after mount, so the server render and the
  // first client render agree.
  useEffect(() => {
    setOpen(readOpen(id, defaultOpen));
  }, [id, defaultOpen]);

  const toggle = () => {
    setOpen((was) => {
      const next = !was;
      try {
        window.localStorage.setItem(KEY(id), next ? "1" : "0");
      } catch {
        // Not kept, still toggles.
      }
      return next;
    });
  };

  return (
    <section className={cn("border-t border-border py-3", className)}>
      <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-controls={bodyId}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md text-left uppercase transition-colors hover:text-foreground"
        >
          <ChevronRight
            className={cn("h-3 w-3 shrink-0 transition-transform duration-200", open && "rotate-90")}
          />
          <span className="flex items-center gap-2 [&_svg]:h-3 [&_svg]:w-3">{icon}</span>
          <span className="truncate">{title}</span>
          {!open && count ? (
            <span className="rounded-full bg-muted px-1.5 py-px text-[10px] font-medium normal-case tracking-normal text-muted-foreground">
              {count}
            </span>
          ) : null}
        </button>
        {action ? <span className="ml-auto shrink-0">{action}</span> : null}
      </div>
      {open ? (
        <div id={bodyId} className="motion-enter mt-2">
          {children}
        </div>
      ) : null}
    </section>
  );
}
