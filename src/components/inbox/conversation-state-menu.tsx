"use client";

import { useState } from "react";
import { Bot, BotOff, Clock, MailOpen, MailWarning, MoreHorizontal, Pin, PinOff, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useConversationStates } from "@/hooks/use-conversation-states";
import { useNow } from "@/hooks/use-now";
import {
  isMarkedUnread,
  isPinned,
  isSnoozed,
  parseCustomSnooze,
  snoozeLabel,
  snoozeOptions,
} from "@/lib/inbox/estado";
import { cn } from "@/lib/utils";

/** Fired after "IA nunca responde" changes on a contact, so the list redraws it at once. */
export const IA_NUNCA_RESPONDE_EVENT = "harpium:ia-nunca-responde";
export type IaNuncaRespondeDetail = { contactId: string; ligar: boolean };

/** "2026-12-05T09:00" for a datetime-local input, in local time. */
function localInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * "…" of a conversation (C2): pin it on top, mark it unread, snooze it
 * until a time. Personal — nobody else's list changes. In the list's
 * rows and in the open conversation's header.
 */
export function ConversationStateMenu({
  conversationId,
  className,
  align = "end",
  open,
  onOpenChange,
  children,
  contactId,
  iaBloqueada = false,
}: {
  conversationId: string;
  className?: string;
  align?: "start" | "end";
  /** Controlled, so a right-click on the row can open it. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * More items on top (the open conversation's header puts Buscar,
   * Lembrar amanhã, Atualizar and the contact panel here, so the
   * header keeps three buttons — Fase 3 of docs/plano-agente-autonomo.md).
   */
  children?: React.ReactNode;
  /**
   * The conversation's contact, for "IA nunca responde" (a shortcut to
   * the tags marked that way, 097), and whether it is on now.
   */
  contactId?: string | null;
  iaBloqueada?: boolean;
}) {
  const { states, available, pin, markUnread, snooze } = useConversationStates();
  const [mudandoIa, setMudandoIa] = useState(false);
  const alternarIa = async () => {
    if (!contactId || mudandoIa) return;
    const ligar = !iaBloqueada;
    setMudandoIa(true);
    try {
      const res = await fetch(`/api/contacts/${contactId}/ia-nunca-responde`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ligar }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        toast.error(j?.error ?? "Não foi possível mudar a IA deste contato.");
        return;
      }
      window.dispatchEvent(
        new CustomEvent<IaNuncaRespondeDetail>(IA_NUNCA_RESPONDE_EVENT, { detail: { contactId, ligar } }),
      );
      toast.success(ligar ? "A IA não vai mais responder este contato." : "A IA volta a responder este contato.");
    } catch {
      toast.error("Sem conexão. Tente de novo.");
    } finally {
      setMudandoIa(false);
    }
  };
  const nowMs = useNow(60_000);
  const [customOpen, setCustomOpen] = useState(false);
  const [custom, setCustom] = useState("");

  if (!available && !children && !contactId) return null;
  const now = new Date(nowMs);
  const state = states.get(conversationId);
  const pinned = isPinned(state);
  const unread = isMarkedUnread(state);
  const snoozed = isSnoozed(state, now);
  const customDate = parseCustomSnooze(custom, now);

  return (
    <>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger
          aria-label="Mais ações da conversa"
          title={children ? "Mais ações" : "Fixar, marcar como não lida, adiar"}
          className={cn(
            "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
            className,
          )}
        >
          <MoreHorizontal className="h-4 w-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align={align} className="w-60 border-border bg-popover">
          {children}
          {children && available ? <DropdownMenuSeparator /> : null}
          {available ? (
          <>
          <DropdownMenuItem onClick={() => void pin(conversationId, !pinned)} className="text-sm">
            {pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
            {pinned ? "Desafixar" : "Fixar no topo"}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void markUnread(conversationId, !unread)} className="text-sm">
            {unread ? <MailOpen className="h-4 w-4" /> : <MailWarning className="h-4 w-4" />}
            {unread ? "Marcar como lida" : "Marcar como não lida"}
          </DropdownMenuItem>
          </>
          ) : null}
          {contactId ? (
            <DropdownMenuItem onClick={() => void alternarIa()} disabled={mudandoIa} className="text-sm">
              {iaBloqueada ? <Bot className="h-4 w-4" /> : <BotOff className="h-4 w-4" />}
              {iaBloqueada ? "Deixar a IA responder" : "IA nunca responde"}
            </DropdownMenuItem>
          ) : null}
          {available ? (
          <>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              {snoozed && state?.snoozed_until
                ? `Adiada ${snoozeLabel(new Date(state.snoozed_until), now)}`
                : "Adiar — some da lista até"}
            </DropdownMenuLabel>
            {snoozeOptions(now).map((o) => (
              <DropdownMenuItem key={o.key} onClick={() => void snooze(conversationId, o.until)} className="text-sm">
                <Clock className="h-4 w-4" />
                <span className="flex-1">{o.label}</span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem
              onClick={() => {
                setCustom(localInput(new Date(nowMs + 2 * 3_600_000)));
                setCustomOpen(true);
              }}
              className="text-sm"
            >
              <Clock className="h-4 w-4" />
              Escolher data e hora…
            </DropdownMenuItem>
            {snoozed ? (
              <DropdownMenuItem onClick={() => void snooze(conversationId, null)} className="text-sm">
                <X className="h-4 w-4" />
                Tirar o adiamento
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuGroup>
          </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={customOpen} onOpenChange={setCustomOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Adiar até</DialogTitle>
            <DialogDescription>
              A conversa some da sua lista até lá e você recebe um aviso quando ela voltar. Se o cliente
              escrever antes, ela volta na hora.
            </DialogDescription>
          </DialogHeader>
          <Input
            type="datetime-local"
            value={custom}
            min={localInput(now)}
            onChange={(e) => setCustom(e.target.value)}
            aria-label="Data e hora"
            className="border-border bg-muted text-foreground"
          />
          {custom && !customDate ? (
            <p className="text-xs text-destructive">Escolha um horário daqui pra frente.</p>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setCustomOpen(false)}>
              Cancelar
            </Button>
            <Button
              disabled={!customDate}
              onClick={() => {
                if (!customDate) return;
                setCustomOpen(false);
                void snooze(conversationId, customDate);
              }}
            >
              Adiar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
