"use client";

import { useEffect, useMemo, useState } from "react";

import { nextTaskByDeal } from "@/lib/funil/cartao";
import { createClient } from "@/lib/supabase/client";
import type { Deal } from "@/types";

export interface BoardTask {
  id: string;
  title: string;
  due_at: string | null;
  deal_id: string | null;
}

export interface FunilExtras {
  /** The conversation of each deal's contact, to open it from the card. */
  convByContact: ReadonlyMap<string, string>;
  /** The soonest open task of each deal (095). */
  nextTask: ReadonlyMap<string, BoardTask>;
  /** Each contact's tag ids, for the tag filter. */
  tagsByContact: ReadonlyMap<string, string[]>;
}

const EMPTY: FunilExtras = { convByContact: new Map(), nextTask: new Map(), tagsByContact: new Map() };

/** In chunks: a long `in (…)` list would not fit in one URL. */
function chunks<T>(list: T[], size = 150): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * What the funnel's cards show besides the deal itself (C5): the
 * contact's conversation, the deal's next task and the contact's tags.
 * Each piece loads on its own; one missing (a migration not applied
 * yet) leaves only that piece out.
 */
export function useFunilExtras(deals: Deal[], reloadKey = 0): FunilExtras {
  const [extras, setExtras] = useState<FunilExtras>(EMPTY);
  const dealIds = useMemo(() => deals.map((d) => d.id).sort().join(","), [deals]);
  const contactIds = useMemo(
    () =>
      [...new Set(deals.map((d) => d.contact_id).filter((id): id is string => !!id))].sort().join(","),
    [deals],
  );

  useEffect(() => {
    const deal = dealIds ? dealIds.split(",") : [];
    const contact = contactIds ? contactIds.split(",") : [];
    if (deal.length === 0) return;
    let alive = true;
    const db = createClient();
    void Promise.all([
      Promise.all(
        chunks(contact).map((ids) => db.from("conversations").select("id, contact_id").in("contact_id", ids)),
      ),
      Promise.all(
        chunks(deal).map((ids) =>
          db
            .from("contact_tasks")
            .select("id, title, due_at, deal_id")
            .in("deal_id", ids)
            .is("done_at", null)
            .order("due_at", { ascending: true, nullsFirst: false }),
        ),
      ),
      Promise.all(chunks(contact).map((ids) => db.from("contact_tags").select("contact_id, tag_id").in("contact_id", ids))),
    ]).then(([convs, tasks, tags]) => {
      if (!alive) return;
      const convByContact = new Map<string, string>();
      for (const r of convs.flatMap((c) => (c.data ?? []) as { id: string; contact_id: string }[])) {
        convByContact.set(r.contact_id, r.id);
      }
      const taskRows = tasks
        .flatMap((t) => (t.data ?? []) as BoardTask[])
        .sort((a, b) => (a.due_at ?? "9999").localeCompare(b.due_at ?? "9999"));
      const tagsByContact = new Map<string, string[]>();
      for (const r of tags.flatMap((t) => (t.data ?? []) as { contact_id: string; tag_id: string }[])) {
        tagsByContact.set(r.contact_id, [...(tagsByContact.get(r.contact_id) ?? []), r.tag_id]);
      }
      setExtras({ convByContact, nextTask: nextTaskByDeal(taskRows), tagsByContact });
    });
    return () => {
      alive = false;
    };
  }, [dealIds, contactIds, reloadKey]);

  return extras;
}
