"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { useAuth } from "@/hooks/use-auth";
import { createClient } from "@/lib/supabase/client";
import { snoozeLabel, type ConversationState } from "@/lib/inbox/estado";

// ============================================================
// Each person's snooze, pin and "não lida" of the conversations (C2,
// migration 095), shared by the inbox list and the open thread's menu
// so both change together. Loaded once, kept in step by Realtime (a
// pin made in another tab shows here too).
//
// Rows are never deleted — a cleared pin is a NULL — because Realtime
// does not deliver filtered DELETE events.
// ============================================================

type Patch = Partial<Pick<ConversationState, "snoozed_until" | "pinned_at" | "marked_unread_at">>;

interface ConversationStatesValue {
  states: ReadonlyMap<string, ConversationState>;
  /** False until 095 is applied: the menu hides itself. */
  available: boolean;
  pin: (conversationId: string, on: boolean) => Promise<void>;
  markUnread: (conversationId: string, on: boolean) => Promise<void>;
  /** `null` cancels. Shows a toast with "Desfazer". */
  snooze: (conversationId: string, until: Date | null) => Promise<void>;
}

const EMPTY: ConversationStatesValue = {
  states: new Map(),
  available: false,
  pin: async () => {},
  markUnread: async () => {},
  snooze: async () => {},
};

const Ctx = createContext<ConversationStatesValue>(EMPTY);

const COLUMNS = "conversation_id, snoozed_until, pinned_at, marked_unread_at";

const blank = (id: string): ConversationState => ({
  conversation_id: id,
  snoozed_until: null,
  pinned_at: null,
  marked_unread_at: null,
});

export function ConversationStatesProvider({
  activeId,
  children,
}: {
  /** The open conversation: opening one clears its "não lida". */
  activeId: string | null;
  children: ReactNode;
}) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [states, setStates] = useState<Map<string, ConversationState>>(() => new Map());
  const [loaded, setLoaded] = useState(false);
  const [available, setAvailable] = useState(false);
  const statesRef = useRef(states);
  useEffect(() => {
    statesRef.current = states;
  });

  useEffect(() => {
    if (!userId) return;
    const supabase = createClient();
    let alive = true;
    void supabase
      .from("conversation_user_state")
      .select(COLUMNS)
      .eq("user_id", userId)
      .or("snoozed_until.not.is.null,pinned_at.not.is.null,marked_unread_at.not.is.null")
      .limit(2000)
      .then(({ data, error }) => {
        if (!alive) return;
        // Missing table (095 not applied): everything else works as before.
        setAvailable(!error);
        if (!error) {
          setStates(new Map(((data ?? []) as ConversationState[]).map((r) => [r.conversation_id, r])));
        }
        setLoaded(true);
      });
    const channel = supabase
      .channel(`conversation-user-state-${userId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "conversation_user_state", filter: `user_id=eq.${userId}` },
        (payload) => {
          const row = payload.new as Partial<ConversationState> | null;
          if (!row?.conversation_id) return;
          const id = row.conversation_id;
          setStates((prev) => {
            const next = new Map(prev);
            next.set(id, {
              conversation_id: id,
              snoozed_until: row.snoozed_until ?? null,
              pinned_at: row.pinned_at ?? null,
              marked_unread_at: row.marked_unread_at ?? null,
            });
            return next;
          });
        },
      )
      .subscribe();
    return () => {
      alive = false;
      void supabase.removeChannel(channel);
    };
  }, [userId]);

  /** Optimistic: the list changes at once, and goes back if the write fails. */
  const write = useCallback(
    async (conversationId: string, patch: Patch): Promise<boolean> => {
      if (!userId) return false;
      const before = statesRef.current.get(conversationId);
      setStates((prev) => new Map(prev).set(conversationId, { ...(before ?? blank(conversationId)), ...patch }));
      const { error } = await createClient()
        .from("conversation_user_state")
        .upsert({ conversation_id: conversationId, user_id: userId, ...patch }, { onConflict: "conversation_id,user_id" });
      if (error) {
        setStates((prev) => {
          const next = new Map(prev);
          if (before) next.set(conversationId, before);
          else next.delete(conversationId);
          return next;
        });
        toast.error("Não consegui salvar. Tente de novo.");
        return false;
      }
      return true;
    },
    [userId],
  );

  const pin = useCallback(
    async (id: string, on: boolean) => {
      await write(id, { pinned_at: on ? new Date().toISOString() : null });
    },
    [write],
  );

  const markUnread = useCallback(
    async (id: string, on: boolean) => {
      await write(id, { marked_unread_at: on ? new Date().toISOString() : null });
    },
    [write],
  );

  const snooze = useCallback(
    async (id: string, until: Date | null) => {
      const previous = statesRef.current.get(id)?.snoozed_until ?? null;
      const ok = await write(id, { snoozed_until: until ? until.toISOString() : null });
      if (!ok || !until) return;
      toast.success(`Adiada ${snoozeLabel(until, new Date())}`, {
        description: "Ela volta antes se o cliente escrever.",
        action: {
          label: "Desfazer",
          onClick: () => void write(id, { snoozed_until: previous }),
        },
      });
    },
    [write],
  );

  // Opening a conversation reads it: its "não lida" goes away. Once per
  // opening — marking the open one as unread keeps it so.
  const checkedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!activeId || !loaded || !userId) return;
    if (checkedFor.current === activeId) return;
    checkedFor.current = activeId;
    if (!states.get(activeId)?.marked_unread_at) return;
    void createClient()
      .from("conversation_user_state")
      .upsert({ conversation_id: activeId, user_id: userId, marked_unread_at: null }, { onConflict: "conversation_id,user_id" })
      .then(({ error }) => {
        if (error) return;
        setStates((prev) => {
          const cur = prev.get(activeId);
          return cur ? new Map(prev).set(activeId, { ...cur, marked_unread_at: null }) : prev;
        });
      });
  }, [activeId, loaded, userId, states]);

  const value = useMemo<ConversationStatesValue>(
    () => ({ states, available, pin, markUnread, snooze }),
    [states, available, pin, markUnread, snooze],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useConversationStates(): ConversationStatesValue {
  return useContext(Ctx);
}
