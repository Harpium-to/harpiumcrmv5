"use client";

import { blockingTagOf } from "@/lib/contacts/ai-block";
import { useState, useEffect, useCallback, useRef, useMemo, type ReactNode } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { usePresence } from "@/hooks/use-presence";
import { PresenceDot } from "@/components/presence/presence-dot";
import { presenceLabel } from "@/lib/presence";
import { cn } from "@/lib/utils";
import type {
  Conversation,
  Message,
  MessageReaction,
  Contact,
  ConversationStatus,
  MessageTemplate,
  InteractiveMessagePayload,
} from "@/types";
import {
  MessageSquare,
  ChevronDown,
  UserPlus,
  Hand,
  ArrowRightLeft,
  StickyNote,
  Search,
  Clock,
  ArrowLeft,
  RefreshCw,
  PanelRightOpen,
  PanelRightClose,
  ChevronUp,
  Loader2,
} from "lucide-react";
import { format, isToday, isYesterday } from "date-fns";
import { sessionWindow, type WindowRule } from "@/lib/inbox/session-window";
import { MESSAGE_PAGE, MESSAGE_PAGES_FOR_CUSTOMER, pageWasFull, prependOlder } from "@/lib/inbox/paginas";
import { ptBR } from "date-fns/locale";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { MessageBubble } from "./message-bubble";
import { MessageActions } from "./message-actions";
import {
  MessageComposer,
  CHAT_MEDIA_BUCKET,
  type SendMediaPayload,
} from "./message-composer";
import { deleteAccountMedia } from "@/lib/storage/upload-media";
import { TemplatePicker } from "./template-picker";
import { AiThreadBanner } from "./ai-thread-banner";
import { AiPendingReply } from "./ai-pending-reply";
import { ContactTagChips } from "./contact-tag-chips";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TransferDialog, type TransferOutcome } from "./transfer-dialog";
import { RemindTomorrowButton } from "@/components/tasks/remind-tomorrow-button";
import { ConversationStateMenu } from "@/components/inbox/conversation-state-menu";
import { ScheduledStrip } from "@/components/inbox/scheduled-strip";
import {
  announceNotesChanged,
  mentionName,
  noteSegments,
  NOTES_CHANGED_EVENT,
} from "@/lib/inbox/notas";
import { inboxKey, OPEN_NOTE_EVENT } from "@/lib/inbox/atalhos";
import { ATTACH_FILE_EVENT } from "@/lib/inbox/arquivos";
import { ThreadSearch } from "./thread-search";
import { useCan } from "@/hooks/use-can";
import { useMembers, useTeams } from "@/hooks/use-atendimento";
import { describeTransfer, type TransferEvent } from "@/lib/atendimento/historico";
import { buildReplyPreview } from "./reply-quote";
import { toast } from "sonner";

interface ReplyDraft {
  id: string;
  authorLabel: string;
  preview: string;
}

function renderTemplateBody(body: string, params: string[]): string {
  return body.replace(/\{\{(\d+)\}\}/g, (_, raw) => {
    const idx = Number(raw) - 1;
    return params[idx] ?? `{{${raw}}}`;
  });
}

interface MessageThreadProps {
  conversation: Conversation | null;
  contact: Contact | null;
  messages: Message[];
  /** The conversation's newest page. `resync`: the same conversation
   *  read again — keep what was opened further back (C8). */
  onMessagesLoaded: (messages: Message[], opts?: { resync: boolean }) => void;
  /** An older page (oldest first), to go before the ones on screen (C8). */
  onOlderMessagesLoaded?: (older: Message[]) => void;
  onNewMessage: (message: Message) => void;
  onUpdateMessage: (id: string, updates: Partial<Message>) => void;
  onStatusChange: (conversationId: string, status: ConversationStatus) => void;
  onAssignChange: (
    conversationId: string,
    assignedAgentId: string | null,
    /** The setor it is in after the change (077); undefined = unchanged. */
    teamId?: string | null,
  ) => void;
  /** Open conversations each person owns, for the "Transferir" dialog. */
  openCountByUser?: Record<string, number>;
  /**
   * On mobile, the thread is shown full-screen with the conversation list
   * hidden. This callback lets the page deselect the active conversation
   * and reveal the list again. Rendered as a back-arrow in the header on
   * mobile only.
   */
  onBack?: () => void;
  /**
   * Increment to force the messages + reactions fetch effects to refire.
   * Parent bumps this on realtime reconnect / tab visibility → visible
   * so the open thread catches up on any events sent while the WS was
   * disconnected or the tab was throttled. Optional so existing callers
   * keep working.
   */
  resyncToken?: number;
  /**
   * Fired by the manual-refresh button in the thread header. The parent
   * typically bumps the same `resyncToken` it controls — this gives the
   * user a way to force a refetch when they suspect realtime missed an
   * event (or they're impatient). Optional so existing callers keep
   * working; the button is only rendered when this is provided.
   */
  onRefresh?: () => void;
  /**
   * Desktop-only contact-panel toggle. The page owns the open/closed
   * state (it's the one that renders the sidebar), so the thread just
   * reflects it and asks the page to flip it. Both optional so existing
   * callers keep working; the toggle button only renders when
   * `onToggleContactPanel` is wired up.
   */
  contactPanelOpen?: boolean;
  onToggleContactPanel?: () => void;
  /**
   * Whose 24h rule applies: 'meta' (official API, the default) or
   * 'none' (QR code, where the window never closes).
   */
  windowRule?: WindowRule;
  /** Open the template picker once when this conversation shows up ("Nova conversa"). */
  autoOpenTemplatesFor?: string | null;
  onTemplatesAutoOpened?: () => void;
  /** Drawn under the header: the "Contexto" card (088). */
  contextSlot?: ReactNode;
}

function formatDateSeparator(dateStr: string, t: ReturnType<typeof useTranslations>): string {
  const date = new Date(dateStr);
  if (isToday(date)) return t("today");
  if (isYesterday(date)) return t("yesterday");
  return format(date, "d 'de' MMMM 'de' yyyy", { locale: ptBR });
}

/** An internal note (C2): a contact note, shown among the messages. */
interface ThreadNote {
  id: string;
  user_id: string | null;
  note_text: string;
  created_at: string;
}

/** A message, a line of the conversation's history (who passed it to
 *  whom), or an internal note. */
type ThreadItem =
  | { kind: "message"; at: string; message: Message }
  | { kind: "transfer"; at: string; event: TransferEvent }
  | { kind: "note"; at: string; note: ThreadNote };

function groupItemsByDate(messages: Message[], transfers: TransferEvent[], notes: ThreadNote[] = []) {
  // Notes older than the first loaded message belong to a past the
  // thread does not show; they stay in the contact's notes.
  const first = messages[0]?.created_at ?? null;
  const items: ThreadItem[] = [
    ...messages.map((message) => ({ kind: "message" as const, at: message.created_at, message })),
    ...transfers.map((event) => ({ kind: "transfer" as const, at: event.created_at, event })),
    ...notes
      .filter((note) => !first || note.created_at >= first)
      .map((note) => ({ kind: "note" as const, at: note.created_at, note })),
  ];
  // Stable for equal timestamps: messages keep their own order.
  items.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

  const groups: { date: string; items: ThreadItem[] }[] = [];
  let currentDate = "";
  for (const item of items) {
    const day = format(new Date(item.at), "yyyy-MM-dd");
    if (day !== currentDate) {
      currentDate = day;
      groups.push({ date: item.at, items: [item] });
    } else {
      groups[groups.length - 1].items.push(item);
    }
  }
  return groups;
}

const STATUS_OPTIONS: { label: string; value: ConversationStatus; color: string }[] = [
  { label: "Open", value: "open", color: "text-primary" },
  { label: "Pending", value: "pending", color: "text-amber-400" },
  { label: "Closed", value: "closed", color: "text-muted-foreground" },
];

/**
 * WhatsApp-style doodle background applied to the chat area (both the
 * active thread and the empty state). The SVG tile lives at
 * `/public/inbox-doodle.svg`; the slate-950 colour sits underneath so
 * the doodles read as a subtle pattern rather than a stark grid.
 *
 * Defined once at module scope so the two render paths can't drift —
 * if we ever switch the asset, both spots update together.
 */
const DOODLE_BG_CLASSES =
  "bg-background bg-[url('/inbox-doodle.svg')] bg-repeat";

export function MessageThread({
  conversation,
  contact,
  messages,
  onMessagesLoaded,
  onOlderMessagesLoaded,
  onNewMessage,
  onUpdateMessage,
  onStatusChange,
  onAssignChange,
  onBack,
  resyncToken = 0,
  onRefresh,
  contactPanelOpen,
  onToggleContactPanel,
  openCountByUser,
  windowRule = "meta",
  autoOpenTemplatesFor = null,
  onTemplatesAutoOpened,
  contextSlot,
}: MessageThreadProps) {
  const t = useTranslations("Inbox.messageThread");
  const tTimer = useTranslations("Inbox.sessionTimer");
  const tQuote = useTranslations("Inbox.replyQuote");

  const { user } = useAuth();
  const { getPresence, getRow, now } = usePresence();
  const [loading, setLoading] = useState(false);
  /** The conversation whose messages are in `messages` (set when its fetch ends). */
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const { members } = useMembers();
  const { teams } = useTeams();
  const [transferOpen, setTransferOpen] = useState(false);
  const [transfers, setTransfers] = useState<TransferEvent[]>([]);
  const [notes, setNotes] = useState<ThreadNote[]>([]);
  const [notesKey, setNotesKey] = useState(0);
  const [reactions, setReactions] = useState<MessageReaction[]>([]);
  // Purely visual spin state for the manual-refresh button. The actual
  // refetch is fire-and-forget through `onRefresh` (which bumps the
  // parent's resyncToken); the 700ms spin is just feedback so the click
  // doesn't feel like a no-op. Cleared via the timer ref on unmount.
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);
  const handleRefreshClick = useCallback(() => {
    if (isRefreshing || !onRefresh) return;
    setIsRefreshing(true);
    onRefresh();
    refreshTimerRef.current = setTimeout(() => {
      setIsRefreshing(false);
      refreshTimerRef.current = null;
    }, 700);
  }, [isRefreshing, onRefresh]);
  const [replyTo, setReplyTo] = useState<ReplyDraft | null>(null);

  // The conversation's history (076): who passed it to whom, shown as
  // lines between the messages. Refetched when the owner or the setor
  // changes (realtime brings the conversation row). A database without
  // 076 simply has none.
  const transferKey = `${conversation?.id ?? ""}|${conversation?.assigned_agent_id ?? ""}|${conversation?.team_id ?? ""}|${resyncToken}`;
  useEffect(() => {
    const id = conversation?.id;
    if (!id) {
      setTransfers([]);
      return;
    }
    let cancelled = false;
    const supabase = createClient();
    supabase
      .from("conversation_transfers")
      .select("id, created_at, from_user_id, to_user_id, from_team_id, to_team_id, actor_user_id, source, note")
      .eq("conversation_id", id)
      .order("created_at", { ascending: true })
      .limit(200)
      .then(({ data, error }) => {
        if (cancelled) return;
        setTransfers(error ? [] : ((data ?? []) as TransferEvent[]));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transferKey]);

  // Internal notes (C2): the contact's notes, among the messages. Live:
  // a colleague's note shows here as it is saved, and the contact panel
  // and this list tell each other when one is added.
  const notesContactId = contact?.id ?? null;
  useEffect(() => {
    if (!notesContactId) return;
    const onChange = (e: Event) => {
      if ((e as CustomEvent<{ contactId?: string }>).detail?.contactId === notesContactId) {
        setNotesKey((k) => k + 1);
      }
    };
    window.addEventListener(NOTES_CHANGED_EVENT, onChange);
    const supabase = createClient();
    const channel = supabase
      .channel(`thread-notes-${notesContactId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "contact_notes", filter: `contact_id=eq.${notesContactId}` },
        (payload) => {
          const row = payload.new as ThreadNote;
          if (!row?.id) return;
          setNotes((prev) => (prev.some((n) => n.id === row.id) ? prev : [...prev, row]));
        },
      )
      .subscribe();
    return () => {
      window.removeEventListener(NOTES_CHANGED_EVENT, onChange);
      void supabase.removeChannel(channel);
    };
  }, [notesContactId]);

  useEffect(() => {
    if (!notesContactId) return;
    let cancelled = false;
    void createClient()
      .from("contact_notes")
      .select("id, user_id, note_text, created_at")
      .eq("contact_id", notesContactId)
      .order("created_at", { ascending: false })
      .limit(100)
      .then(({ data, error }) => {
        if (cancelled) return;
        setNotes(error ? [] : ((data ?? []) as ThreadNote[]).reverse());
      });
    return () => {
      cancelled = true;
    };
  }, [notesContactId, notesKey, resyncToken]);

  const { accountId } = useAuth();
  const handleSaveNote = useCallback(
    async (text: string, mentions: string[]): Promise<boolean> => {
      if (!contact || !user || !accountId) return false;
      const db = createClient();
      const row: Record<string, unknown> = {
        account_id: accountId,
        contact_id: contact.id,
        user_id: user.id,
        note_text: text,
      };
      let res = await db
        .from("contact_notes")
        .insert(mentions.length > 0 ? { ...row, mentions } : row)
        .select("id, user_id, note_text, created_at")
        .single();
      // Before 095 there is no `mentions`: the note still goes, unannounced.
      if (res.error && mentions.length > 0) {
        res = await db.from("contact_notes").insert(row).select("id, user_id, note_text, created_at").single();
      }
      if (res.error || !res.data) {
        toast.error("Não consegui salvar a nota.");
        return false;
      }
      const saved = res.data as ThreadNote;
      setNotes((prev) => (prev.some((n) => n.id === saved.id) ? prev : [...prev, saved]));
      announceNotesChanged(contact.id);
      if (mentions.length > 0) {
        toast.success("Nota salva. Avisei quem você chamou.");
      }
      return true;
    },
    [contact, user, accountId],
  );

  // 24-hour session timer
  // Meta's rule only (lib/inbox/session-window.ts): on the QR-code path
  // the window never closes. While the thread loads, `messages` is
  // empty for a moment — don't flash "closed" over it.
  const messagesReady = !loading && !!conversation && loadedFor === conversation.id;
  const sessionInfo = useMemo(() => {
    if (!messagesReady) return { expired: false, remaining: "", hint: "" };
    const w = sessionWindow(messages, windowRule);
    if (w.state === "no_customer_message") {
      return {
        expired: true,
        remaining: "Nenhuma mensagem do cliente",
        hint: "O cliente ainda não escreveu. No WhatsApp oficial, a primeira mensagem precisa ser um modelo aprovado pela Meta.",
      };
    }
    if (w.state === "expired") {
      return {
        expired: true,
        remaining: tTimer("expired"),
        hint: "A janela de 24h do WhatsApp oficial fechou: agora só dá para escrever com um modelo aprovado pela Meta. Ela abre de novo quando o cliente responder.",
      };
    }
    if (w.minutesLeft === null) return { expired: false, remaining: "", hint: "" };
    const remaining =
      w.minutesLeft >= 60
        ? tTimer("xhRemaining", { hours: Math.floor(w.minutesLeft / 60) })
        : tTimer("xmRemaining", { minutes: w.minutesLeft });
    // The window closes 24h after the customer's last message.
    const lastFromCustomer = [...messages].reverse().find((m) => m.sender_type === "customer");
    const until = lastFromCustomer
      ? format(new Date(Date.parse(lastFromCustomer.created_at) + 24 * 3600_000), "dd/MM 'às' HH:mm")
      : null;
    const hint = `Janela de 24h do WhatsApp oficial: dá para responder livremente${
      until ? ` até ${until}` : ""
    }. Depois disso, só com um modelo aprovado pela Meta.`;
    return { expired: false, remaining, hint };
  }, [messagesReady, messages, tTimer, windowRule]);

  // "Nova conversa" on the official API: the contact never wrote, so
  // only a template can start it — open the picker once, by itself.
  const autoOpenedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!conversation || !autoOpenTemplatesFor) return;
    if (conversation.id !== autoOpenTemplatesFor) return;
    if (!messagesReady || autoOpenedForRef.current === conversation.id) return;
    autoOpenedForRef.current = conversation.id;
    onTemplatesAutoOpened?.();
    if (sessionInfo.expired) setTemplateModalOpen(true);
  }, [conversation, autoOpenTemplatesFor, messagesReady, sessionInfo.expired, onTemplatesAutoOpened]);

  // Store latest callback in a ref so fetchMessages doesn't need to
  // depend on `onMessagesLoaded` — otherwise parent re-renders cause
  // fetchMessages to change → useEffect re-fires → refetch → realtime
  // UPDATE on conversations.unread_count → parent re-renders → LOOP.
  // The ref is written inside an effect so the mutation doesn't happen
  // during render (React 19 refs rule); consumers only read `.current`
  // inside the async fetch completion, which runs after the render.
  const onMessagesLoadedRef = useRef(onMessagesLoaded);
  const onOlderLoadedRef = useRef(onOlderMessagesLoaded);
  useEffect(() => {
    onMessagesLoadedRef.current = onMessagesLoaded;
    onOlderLoadedRef.current = onOlderMessagesLoaded;
  });

  // Pages of the conversation (C8): it opens on the newest messages and
  // "Ver mensagens anteriores" brings the ones before. The refs are what
  // the loaders read (they run in loops, ahead of the next render).
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const hasOlderRef = useRef(false);
  const oldestAtRef = useRef<string | null>(null);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const loadedForRef = useRef<string | null>(null);
  const activeConvRef = useRef<string | null>(null);
  // Distance from the bottom to keep when older messages go on top.
  const keepFromBottomRef = useRef<number | null>(null);
  const markHasOlder = useCallback((value: boolean) => {
    hasOlderRef.current = value;
    setHasOlder(value);
  }, []);

  const conversationId = conversation?.id;
  const hasUnread = (conversation?.unread_count ?? 0) > 0;

  // Fetch messages whenever the selected conversation changes. Kept
  // separate from the unread-reset effect so that incoming messages
  // arriving while the thread is open don't trigger a full refetch —
  // they only flip hasUnread, which only the reset effect listens to.
  useEffect(() => {
    if (!conversationId) return;

    const supabase = createClient();
    let cancelled = false;

    (async () => {
      setLoading(true);
      activeConvRef.current = conversationId;
      const again = loadedForRef.current === conversationId;

      // The newest page; when it has nothing from the customer, a few
      // more (the 24-hour window is counted from their last message).
      let rows: Message[] = [];
      let full = false;
      let error: unknown = null;
      for (let page = 0; page < MESSAGE_PAGES_FOR_CUSTOMER; page += 1) {
        let query = supabase
          .from("messages")
          .select("*")
          .eq("conversation_id", conversationId)
          .order("created_at", { ascending: false })
          .limit(MESSAGE_PAGE);
        // lte, not lt: messages written in the same instant (a reply
        // split in parts) are not lost at a page's edge.
        if (rows.length > 0) query = query.lte("created_at", rows[0].created_at);
        const res = await query;
        if (cancelled) return;
        if (res.error) {
          error = res.error;
          break;
        }
        const older = ((res.data ?? []) as Message[]).reverse();
        const before = rows.length;
        rows = prependOlder(rows, older);
        full = pageWasFull(older.length, MESSAGE_PAGE) && rows.length > before;
        if (!full || rows.some((m) => m.sender_type === "customer")) break;
      }

      if (error) {
        console.error("Failed to fetch messages:", error);
      } else {
        // Read again with a full page: there may be a gap behind it, so
        // it starts over instead of keeping what was further back.
        const resync = again && !full;
        if (resync) {
          for (const m of rows) seenIdsRef.current.add(m.id);
          const first = rows[0]?.created_at ?? null;
          if (first && (!oldestAtRef.current || first < oldestAtRef.current)) oldestAtRef.current = first;
        } else {
          seenIdsRef.current = new Set(rows.map((m) => m.id));
          oldestAtRef.current = rows[0]?.created_at ?? null;
          markHasOlder(full);
        }
        onMessagesLoadedRef.current(rows, { resync });
      }

      if (!cancelled) {
        loadedForRef.current = conversationId;
        setLoadedFor(conversationId);
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // `resyncToken` is included so the parent can force a refetch when
    // the realtime channel reconnects or the tab regains focus —
    // realtime is best-effort and any message events sent while the WS
    // was disconnected or throttled are otherwise lost.
  }, [conversationId, resyncToken, markHasOlder]);

  /** The page before the oldest on screen. Returns the ids it brought. */
  const loadOlder = useCallback(async (): Promise<string[] | null> => {
    const convId = activeConvRef.current;
    const oldestAt = oldestAtRef.current;
    if (!convId || !oldestAt || !hasOlderRef.current) return null;
    setLoadingOlder(true);
    try {
      const { data, error } = await createClient()
        .from("messages")
        .select("*")
        .eq("conversation_id", convId)
        .lte("created_at", oldestAt)
        .order("created_at", { ascending: false })
        .limit(MESSAGE_PAGE);
      // Another conversation opened meanwhile: not for this one.
      if (activeConvRef.current !== convId) return null;
      if (error) {
        toast.error("Não consegui carregar as mensagens anteriores.");
        return null;
      }
      const older = ((data ?? []) as Message[]).reverse();
      const fresh = older.filter((m) => !seenIdsRef.current.has(m.id));
      if (!pageWasFull(older.length, MESSAGE_PAGE) || fresh.length === 0) markHasOlder(false);
      if (fresh.length === 0) return null;
      for (const m of fresh) seenIdsRef.current.add(m.id);
      oldestAtRef.current = fresh[0].created_at;
      const el = scrollRef.current;
      keepFromBottomRef.current = el ? el.scrollHeight - el.scrollTop : null;
      onOlderLoadedRef.current?.(fresh);
      return fresh.map((m) => m.id);
    } finally {
      setLoadingOlder(false);
    }
  }, [markHasOlder]);

  // Reactions fetch — pulls the current state from the DB. Kept separate
  // from the channel subscription below so a `resyncToken` bump just
  // refetches the rows without also tearing down and rebuilding the
  // realtime channel.
  useEffect(() => {
    if (!conversationId) {
      setReactions([]);
      return;
    }
    const supabase = createClient();
    let cancelled = false;

    (async () => {
      const { data, error } = await supabase
        .from("message_reactions")
        .select("*")
        .eq("conversation_id", conversationId);
      if (cancelled) return;
      if (error) {
        console.error("Failed to fetch reactions:", error);
        return;
      }
      setReactions((data as MessageReaction[]) ?? []);
    })();

    return () => {
      cancelled = true;
    };
  }, [conversationId, resyncToken]);

  // Reactions realtime subscription per conversation. Subscribing here
  // (not at the page level) keeps the channel scoped to the visible
  // conversation and avoids cross-conversation chatter on a busy inbox.
  useEffect(() => {
    if (!conversationId) return;
    const supabase = createClient();

    const channel = supabase
      .channel(`reactions:${conversationId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const row = payload.new as MessageReaction;
          setReactions((prev) => {
            if (prev.some((r) => r.id === row.id)) return prev;
            // Swap any matching optimistic temp row for the real one so
            // the pill doesn't double up after a successful POST.
            const tempIdx = prev.findIndex(
              (r) =>
                r.id.startsWith("temp-") &&
                r.message_id === row.message_id &&
                r.actor_type === row.actor_type &&
                r.actor_id === row.actor_id,
            );
            if (tempIdx >= 0) {
              const copy = prev.slice();
              copy[tempIdx] = row;
              return copy;
            }
            return [...prev, row];
          });
        },
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const row = payload.new as MessageReaction;
          setReactions((prev) => prev.map((r) => (r.id === row.id ? row : r)));
        },
      )
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "message_reactions",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          const old = payload.old as Partial<MessageReaction>;
          if (!old?.id) return;
          setReactions((prev) => prev.filter((r) => r.id !== old.id));
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [conversationId]);

  // Clear any in-progress reply draft when the active conversation changes —
  // a quote pulled from conversation A shouldn't bleed into conversation B.
  useEffect(() => {
    setReplyTo(null);
  }, [conversationId]);

  // Reset the server-side unread_count to 0 whenever an unread count
  // surfaces on the active conversation — covers both (a) opening a
  // conversation that had unread messages and (b) new messages arriving
  // while the user is already viewing the thread (webhook server-bumps
  // unread_count to N+1; the realtime UPDATE propagates it into the
  // client, which re-runs this effect and flips it back to 0).
  //
  // Guarding on hasUnread prevents the eq-update loop: once unread_count
  // is 0 the condition is false, so no further UPDATE is issued.
  useEffect(() => {
    if (!conversationId || !hasUnread) return;
    const supabase = createClient();
    supabase
      .from("conversations")
      .update({ unread_count: 0 })
      .eq("id", conversationId)
      .then(({ error }) => {
        if (error) console.error("Failed to reset unread_count:", error);
      });
  }, [conversationId, hasUnread]);

  // Auto-scroll to bottom on new messages — or, when older ones went on
  // top, stay where the person was reading.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const fromBottom = keepFromBottomRef.current;
    keepFromBottomRef.current = null;
    el.scrollTop = fromBottom !== null ? el.scrollHeight - fromBottom : el.scrollHeight;
  }, [messages]);

  const handleSend = useCallback(
    async (text: string, replyToId?: string) => {
      if (!conversation) return;

      const tempId = `temp-${Date.now()}`;

      // Optimistic update — shows the message immediately with "sending" status
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "text",
        content_text: text,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: replyToId,
      };
      onNewMessage(optimisticMsg);
      setReplyTo(null);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "text",
            content_text: text,
            reply_to_message_id: replyToId,
          }),
        });

        const payload = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = payload?.error || `HTTP ${res.status}`;
          console.error("Failed to send message:", reason);
          toast.error(`Falha ao enviar: ${reason}`);
          // Mark the optimistic bubble as failed so the user sees what happened
          onUpdateMessage(tempId, { status: "failed" });
          return;
        }

        // Success — the realtime INSERT event will replace the temp bubble
        // with the real DB row. If realtime hasn't arrived yet, at least
        // flip status to 'sent' so the UI stops showing "sending".
        onUpdateMessage(tempId, { status: "sent" });
      } catch (err) {
        console.error("Failed to send message:", err);
        const reason = err instanceof Error ? err.message : "erro de rede";
        toast.error(`Falha ao enviar: ${reason}`);
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage]
  );

  const handleSendMedia = useCallback(
    async (payload: SendMediaPayload) => {
      if (!conversation) return;

      // Documents show their filename in our own bubble (and to the
      // recipient as the Meta caption when no caption was typed); other
      // kinds use the caption as-is. Audio carries no caption.
      const contentText =
        payload.kind === "document"
          ? payload.caption || payload.filename || "Documento"
          : payload.caption;

      const tempId = `temp-${Date.now()}`;
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: payload.kind,
        content_text: contentText,
        media_url: payload.mediaUrl,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: payload.replyToId,
      };
      onNewMessage(optimisticMsg);
      setReplyTo(null);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: payload.kind,
            media_url: payload.mediaUrl,
            content_text: contentText,
            filename: payload.filename,
            reply_to_message_id: payload.replyToId,
          }),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = data?.error || `HTTP ${res.status}`;
          console.error("Failed to send media:", reason);
          toast.error(`Falha ao enviar: ${reason}`);
          onUpdateMessage(tempId, { status: "failed" });
          // The upload never reached the recipient — GC the orphaned
          // object rather than leaving it in the public bucket forever.
          // No path: a quick reply's file, which the reply still uses.
          if (payload.path) {
            void deleteAccountMedia(CHAT_MEDIA_BUCKET, payload.path).catch(() => {});
          }
          return;
        }

        onUpdateMessage(tempId, { status: "sent" });
      } catch (err) {
        console.error("Failed to send media:", err);
        const reason = err instanceof Error ? err.message : "erro de rede";
        toast.error(`Falha ao enviar: ${reason}`);
        onUpdateMessage(tempId, { status: "failed" });
        if (payload.path) {
          void deleteAccountMedia(CHAT_MEDIA_BUCKET, payload.path).catch(() => {});
        }
      }
    },
    [conversation, onNewMessage, onUpdateMessage],
  );

  const handleSendInteractive = useCallback(
    async (payload: InteractiveMessagePayload, replyToId?: string) => {
      if (!conversation) return;

      const tempId = `temp-${Date.now()}`;
      // Optimistic bubble — renders the buttons/list immediately via the
      // interactive_payload, same as the persisted row will.
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "interactive",
        content_text: payload.body,
        interactive_payload: payload,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: replyToId,
      };
      onNewMessage(optimisticMsg);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "interactive",
            interactive_payload: payload,
            reply_to_message_id: replyToId,
          }),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = data?.error || `HTTP ${res.status}`;
          console.error("Failed to send interactive message:", reason);
          toast.error(`Falha ao enviar: ${reason}`);
          onUpdateMessage(tempId, { status: "failed" });
          return;
        }

        onUpdateMessage(tempId, { status: "sent" });
      } catch (err) {
        console.error("Failed to send interactive message:", err);
        const reason = err instanceof Error ? err.message : "erro de rede";
        toast.error(`Falha ao enviar: ${reason}`);
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage],
  );

  const handleStatusChange = useCallback(
    async (status: ConversationStatus) => {
      if (!conversation) return;

      const supabase = createClient();
      await supabase
        .from("conversations")
        .update({ status })
        .eq("id", conversation.id);

      onStatusChange(conversation.id, status);
    },
    [conversation, onStatusChange]
  );

  const handleOpenTemplates = useCallback(() => {
    setTemplateModalOpen(true);
  }, []);

  const handleSendTemplate = useCallback(
    async (
      template: MessageTemplate,
      values: {
        body: string[];
        headerText?: string;
        buttonParams?: Record<number, string>;
      },
    ) => {
      if (!conversation) return;

      const renderedBody = renderTemplateBody(template.body_text, values.body);
      const tempId = `temp-${Date.now()}`;

      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "template",
        content_text: renderedBody,
        template_name: template.name,
        status: "sending",
        created_at: new Date().toISOString(),
      };
      onNewMessage(optimisticMsg);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "template",
            template_name: template.name,
            template_language: template.language,
            // Structured params drive the new send-builder path
            // (header media + URL button substitution). Body values
            // are mirrored under both shapes so the route can fall
            // back if the template row isn't found locally.
            template_message_params: {
              body: values.body,
              headerText: values.headerText,
              buttonParams: values.buttonParams,
            },
            template_params: values.body,
            content_text: renderedBody,
          }),
        });

        const payload = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = payload?.error || `HTTP ${res.status}`;
          console.error("Failed to send template:", reason);
          toast.error(`Falha ao enviar o modelo: ${reason}`);
          onUpdateMessage(tempId, { status: "failed" });
          return;
        }

        onUpdateMessage(tempId, { status: "sent" });
      } catch (err) {
        console.error("Failed to send template:", err);
        const reason = err instanceof Error ? err.message : "erro de rede";
        toast.error(`Falha ao enviar o modelo: ${reason}`);
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage],
  );

  // Build a quick id → Message map so reply quotes can be rendered without
  // an extra fetch — the thread already holds the full conversation.
  const messagesById = useMemo(() => {
    const map = new Map<string, Message>();
    for (const m of messages) map.set(m.id, m);
    return map;
  }, [messages]);

  // Bucket reactions by their target message_id for O(1) per-bubble lookup.
  const reactionsByMessageId = useMemo(() => {
    const map = new Map<string, MessageReaction[]>();
    for (const r of reactions) {
      const bucket = map.get(r.message_id);
      if (bucket) bucket.push(r);
      else map.set(r.message_id, [r]);
    }
    return map;
  }, [reactions]);

  const contactDisplayName = contact?.name || contact?.phone || "Cliente";

  // Author label for a quoted message: "You" when we sent the parent,
  // contact name when the customer sent it.
  const authorLabelFor = useCallback(
    (m: Message): string => {
      const isAgentMsg =
        m.sender_type === "agent" || m.sender_type === "bot";
      return isAgentMsg ? "Você" : contactDisplayName;
    },
    [contactDisplayName],
  );

  const handleStartReply = useCallback(
    (msg: Message) => {
      setReplyTo({
        id: msg.id,
        authorLabel: authorLabelFor(msg),
        preview: buildReplyPreview(msg, tQuote),
      });
    },
    [authorLabelFor],
  );

  // Single reaction-set primitive. emoji === "" removes; otherwise adds/swaps.
  // The "toggle" semantic (pill click) is computed at the call site where the
  // current reactions for the bubble are already in scope — keeps this
  // function dependency-free w.r.t. the reaction list.
  const postReaction = useCallback(
    async (messageId: string, emoji: string) => {
      if (!user?.id || !conversation) {
        console.warn("[reactions] missing user or conversation");
        return;
      }
      if (messageId.startsWith("temp-")) {
        toast.error("Espere a mensagem terminar de enviar");
        return;
      }

      const convId = conversation.id;
      const userId = user.id;
      let snapshot: MessageReaction[] = [];

      // Functional updater — captures the freshest reactions list, never a
      // stale closure. Snapshot stored for rollback on POST failure.
      setReactions((prev) => {
        snapshot = prev;
        const own = prev.find(
          (r) =>
            r.message_id === messageId &&
            r.actor_type === "agent" &&
            r.actor_id === userId,
        );
        if (emoji === "") return own ? prev.filter((r) => r !== own) : prev;
        if (own) return prev.map((r) => (r === own ? { ...own, emoji } : r));
        return [
          ...prev,
          {
            id: `temp-${Date.now()}`,
            message_id: messageId,
            conversation_id: convId,
            actor_type: "agent",
            actor_id: userId,
            emoji,
            created_at: new Date().toISOString(),
          },
        ];
      });

      try {
        const res = await fetch("/api/whatsapp/react", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message_id: messageId, emoji }),
        });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload?.error || `HTTP ${res.status}`);
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : "erro de rede";
        toast.error(`Falha na reação: ${reason}`);
        setReactions(snapshot);
      }
    },
    [conversation, user?.id],
  );

  const handleTransferred = useCallback(
    (outcome: TransferOutcome) => {
      if (!conversation) return;
      onAssignChange(conversation.id, outcome.toUserId, outcome.teamId);
    },
    [conversation, onAssignChange],
  );

  /** "Pegar": take it while nobody has it — the second of two clicks loses. */
  const handleClaim = useCallback(async () => {
    if (!conversation) return;
    try {
      const res = await fetch(`/api/conversations/${conversation.id}/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ para: "mim", pegar: true }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        reason?: string | null;
        to_user_id?: string | null;
        team_id?: string | null;
      };
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      if (json.reason === "already_assigned") {
        toast.warning("Alguém pegou essa conversa antes de você");
      } else {
        toast.success("A conversa é sua");
      }
      onAssignChange(conversation.id, json.to_user_id ?? null, json.team_id ?? null);
    } catch (err) {
      toast.error(`Não consegui pegar: ${err instanceof Error ? err.message : "erro"}`);
    }
  }, [conversation, onAssignChange]);

  // P pega, E encerra, N abre a nota interna (C2) — outside the boxes.
  const canAct = useCan("send-messages");
  // A file dragged over the conversation (C2).
  const [dragging, setDragging] = useState(false);
  // "Buscar nesta conversa" (C2): open for one conversation at a time,
  // so moving to another closes it without an effect.
  const [searchFor, setSearchFor] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (highlightTimer.current) clearTimeout(highlightTimer.current);
    },
    [],
  );
  const jumpToMessage = useCallback(async (messageId: string) => {
    let el = document.getElementById(`msg-${messageId}`);
    // Further back than what is open: bring the pages before until it
    // comes (C8), then wait for it to be drawn.
    for (let page = 0; !el && page < 20; page += 1) {
      const ids = await loadOlder();
      if (!ids) break;
      if (!ids.includes(messageId)) continue;
      for (let frame = 0; !el && frame < 60; frame += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        el = document.getElementById(`msg-${messageId}`);
      }
    }
    if (!el) {
      toast.message("Não encontrei essa mensagem nesta conversa.");
      return;
    }
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    setHighlightId(messageId);
    if (highlightTimer.current) clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => setHighlightId(null), 2200);
  }, [loadOlder]);
  const keyActions = useRef({ handleClaim, handleStatusChange, conversation, userId: user?.id, canAct });
  useEffect(() => {
    keyActions.current = { handleClaim, handleStatusChange, conversation, userId: user?.id, canAct };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = inboxKey(e, e.target as HTMLElement | null);
      const { handleClaim: claim, handleStatusChange: setStatus, conversation: conv, userId, canAct: can } =
        keyActions.current;
      if (!action || !conv || !can) return;
      if (action === "take") {
        e.preventDefault();
        if (conv.assigned_agent_id === userId) toast.message("Esta conversa já é sua.");
        else if (conv.assigned_agent_id) toast.message("Ela é de outra pessoa: use Transferir.");
        else void claim();
      } else if (action === "close") {
        e.preventDefault();
        if (conv.status === "closed") return;
        const before = conv.status;
        void setStatus("closed").then(() =>
          toast.success("Conversa encerrada", {
            action: { label: "Desfazer", onClick: () => void setStatus(before) },
          }),
        );
      } else if (action === "note") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent(OPEN_NOTE_EVENT));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Empty state — same WhatsApp-style doodle background as the active
  // thread below, so swapping between empty/selected doesn't change the
  // pattern under the user's eye.
  if (!conversation || !contact) {
    return (
      <div className={cn("flex flex-1 flex-col items-center justify-center", DOODLE_BG_CLASSES)}>
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted">
          <MessageSquare className="h-8 w-8 text-muted-foreground" />
        </div>
        <h3 className="mt-4 text-sm font-medium text-muted-foreground">
          {t("selectConversation")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("selectConversationHint")}
        </p>
      </div>
    );
  }

  const displayName = contact.name || contact.phone;
  const messageGroups = groupItemsByDate(messages, transfers, notes);
  const memberNames = members.map((m) => mentionName(m)).filter(Boolean);
  const currentStatus = STATUS_OPTIONS.find(
    (s) => s.value === conversation.status
  );
  const assignedAgentId = conversation.assigned_agent_id ?? null;
  const currentAssignee = members.find((m) => m.user_id === assignedAgentId);
  const currentTeam = conversation.team_id
    ? teams.find((tm) => tm.id === conversation.team_id) ?? null
    : null;
  const assignLabel = assignedAgentId
    ? (assignedAgentId === user?.id ? t("me").replace(/[()]/g, "").trim() || t("assigned") : currentAssignee?.full_name ?? t("assigned"))
    : t("assign");
  const nameOf = (userId: string) =>
    userId === user?.id ? "Você" : members.find((m) => m.user_id === userId)?.full_name || null;
  const teamNameOf = (teamId: string) => teams.find((tm) => tm.id === teamId)?.name ?? null;

  return (
    // `min-w-0` is load-bearing: the page already puts min-w-0 on the
    // thread's flex *wrapper* (issue #165), but this root keeps the
    // default `min-width: auto`, so a single wide message (long unbroken
    // URL/word) expands the whole thread past its flex share and the chat
    // paints on top of the contact sidebar at lg+ — outgoing bubbles get
    // clipped and the hover toolbar overlaps the Tags panel. Letting the
    // root shrink lets the bubbles' break-words / max-w caps apply.
    // Issue #257.
    <div
      className={cn("relative flex min-w-0 flex-1 flex-col", DOODLE_BG_CLASSES)}
      onDragEnter={(e) => {
        if (canAct && e.dataTransfer.types.includes("Files")) setDragging(true);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(false);
        const file = e.dataTransfer.files?.[0];
        if (file && canAct) window.dispatchEvent(new CustomEvent(ATTACH_FILE_EVENT, { detail: { file } }));
      }}
    >
      {/* A file dragged over the conversation (C2): drop to attach. */}
      {dragging ? (
        <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary bg-primary/10 backdrop-blur-[1px]">
          <span className="rounded-full bg-card px-4 py-2 text-sm font-medium text-primary shadow">
            Solte para anexar à conversa
          </span>
        </div>
      ) : null}
      {/* Header — solid card surface sits on top of the doodle so the
          name/avatar/dropdowns stay legible. */}
      <div className="flex items-center justify-between gap-2 border-b border-border bg-card px-3 py-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          {/* Back-to-list button — mobile only. Hidden on lg+ where the
              conversation list is always visible next to the thread. */}
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label={t("backToConversations")}
              className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-foreground">
            {displayName.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-foreground">{displayName}</h2>
            <p className="truncate text-xs text-muted-foreground">{contact.phone}</p>
          </div>
          {/* The contact's tags, and "+" to put one on (090). */}
          <ContactTagChips contactId={contact.id} />
          {/* Session timer badge — hidden on the narrowest phones so
              the name + back arrow keep their room. Hovering explains
              Meta's 24h window (090). */}
          {sessionInfo.remaining ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Badge
                    variant="outline"
                    className={cn(
                      "ml-1 hidden cursor-help gap-1 border-border text-[10px] sm:inline-flex sm:ml-2",
                      sessionInfo.expired ? "text-red-400" : "text-primary"
                    )}
                  >
                    <Clock className="h-3 w-3" />
                    {sessionInfo.remaining}
                  </Badge>
                }
              />
              <TooltipContent side="bottom" className="max-w-xs">
                {sessionInfo.hint}
              </TooltipContent>
            </Tooltip>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          {/* Contact-panel toggle — desktop only. The contact sidebar
              eats a chunk of horizontal width that crowds the thread on
              smaller laptops; this lets agents reclaim it when they just
              want to read and reply. Hidden on mobile, where the sidebar
              never renders as a permanent panel anyway. Issue #258. */}
          {onToggleContactPanel && (
            <button
              type="button"
              onClick={onToggleContactPanel}
              aria-label={
                contactPanelOpen ? t("hideContactPanel") : t("showContactPanel")
              }
              title={contactPanelOpen ? t("hideContact") : t("showContact")}
              aria-pressed={contactPanelOpen}
              className={cn(
                "hidden h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground lg:inline-flex",
                contactPanelOpen ? "text-primary" : "text-muted-foreground",
              )}
            >
              {contactPanelOpen ? (
                <PanelRightClose className="h-4 w-4" />
              ) : (
                <PanelRightOpen className="h-4 w-4" />
              )}
            </button>
          )}

          {/* Manual refresh — forces a refetch of the messages + the
              conversation list (the parent bumps its resyncToken). Useful
              when realtime missed an event or the agent just wants to be
              sure nothing's stale. Only rendered when the parent wires
              up `onRefresh`. */}
          {onRefresh && (
            <button
              type="button"
              onClick={handleRefreshClick}
              disabled={isRefreshing}
              aria-label={t("refreshConversation")}
              title={t("refresh")}
              className={cn(
                "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60",
              )}
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", isRefreshing && "animate-spin")}
              />
            </button>
          )}

          {/* "Lembrar amanhã" (C1): a task for tomorrow at 9:00,
              tied to this conversation. */}
          <RemindTomorrowButton
            contactId={contact.id}
            contactName={contact.name ?? contact.phone ?? null}
            conversationId={conversation.id}
          />

          {/* Buscar nesta conversa (C2). */}
          <button
            type="button"
            onClick={() => setSearchFor(searchFor === conversation.id ? null : conversation.id)}
            aria-label="Buscar nesta conversa"
            title="Buscar nesta conversa"
            aria-pressed={searchFor === conversation.id}
            className={cn(
              "inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground",
              searchFor === conversation.id ? "text-primary" : "text-muted-foreground",
            )}
          >
            <Search className="h-3.5 w-3.5" />
          </button>

          {/* Fixar, marcar como não lida, adiar (C2) — only for me. */}
          <ConversationStateMenu conversationId={conversation.id} />

          {/* Status dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  currentStatus?.color ?? "text-muted-foreground"
                )}>
                {currentStatus ? t(`status${currentStatus.label}`) : t("status")}
                <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="border-border bg-popover"
            >
              {STATUS_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => handleStatusChange(opt.value)}
                  className={cn("text-sm", opt.color)}
                >
                  {t(`status${opt.label}`)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Who has it: the owner (and setor), "Pegar" while nobody
              does, and "Transferir" to a person or a setor with a note. */}
          {!assignedAgentId && (
            <button
              type="button"
              onClick={handleClaim}
              className="inline-flex h-7 items-center justify-center gap-1 rounded-md px-2 text-xs text-primary hover:bg-primary/10"
              title="Ficar com esta conversa"
            >
              <Hand className="h-3 w-3" />
              <span className="hidden sm:inline">Pegar</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setTransferOpen(true)}
            className={cn(
              "inline-flex h-7 max-w-[11rem] items-center justify-center gap-1 rounded-md px-2 text-xs hover:bg-muted",
              assignedAgentId ? "text-primary" : "text-muted-foreground",
            )}
            title={
              currentTeam
                ? `${assignedAgentId ? assignLabel : "Na fila"} · ${currentTeam.name} — transferir`
                : "Transferir"
            }
          >
            {currentTeam ? (
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: currentTeam.color }}
                aria-hidden
              />
            ) : assignedAgentId ? (
              <UserPlus className="h-3 w-3 shrink-0" />
            ) : (
              <ArrowRightLeft className="h-3 w-3 shrink-0" />
            )}
            <span className="hidden truncate sm:inline">
              {assignedAgentId ? assignLabel : currentTeam ? `Fila: ${currentTeam.name}` : "Transferir"}
            </span>
            <ChevronDown className="h-3 w-3 shrink-0" />
          </button>
          <TransferDialog
            open={transferOpen}
            onOpenChange={setTransferOpen}
            conversationId={conversation.id}
            assignedAgentId={assignedAgentId}
            teamId={conversation.team_id ?? null}
            currentUserId={user?.id}
            openCountByUser={openCountByUser}
            onTransferred={handleTransferred}
          />
        </div>
      </div>

      {searchFor === conversation.id ? (
        <ThreadSearch
          key={conversation.id}
          conversationId={conversation.id}
          onPick={(id) => void jumpToMessage(id)}
          onClose={() => setSearchFor(null)}
        />
      ) : null}

      {contextSlot}

      {/* Messages Area */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12">
            <p className="text-sm text-muted-foreground">{t("noMessagesYet")}</p>
            <p className="text-xs text-muted-foreground">
              {t("sendTemplateHint")}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {hasOlder ? (
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={() => void loadOlder()}
                  disabled={loadingOlder}
                  className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground shadow-sm hover:text-foreground disabled:opacity-60"
                >
                  {loadingOlder ? <Loader2 className="h-3 w-3 animate-spin" /> : <ChevronUp className="h-3 w-3" />}
                  {loadingOlder ? "Carregando…" : "Ver mensagens anteriores"}
                </button>
              </div>
            ) : null}
            {messageGroups.map((group) => (
              <div key={group.date}>
                {/* Date separator */}
                <div className="mb-4 flex items-center justify-center">
                  <span className="rounded-full bg-muted px-3 py-1 text-[10px] font-medium text-muted-foreground">
                    {formatDateSeparator(group.date, t)}
                  </span>
                </div>
                {/* Messages, and the history lines between them */}
                <div className="space-y-2">
                  {group.items.map((item) => {
                    if (item.kind === "note") {
                      const author = item.note.user_id ? nameOf(item.note.user_id) : null;
                      return (
                        <div key={`n-${item.note.id}`} className="flex justify-end pl-10">
                          <div className="max-w-[85%] rounded-xl border border-amber-300/70 bg-amber-50 px-3 py-2 text-amber-950 shadow-sm dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-50 sm:max-w-[70%]">
                            <div className="mb-0.5 flex items-center gap-1.5 text-[11px] font-semibold text-amber-800 dark:text-amber-200">
                              <StickyNote className="h-3 w-3 shrink-0" />
                              <span className="truncate">Nota interna · {author ?? "Equipe"}</span>
                              <span className="ml-auto shrink-0 pl-2 font-normal opacity-70">
                                {format(new Date(item.at), "HH:mm")}
                              </span>
                            </div>
                            <p className="whitespace-pre-wrap break-words text-sm">
                              {noteSegments(item.note.note_text, memberNames).map((seg, i) =>
                                seg.mention ? (
                                  <span key={i} className="font-semibold text-amber-700 dark:text-amber-300">
                                    {seg.text}
                                  </span>
                                ) : (
                                  <span key={i}>{seg.text}</span>
                                ),
                              )}
                            </p>
                          </div>
                        </div>
                      );
                    }
                    if (item.kind === "transfer") {
                      return (
                        <div key={`t-${item.event.id}`} className="flex justify-center px-6">
                          <span className="inline-flex max-w-full items-start gap-1.5 rounded-2xl border border-border/60 bg-card/80 px-3 py-1 text-left text-[11px] leading-snug text-muted-foreground">
                            <ArrowRightLeft className="mt-0.5 h-3 w-3 shrink-0" />
                            <span className="min-w-0 break-words">
                              {describeTransfer(item.event, nameOf, teamNameOf)}
                            </span>
                            <span className="shrink-0 opacity-70">
                              {format(new Date(item.at), "HH:mm")}
                            </span>
                          </span>
                        </div>
                      );
                    }
                    const msg = item.message;
                    const parent = msg.reply_to_message_id
                      ? messagesById.get(msg.reply_to_message_id)
                      : null;
                    const reply = parent
                      ? {
                          authorLabel:
                            parent.sender_type === "agent" || parent.sender_type === "bot"
                              ? t("me") 
                              : contact?.name || contact?.phone || "Desconhecido",
                          preview: buildReplyPreview(parent, tQuote),
                        }
                      : null;
                    const msgReactions = reactionsByMessageId.get(msg.id);
                    // Toggle is computed at the call site — `msgReactions`
                    // and `user?.id` are already in scope, no extra hook.
                    const handlePillToggle = (emoji: string) => {
                      const own = msgReactions?.find(
                        (r) =>
                          r.actor_type === "agent" &&
                          r.actor_id === user?.id,
                      );
                      const next = own?.emoji === emoji ? "" : emoji;
                      void postReaction(msg.id, next);
                    };
                    return (
                      <div
                        key={msg.id}
                        id={`msg-${msg.id}`}
                        className={cn(
                          "scroll-mt-24 rounded-xl transition-colors duration-700",
                          highlightId === msg.id && "bg-amber-300/30 ring-2 ring-amber-400/60",
                        )}
                      >
                      <MessageActions
                        message={msg}
                        onReply={() => handleStartReply(msg)}
                        onReact={(emoji) => {
                          if (emoji) void postReaction(msg.id, emoji);
                        }}
                      >
                        <MessageBubble
                          message={msg}
                          reply={reply}
                          reactions={msgReactions}
                          currentUserId={user?.id}
                          onToggleReaction={handlePillToggle}
                        />
                      </MessageActions>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* The AI reply on its way (090): "escrevendo…", then the text
          with "Envia em N s", Cancelar and Assumir. */}
      <AiPendingReply
        conversationId={conversation.id}
        onTakenOver={() => {
          if (user?.id) onAssignChange(conversation.id, user.id);
        }}
      />

      {/* AI auto-reply banner — take over an active bot, resume it
          after a handoff, and see why its last reply failed. Renders
          nothing unless auto-reply runs on this thread (an active agent
          on its channel, or the single-assistant switch). */}
      <AiThreadBanner
        conversationId={conversation.id}
        disabled={conversation.ai_autoreply_disabled ?? false}
        handoffSummary={conversation.ai_handoff_summary}
        needsHumanSince={conversation.needs_human_since}
        channel={conversation.channel}
        assignedAgentId={assignedAgentId}
        aiBlockedBy={blockingTagOf(conversation.contact?.tags)}
        currentUserId={user?.id}
        onChange={(patch) => {
          if ("assigned_agent_id" in patch) {
            onAssignChange(conversation.id, patch.assigned_agent_id ?? null);
          }
        }}
      />

      {/* What is scheduled to go and has not gone yet (C2). */}
      <ScheduledStrip contactId={contact.id} />

      {/* Composer */}
      <MessageComposer
        conversationId={conversation.id}
        sessionExpired={sessionInfo.expired}
        onSend={handleSend}
        onSendMedia={handleSendMedia}
        onSendInteractive={handleSendInteractive}
        onOpenTemplates={handleOpenTemplates}
        replyTo={replyTo}
        onClearReply={() => setReplyTo(null)}
        quickReplyContact={conversation.contact}
        onSaveNote={handleSaveNote}
      />

      <TemplatePicker
        open={templateModalOpen}
        onOpenChange={setTemplateModalOpen}
        onSelect={handleSendTemplate}
      />
    </div>
  );
}
