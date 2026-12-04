"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronDown, X } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { createClient } from "@/lib/supabase/client";
import type { OwnerFilter } from "@/lib/funil/cartao";
import { cn } from "@/lib/utils";
import type { Deal, Tag } from "@/types";

const trigger =
  "inline-flex h-9 items-center gap-1 rounded-lg border border-border bg-card px-3 text-sm hover:bg-muted data-[popup-open]:bg-muted";

/**
 * The funnel's filters (C5): whose deals (mine, nobody's, a person's)
 * and the contact's tags (any of them). The board and its numbers
 * follow.
 */
export function FunilFilters({
  deals,
  owner,
  onOwner,
  tagIds,
  onTagIds,
  tagsByContact,
  myProfileId,
}: {
  deals: Deal[];
  owner: OwnerFilter;
  onOwner: (owner: OwnerFilter) => void;
  tagIds: string[];
  onTagIds: (ids: string[]) => void;
  tagsByContact: ReadonlyMap<string, string[]>;
  myProfileId: string | null;
}) {
  const [tags, setTags] = useState<Tag[]>([]);
  useEffect(() => {
    let alive = true;
    void createClient()
      .from("tags")
      .select("*")
      .order("name")
      .then(({ data }) => {
        if (alive) setTags((data ?? []) as Tag[]);
      });
    return () => {
      alive = false;
    };
  }, []);

  // The people who have deals on this funnel, by name.
  const people = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of deals) {
      if (d.assigned_to && d.assignee?.full_name && d.assigned_to !== myProfileId) {
        m.set(d.assigned_to, d.assignee.full_name);
      }
    }
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], "pt-BR"));
  }, [deals, myProfileId]);

  // Only tags some contact on the board carries.
  const usedTags = useMemo(() => {
    const used = new Set<string>();
    for (const ids of tagsByContact.values()) for (const id of ids) used.add(id);
    return tags.filter((t) => used.has(t.id) || tagIds.includes(t.id));
  }, [tags, tagsByContact, tagIds]);

  const ownerLabel =
    owner === "all"
      ? "Todos os responsáveis"
      : owner === "mine"
        ? "Meus negócios"
        : owner === "none"
          ? "Sem responsável"
          : (people.find(([id]) => id === owner)?.[1] ?? "Responsável");

  const toggleTag = (id: string) =>
    onTagIds(tagIds.includes(id) ? tagIds.filter((t) => t !== id) : [...tagIds, id]);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <DropdownMenu>
        <DropdownMenuTrigger className={cn(trigger, owner !== "all" ? "text-primary" : "text-foreground")}>
          <span className="max-w-[10rem] truncate">{ownerLabel}</span>
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-72 w-56 border-border bg-popover">
          {(
            [
              ["all", "Todos os responsáveis"],
              ["mine", "Meus negócios"],
              ["none", "Sem responsável"],
            ] as const
          ).map(([value, label]) => (
            <DropdownMenuItem
              key={value}
              onClick={() => onOwner(value)}
              className={cn("text-sm", owner === value ? "text-primary" : "text-popover-foreground")}
            >
              {label}
            </DropdownMenuItem>
          ))}
          {people.length > 0 ? <DropdownMenuSeparator /> : null}
          {people.map(([id, name]) => (
            <DropdownMenuItem
              key={id}
              onClick={() => onOwner(id)}
              className={cn("text-sm", owner === id ? "text-primary" : "text-popover-foreground")}
            >
              <span className="truncate">{name}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      {usedTags.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger className={cn(trigger, tagIds.length > 0 ? "text-primary" : "text-foreground")}>
            Etiquetas
            {tagIds.length > 0 ? (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                {tagIds.length}
              </span>
            ) : null}
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-72 w-56 border-border bg-popover">
            {usedTags.map((tag) => (
              <DropdownMenuCheckboxItem
                key={tag.id}
                checked={tagIds.includes(tag.id)}
                onCheckedChange={() => toggleTag(tag.id)}
                className="text-sm text-popover-foreground"
              >
                <span className="flex items-center gap-2">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: tag.color }} />
                  <span className="truncate">{tag.name}</span>
                </span>
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}

      {owner !== "all" || tagIds.length > 0 ? (
        <button
          type="button"
          onClick={() => {
            onOwner("all");
            onTagIds([]);
          }}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <X className="h-3 w-3" />
          Limpar filtros
        </button>
      ) : null}
    </div>
  );
}
