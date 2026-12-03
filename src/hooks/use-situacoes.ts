"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { createClient } from "@/lib/supabase/client";
import {
  isSituacao,
  situacaoExibida,
  situacaoPelosDados,
  type Situacao,
} from "@/lib/contexto/situacao";
import type { Conversation } from "@/types";

// ============================================================
// The situation of every conversation the Inbox lists — Cliente, Em
// negociação, Quer ser cliente… — for the pill next to the name (088).
//
// One call for many conversations (conversation_situations, under the
// caller's RLS), asked once per conversation per visit; a conversation
// that arrives later is asked when it shows up. The open conversation's
// card tells the list when its situation changes (`definir`).
// Before 088 the call fails and the list simply shows no pills.
// ============================================================

/** Ids per call; the database reads at most 1000. */
const PER_CALL = 500;

export interface SituacaoRow {
  conversation_id: string;
  ganho: boolean;
  aberto: boolean;
  perdido: boolean;
  lead: boolean;
  ia_situacao: string | null;
  ia_situacao_dados: string | null;
}

/** One row of conversation_situations → the situation to show. Pure. */
export function situacaoDaLinha(r: SituacaoRow): Situacao {
  const dados = situacaoPelosDados({
    ganho: r.ganho,
    aberto: r.aberto,
    perdido: r.perdido,
    lead: r.lead,
  });
  const ia =
    isSituacao(r.ia_situacao) && isSituacao(r.ia_situacao_dados)
      ? { situacao: r.ia_situacao, situacaoDados: r.ia_situacao_dados }
      : null;
  return situacaoExibida(dados, ia);
}

export function useSituacoes(conversations: Conversation[]) {
  const [situacoes, setSituacoes] = useState<Record<string, Situacao>>({});
  const asked = useRef(new Set<string>());
  const stopped = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The list changes with every message; only conversations not asked
  // yet are asked, and an answer in flight is kept even if the list
  // changed meanwhile.
  useEffect(() => {
    if (stopped.current) return;
    const ids = conversations.map((c) => c.id).filter((id) => !asked.current.has(id));
    if (ids.length === 0) return;
    for (const id of ids) asked.current.add(id);

    void (async () => {
      const supabase = createClient();
      for (let i = 0; i < ids.length; i += PER_CALL) {
        const chunk = ids.slice(i, i + PER_CALL);
        const { data, error } = await supabase.rpc("conversation_situations", { p_ids: chunk });
        if (error) {
          // 088 not applied yet, or the network: no pills, and no retry storm.
          stopped.current = true;
          return;
        }
        if (!mounted.current) return;
        const found: Record<string, Situacao> = {};
        for (const row of (data ?? []) as SituacaoRow[]) {
          found[row.conversation_id] = situacaoDaLinha(row);
        }
        // What the open conversation's card said meanwhile is newer.
        setSituacoes((prev) => ({ ...found, ...prev }));
      }
    })();
  }, [conversations]);

  /** The open conversation's card read it again: the list follows. */
  const definir = useCallback((conversationId: string, situacao: Situacao) => {
    setSituacoes((prev) =>
      prev[conversationId] === situacao ? prev : { ...prev, [conversationId]: situacao },
    );
  }, []);

  return { situacoes, definir };
}
