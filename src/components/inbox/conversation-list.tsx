"use client";

import { useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  CONVERSATION_SELECT,
  matchesContactFilters,
  normalizeConversations,
} from "@/lib/inbox/conversations";
import { cn } from "@/lib/utils";
import { blockingTagOf } from "@/lib/contacts/ai-block";
import type { Conversation, ConversationStatus, Tag } from "@/types";
import {
  AtSign,
  BadgeDollarSign,
  CalendarClock,
  ChevronDown,
  CircleHelp,
  Clock,
  Hand,
  LifeBuoy,
  MessageSquareWarning,
  Pin,
  Search,
  X,
} from "lucide-react";
import { INTENCAO_LABEL, isIntencao, type Intencao } from "@/lib/ai/decisao";
import { useAuth } from "@/hooks/use-auth";
import { initials as initialsOf, useMembers, useTeams } from "@/hooks/use-atendimento";
import { useNow } from "@/hooks/use-now";
import {
  formatWait,
  noReplyInfo,
  waitInfo,
  waitingFirst,
  type WaitInfo,
} from "@/lib/inbox/handoff-wait";
import { esperaCurta, horaCurta } from "@/lib/inbox/hora-curta";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { Situacao } from "@/lib/contexto/situacao";
import { useConversationStates } from "@/hooks/use-conversation-states";
import {
  bySnooze,
  countSnoozed,
  isMarkedUnread,
  isPinned,
  isSnoozed,
  pinnedFirst,
  snoozeLabel,
  type ConversationState,
} from "@/lib/inbox/estado";

import { inboxKey, neighbor } from "@/lib/inbox/atalhos";
import {
  CONVERSATION_FIRST_PAGE,
  CONVERSATION_MAX,
  conversationRange,
  pageWasFull,
} from "@/lib/inbox/paginas";

import { ConversationStateMenu } from "./conversation-state-menu";
import { SituacaoBadge } from "./situacao-badge";
import { ContactAvatar } from "@/components/contacts/contact-avatar";

interface ConversationListProps {
  activeConversationId: string | null;
  onSelect: (conversation: Conversation) => void;
  conversations: Conversation[];
  /**
   * replace: the first page, on opening. append: an older page read in
   * the background. refresh: the newest page read again (C8).
   */
  onConversationsLoaded: (
    conversations: Conversation[],
    mode?: "replace" | "append" | "refresh",
  ) => void;
  /**
   * Increment to force the fetch effect below to refire. The parent
   * bumps this on realtime reconnect / tab visibility → visible so the
   * list catches up on any events sent while the WS was disconnected
   * or the tab was throttled. Optional so existing callers keep working.
   */
  resyncToken?: number;
  /** Shown next to the search box (the inbox's "Nova conversa" button). */
  headerAction?: ReactNode;
  /**
   * Shown when this CRM has no conversation at all (not when a search
   * or a filter hides them): what to do so the first one arrives.
   */
  emptyState?: ReactNode;
  /** Cliente, Em negociação… per conversation id (088), for the pill. */
  situacoes?: Record<string, Situacao>;
  /**
   * `?filtro=` of the page's URL: a link that opens the inbox on a
   * filter (the "sem resposta" WhatsApp notice, 099), until the person
   * picks another one.
   */
  urlFilter?: string | null;
}

const STATUS_COLORS: Record<ConversationStatus, string> = {
  open: "bg-primary",
  pending: "bg-amber-500",
  closed: "bg-muted-foreground",
};

const STATUS_TITLE: Record<ConversationStatus, string> = {
  open: "Aberta",
  pending: "Pendente",
  closed: "Encerrada",
};



type InboxFilter =
  | ConversationStatus
  | "all"
  | "unread"
  | "waiting"
  | "noreply"
  | "mine"
  | "unassigned"
  | "myteams"
  | "snoozed";

/** The filters a link may open the inbox on. */
const URL_FILTER: Record<string, InboxFilter> = {
  "sem-resposta": "noreply",
};

const CHANNEL_LABEL: Record<string, string> = { whatsapp: "WhatsApp", instagram: "Instagram" };

const FILTER_STORAGE_KEY = "harpium.inbox.filter";
const TEAM_STORAGE_KEY = "harpium.inbox.team";

function readStored(key: string): string | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

// The saved choice is read after hydration (the server has no storage):
// useSyncExternalStore renders the server snapshot (null) first, so the
// first paint matches the server's, then the saved filter.
const noSubscribe = () => () => {};

function writeStored(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // private window / blocked storage: the filter just isn't remembered
  }
}

export function ConversationList({
  activeConversationId,
  onSelect,
  conversations,
  onConversationsLoaded,
  resyncToken = 0,
  headerAction,
  emptyState,
  situacoes,
  urlFilter = null,
}: ConversationListProps) {
  const t = useTranslations("Inbox.conversationList");
  
  const { user } = useAuth();
  // Keeps "esperando há N min" counting between realtime events.
  const now = useNow(30_000);

  const { members } = useMembers();
  const { teams } = useTeams();
  // My snoozes, pins and "não lida" (095).
  const { states, available: statesAvailable } = useConversationStates();
  const userId = user?.id ?? null;
  const myTeamIds = useMemo(
    () =>
      userId
        ? teams.filter((tm) => tm.active && tm.members.includes(userId)).map((tm) => tm.id)
        : [],
    [teams, userId],
  );
  const activeTeams = useMemo(() => teams.filter((tm) => tm.active), [teams]);

  const FILTER_OPTIONS: { label: string; value: InboxFilter }[] = useMemo(() => [
    { label: t("filterAll"), value: "all" },
    { label: t("filterMine"), value: "mine" },
    { label: t("filterUnassigned"), value: "unassigned" },
    ...(myTeamIds.length > 0 ? [{ label: t("filterMyTeams"), value: "myteams" as const }] : []),
    { label: t("filterWaiting"), value: "waiting" },
    { label: t("filterNoReply"), value: "noreply" },
    { label: t("filterUnread"), value: "unread" },
    ...(statesAvailable ? [{ label: t("filterSnoozed"), value: "snoozed" as const }] : []),
    { label: t("filterOpen"), value: "open" },
    { label: t("filterPending"), value: "pending" },
    { label: t("filterClosed"), value: "closed" },
  ], [t, myTeamIds.length, statesAvailable]);

  const [search, setSearch] = useState("");
  // The last filter and setor each person used, remembered on this device.
  const storedFilter = useSyncExternalStore(
    noSubscribe,
    () => readStored(FILTER_STORAGE_KEY),
    () => null,
  );
  const storedTeam = useSyncExternalStore(
    noSubscribe,
    () => readStored(TEAM_STORAGE_KEY),
    () => null,
  );
  const [chosenFilter, setChosenFilter] = useState<InboxFilter | null>(null);
  const [chosenTeam, setChosenTeam] = useState<string | null | undefined>(undefined);
  const fromUrl = urlFilter ? (URL_FILTER[urlFilter] ?? null) : null;
  const wanted = chosenFilter ?? fromUrl ?? (storedFilter as InboxFilter | null) ?? "all";
  // A saved filter that no longer applies (out of every setor) shows everything.
  const filter: InboxFilter =
    FILTER_OPTIONS.some((o) => o.value === wanted) ? wanted : "all";
  // A link shows every setor: the notice is about the whole CRM.
  const teamFilter = chosenTeam === undefined ? (fromUrl ? null : storedTeam) : chosenTeam;
  const setFilter = useCallback((next: InboxFilter) => {
    setChosenFilter(next);
    writeStored(FILTER_STORAGE_KEY, next);
  }, []);
  const setTeamFilter = useCallback((next: string | null) => {
    setChosenTeam(next);
    writeStored(TEAM_STORAGE_KEY, next);
  }, []);
  const [loading, setLoading] = useState(true);
  // The older conversations, coming in pages behind the first (C8).
  const [loadingMore, setLoadingMore] = useState(false);
  const [capped, setCapped] = useState(false);
  // The next page to read; null once every page came.
  const nextPageRef = useRef<number | null>(null);
  const loadedOnceRef = useRef(false);
  // Contact-based filters (issue #272). Tags use OR logic (a conversation
  // matches if its contact carries any selected tag), consistent with
  // Broadcast audience filtering. Company is an exact match on the field.
  const [tags, setTags] = useState<Tag[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [selectedCompany, setSelectedCompany] = useState<string | null>(null);
  // WhatsApp / Instagram (C2) — offered only when both have conversations.
  const [channelFilter, setChannelFilter] = useState<string | null>(null);

  // Keep the latest callback in a ref so the fetch effect below can
  // have a stable, empty-dep identity. Previously the fetch useCallback
  // depended on `onConversationsLoaded`, which depends on the parent's
  // `deepLinkConvId` — so every URL change (including one the parent
  // triggered via router.replace after a click) caused a fresh
  // conversations fetch. That extra refetch was the trigger for the
  // deep-link auto-select running a second time and wiping the active
  // thread's messages.
  // Mutation lives in an effect (not render) per React 19's refs rule;
  // the fetch runs once on mount so it's fine to read the slightly
  // older value — the very next render updates the ref for any
  // subsequent async completion.
  const onConversationsLoadedRef = useRef(onConversationsLoaded);
  useEffect(() => {
    onConversationsLoadedRef.current = onConversationsLoaded;
  });

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    const again = loadedOnceRef.current;
    // Newest first; the id breaks ties so the pages never overlap.
    const readPage = (index: number) => {
      const [from, to] = conversationRange(index);
      return supabase
        .from("conversations")
        .select(CONVERSATION_SELECT)
        .order("last_message_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to);
    };

    (async () => {
      const { data, error } = await readPage(0);

      if (cancelled) return;

      if (error) {
        // Supabase errors have non-enumerable properties — log fields explicitly
        console.error("Failed to fetch conversations:", {
          message: error.message,
          details: error.details,
          hint: error.hint,
          code: error.code,
        });
        setLoading(false);
        return;
      }

      const first = normalizeConversations(data ?? []);
      // Read again (connection back, tab back in view): what changed is
      // on top, so the newest page is enough; the older ones stay.
      onConversationsLoadedRef.current(first, again ? "refresh" : "replace");
      loadedOnceRef.current = true;
      setLoading(false);
      if (!again) nextPageRef.current = pageWasFull(first.length, CONVERSATION_FIRST_PAGE) ? 1 : null;

      // The rest, page by page behind the first — or what a re-read
      // interrupted. The filters work on them as they arrive.
      let index = nextPageRef.current;
      if (index === null) return;
      setLoadingMore(true);
      try {
        while (index !== null && !cancelled) {
          const [from, to] = conversationRange(index);
          const { data: more, error: moreError } = await readPage(index);
          if (cancelled) return;
          if (moreError) {
            console.error("Failed to fetch older conversations:", moreError.message);
            return;
          }
          const rows = normalizeConversations(more ?? []);
          if (rows.length > 0) onConversationsLoadedRef.current(rows, "append");
          const full = pageWasFull(rows.length, to - from + 1);
          const reachedMax = full && to + 1 >= CONVERSATION_MAX;
          if (reachedMax) setCapped(true);
          index = full && !reachedMax ? index + 1 : null;
          nextPageRef.current = index;
        }
      } finally {
        setLoadingMore(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // `resyncToken` is included so the parent can force a refetch when
    // the realtime channel reconnects or the tab regains focus — catches
    // up on any events sent while the WS was disconnected or throttled.
  }, [resyncToken]);

  // Tag definitions for the filter picker — loaded once so labels/colours
  // stay stable regardless of which conversations happen to be loaded.
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    (async () => {
      const { data } = await supabase.from("tags").select("*").order("name");
      if (!cancelled && data) setTags(data as Tag[]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Company options are derived from the loaded conversations — there's no
  // separate companies table, and only companies with a live conversation
  // are worth offering as an inbox filter.
  const companies = useMemo(() => {
    const set = new Set<string>();
    for (const c of conversations) {
      const co = c.contact?.company?.trim();
      if (co) set.add(co);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [conversations]);

  const channels = useMemo(() => {
    const set = new Set<string>();
    for (const c of conversations) set.add(c.channel ?? "whatsapp");
    return Array.from(set).sort();
  }, [conversations]);
  const activeChannel = channelFilter && channels.includes(channelFilter) ? channelFilter : null;

  const tagsById = useMemo(() => {
    const m = new Map<string, Tag>();
    for (const t of tags) m.set(t.id, t);
    return m;
  }, [tags]);

  const matchesFilter = useCallback(
    (c: Conversation, f: InboxFilter): boolean => {
      switch (f) {
        case "all":
          return true;
        case "unread":
          return c.unread_count > 0 || isMarkedUnread(states.get(c.id));
        case "snoozed":
          // Which are snoozed is decided below, with the clock.
          return true;
        case "waiting":
          return !!c.needs_human_since;
        case "noreply":
          return noReplyInfo(c, now).waiting;
        case "mine":
          return !!userId && c.assigned_agent_id === userId && c.status !== "closed";
        case "unassigned":
          return !c.assigned_agent_id && c.status !== "closed";
        case "myteams":
          return (
            !c.assigned_agent_id &&
            c.status !== "closed" &&
            !!c.team_id &&
            myTeamIds.includes(c.team_id)
          );
        default:
          return c.status === f;
      }
    },
    [userId, myTeamIds, states, now],
  );

  // How many each filter holds, for the counters next to them.
  const filterCounts = useMemo(() => {
    const counts: Partial<Record<InboxFilter, number>> = {};
    const nowDate = new Date(now);
    for (const opt of ["mine", "unassigned", "myteams", "waiting", "noreply"] as InboxFilter[]) {
      counts[opt] = conversations.filter(
        (c) => matchesFilter(c, opt) && !isSnoozed(states.get(c.id), nowDate),
      ).length;
    }
    counts.snoozed = countSnoozed(
      conversations.map((c) => c.id),
      states,
      nowDate,
    );
    return counts;
  }, [conversations, matchesFilter, states, now]);

  const filtered = useMemo(() => {
    let result = conversations.filter((c) => matchesFilter(c, filter));

    // A setor picked in the "Setor" menu (and still existing).
    if (teamFilter && activeTeams.some((tm) => tm.id === teamFilter)) {
      result = result.filter((c) => c.team_id === teamFilter);
    }

    if (activeChannel) {
      result = result.filter((c) => (c.channel ?? "whatsapp") === activeChannel);
    }

    // Contact-based filters (tags via OR logic, exact company match).
    if (selectedTagIds.length > 0 || selectedCompany !== null) {
      result = result.filter((c) =>
        matchesContactFilters(c, {
          tagIds: selectedTagIds,
          company: selectedCompany,
        })
      );
    }

    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((c) => {
        const name = c.contact?.name?.toLowerCase() ?? "";
        const phone = c.contact?.phone?.toLowerCase() ?? "";
        const lastMsg = c.last_message_text?.toLowerCase() ?? "";
        return name.includes(q) || phone.includes(q) || lastMsg.includes(q);
      });
    }

    // Someone has to answer these: always on top, longest wait first —
    // after the ones this person pinned. What they snoozed is out of
    // sight until it comes back (or only it, under "Adiadas").
    return pinnedFirst(
      bySnooze(waitingFirst(result), states, new Date(now), filter === "snoozed"),
      states,
    );
  }, [conversations, filter, matchesFilter, teamFilter, activeTeams, activeChannel, search, selectedTagIds, selectedCompany, states, now]);

  // J / K: the next and the previous conversation of the list as it is
  // filtered (C2), outside the boxes.
  const keyState = useRef({ filtered, activeConversationId, onSelect });
  useEffect(() => {
    keyState.current = { filtered, activeConversationId, onSelect };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = inboxKey(e, e.target as HTMLElement | null);
      if (action !== "next" && action !== "prev") return;
      const { filtered: list, activeConversationId: active, onSelect: select } = keyState.current;
      const id = neighbor(
        list.map((c) => c.id),
        active,
        action === "next" ? 1 : -1,
      );
      const conv = id ? list.find((c) => c.id === id) : null;
      if (!conv) return;
      e.preventDefault();
      select(conv);
      requestAnimationFrame(() =>
        document.getElementById(`conversa-${conv.id}`)?.scrollIntoView({ block: "nearest" }),
      );
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const memberName = useMemo(() => {
    const m = new Map<string, string>();
    for (const member of members) m.set(member.user_id, member.full_name || member.email || "");
    return m;
  }, [members]);
  const teamById = useMemo(() => new Map(teams.map((tm) => [tm.id, tm])), [teams]);

  const waitingSummary = useMemo(() => {
    let count = 0;
    let late = 0;
    for (const c of conversations) {
      const w = waitInfo(c.needs_human_since, now);
      if (!w.waiting) continue;
      count++;
      if (w.late) late++;
    }
    return { count, late };
  }, [conversations, now]);

  const toggleTag = useCallback((id: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    );
  }, []);

  const clearContactFilters = useCallback(() => {
    setSelectedTagIds([]);
    setSelectedCompany(null);
  }, []);

  const hasContactFilters = selectedTagIds.length > 0 || selectedCompany !== null;

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(e.target.value);
    },
    []
  );

  const handleSelect = useCallback(
    (conv: Conversation) => {
      onSelect(conv);
    },
    [onSelect]
  );

  const activeFilter = FILTER_OPTIONS.find((o) => o.value === filter);

  return (
    // w-full on mobile so the list occupies the whole viewport when it's
    // the single pane showing; fixed 320px on desktop where it shares the
    // row with the thread + contact sidebar.
    <div className="flex h-full w-full flex-col border-r border-border bg-card lg:w-80">
      {/* Search + Filter */}
      <div className="space-y-2 border-b border-border p-3">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={handleSearchChange}
              placeholder={t("searchPlaceholder")}
              className="border-border bg-muted pl-9 text-sm text-foreground placeholder-muted-foreground focus:border-primary/50"
            />
          </div>
          {headerAction}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger className="inline-flex items-center justify-center h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground rounded-md hover:bg-muted">
                {activeFilter?.label ?? t("filterAll")}
                <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="border-border bg-popover"
            >
              {FILTER_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => setFilter(opt.value)}
                  className={cn(
                    "text-sm",
                    filter === opt.value
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  <span className="flex-1">{opt.label}</span>
                  {filterCounts[opt.value] !== undefined && (
                    <span className="ml-3 text-[11px] tabular-nums text-muted-foreground">
                      {filterCounts[opt.value]}
                    </span>
                  )}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {activeTeams.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  teamFilter && teamById.has(teamFilter)
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {teamFilter && teamById.get(teamFilter) ? (
                  <>
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: teamById.get(teamFilter)!.color }}
                    />
                    <span className="max-w-[7rem] truncate">{teamById.get(teamFilter)!.name}</span>
                  </>
                ) : (
                  t("team")
                )}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-64 w-56 border-border bg-popover">
                <DropdownMenuItem
                  onClick={() => setTeamFilter(null)}
                  className={cn("text-sm", !teamFilter ? "text-primary" : "text-popover-foreground")}
                >
                  {t("allTeams")}
                </DropdownMenuItem>
                {activeTeams.map((tm) => (
                  <DropdownMenuItem
                    key={tm.id}
                    onClick={() => setTeamFilter(tm.id)}
                    className={cn("text-sm", teamFilter === tm.id ? "text-primary" : "text-popover-foreground")}
                  >
                    <span className="flex items-center gap-2">
                      <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: tm.color }} />
                      <span className="truncate">{tm.name}</span>
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {channels.length > 1 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  activeChannel ? "text-primary" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {activeChannel ? CHANNEL_LABEL[activeChannel] ?? activeChannel : t("channel")}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-44 border-border bg-popover">
                <DropdownMenuItem
                  onClick={() => setChannelFilter(null)}
                  className={cn("text-sm", !activeChannel ? "text-primary" : "text-popover-foreground")}
                >
                  {t("allChannels")}
                </DropdownMenuItem>
                {channels.map((ch) => (
                  <DropdownMenuItem
                    key={ch}
                    onClick={() => setChannelFilter(ch)}
                    className={cn("text-sm", activeChannel === ch ? "text-primary" : "text-popover-foreground")}
                  >
                    {CHANNEL_LABEL[ch] ?? ch}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {tags.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedTagIds.length > 0
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t("tags")}
                {selectedTagIds.length > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                    {selectedTagIds.length}
                  </span>
                )}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                {tags.map((t) => (
                  <DropdownMenuCheckboxItem
                    key={t.id}
                    checked={selectedTagIds.includes(t.id)}
                    onCheckedChange={() => toggleTag(t.id)}
                    className="text-sm text-popover-foreground"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: t.color }}
                      />
                      <span className="truncate">{t.name}</span>
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {companies.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex max-w-40 items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedCompany
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span className="truncate">{selectedCompany ?? t("company")}</span>
                <ChevronDown className="h-3 w-3 shrink-0" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                <DropdownMenuItem
                  onClick={() => setSelectedCompany(null)}
                  className={cn(
                    "text-sm",
                    selectedCompany === null
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {t("allCompanies")}
                </DropdownMenuItem>
                {companies.map((co) => (
                  <DropdownMenuItem
                    key={co}
                    onClick={() => setSelectedCompany(co)}
                    className={cn(
                      "text-sm",
                      selectedCompany === co
                        ? "text-primary"
                        : "text-popover-foreground"
                    )}
                  >
                    <span className="truncate">{co}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {hasContactFilters && (
          <div className="flex flex-wrap items-center gap-1">
            {selectedTagIds.map((id) => {
              const tag = tagsById.get(id);
              return (
                <button
                  key={id}
                  onClick={() => toggleTag(id)}
                  className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: tag?.color ?? "var(--muted-foreground)" }}
                  />
                  <span className="max-w-24 truncate">{tag?.name ?? t("tags")}</span>
                  <X className="h-3 w-3" />
                </button>
              );
            })}
            {selectedCompany && (
              <button
                onClick={() => setSelectedCompany(null)}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span className="max-w-24 truncate">{selectedCompany}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            <button
              onClick={clearContactFilters}
              className="px-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              {t("clearAll")}
            </button>
          </div>
        )}

        {/* Conversations the AI handed off with no answer yet. One
            click narrows the list to them; again to see everything. */}
        {waitingSummary.count > 0 && (
          <button
            type="button"
            onClick={() => setFilter(filter === "waiting" ? "all" : "waiting")}
            className={cn(
              "flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold transition-colors",
              waitingSummary.late > 0
                ? "bg-red-600 text-white hover:bg-red-700"
                : "bg-amber-400 text-amber-950 hover:bg-amber-300",
            )}
          >
            <Hand className={cn("h-3.5 w-3.5 shrink-0", waitingSummary.late > 0 && "animate-pulse")} />
            <span className="min-w-0 flex-1">
              {t("waitingStrip", { count: waitingSummary.count })}
              {waitingSummary.late > 0 && ` · ${t("waitingLate", { count: waitingSummary.late })}`}
            </span>
            <span className="shrink-0 font-medium underline-offset-2 hover:underline">
              {filter === "waiting" ? t("waitingShowAll") : t("waitingShow")}
            </span>
          </button>
        )}
      </div>

      {/* Conversation Items.
          `min-h-0` is load-bearing: a flex child defaults to
          min-height:auto, so without it this ScrollArea grows to fit
          every conversation instead of shrinking to the remaining
          space — the list then overflows and gets clipped by the
          parent's overflow-hidden with no scrollbar (issue #229). */}
      <ScrollArea className="min-h-0 flex-1">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : conversations.length === 0 && emptyState ? (
          emptyState
        ) : filtered.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-sm text-muted-foreground">{t("noConversations")}</p>
          </div>
        ) : (
          <div className="flex flex-col">
            {filtered.map((conv) => (
              <ConversationItem
                key={conv.id}
                conversation={conv}
                isActive={conv.id === activeConversationId}
                onSelect={handleSelect}
                t={t}
                wait={waitInfo(conv.needs_human_since, now)}
                noReply={noReplyInfo(conv, now)}
                currentUserId={user?.id ?? null}
                ownerName={
                  conv.assigned_agent_id ? memberName.get(conv.assigned_agent_id) ?? null : null
                }
                team={conv.team_id ? teamById.get(conv.team_id) ?? null : null}
                situacao={situacoes?.[conv.id] ?? null}
                state={states.get(conv.id)}
                now={now}
                withMenu={statesAvailable}
              />
            ))}
            {loadingMore ? (
              <p className="px-4 py-3 text-center text-xs text-muted-foreground">
                Carregando conversas mais antigas…
              </p>
            ) : capped ? (
              <p className="px-4 py-3 text-center text-xs text-muted-foreground">
                As conversas mais antigas aparecem na busca geral (Ctrl+K).
              </p>
            ) : null}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}

interface ConversationItemProps {
  conversation: Conversation;
  isActive: boolean;
  onSelect: (conversation: Conversation) => void;
  t: ReturnType<typeof useTranslations>;
  wait: WaitInfo;
  /** The customer wrote and nobody answered yet (096); drawn when `wait` isn't. */
  noReply?: WaitInfo;
  currentUserId: string | null;
  /** Who has it, for the initials chip. */
  ownerName?: string | null;
  /** The setor it is in, for the colour chip. */
  team?: { name: string; color: string } | null;
  /** Who the person is (088): Cliente, Em negociação… */
  situacao?: Situacao | null;
  /** This person's pin / "não lida" / snooze of it (095). */
  state?: ConversationState;
  now?: number;
  /** The "…" menu (and right-click) to pin, mark unread, snooze. */
  withMenu?: boolean;
}

export function ConversationItem({
  conversation,
  isActive,
  onSelect,
  t,
  wait,
  noReply,
  currentUserId,
  ownerName,
  team,
  situacao,
  state,
  now,
  withMenu = false,
}: ConversationItemProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const contact = conversation.contact;
  const pinned = isPinned(state);
  const markedUnread = isMarkedUnread(state);
  const snoozedUntil =
    now !== undefined && isSnoozed(state, new Date(now)) && state?.snoozed_until
      ? new Date(state.snoozed_until)
      : null;
  const displayName = contact?.name || contact?.phone || t("unknown");
  const iaBloqueada = !!blockingTagOf(contact?.tags);

  const handleClick = useCallback(() => {
    onSelect(conversation);
  }, [onSelect, conversation]);

  const timeAgo = horaCurta(
    conversation.last_message_at,
    now !== undefined ? new Date(now) : undefined,
  );

  const owner = conversation.assigned_agent_id;
  const waitLabel = !wait.waiting
    ? null
    : owner && owner === currentUserId
      ? t("waitingMine")
      : owner
        ? t("waitingAssigned")
        : t("waitingNobody");

  return (
    <div
      id={`conversa-${conversation.id}`}
      className="group relative"
      onContextMenu={
        withMenu
          ? (e) => {
              e.preventDefault();
              setMenuOpen(true);
            }
          : undefined
      }
    >
    <button
      onClick={handleClick}
      className={cn(
        "flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/50",
        wait.waiting &&
          (wait.late
            ? "border-l-4 border-red-600 bg-red-500/10 hover:bg-red-500/15"
            : "border-l-4 border-amber-400 bg-amber-400/10 hover:bg-amber-400/15"),
        isActive && !wait.waiting && "border-l-2 border-primary bg-muted/70",
        isActive && wait.waiting && "ring-1 ring-inset ring-foreground/15",
      )}
    >
      {/* Avatar, with a small mark when the AI never answers them (097). */}
      <span className="relative shrink-0">
        <ContactAvatar name={displayName} url={contact?.avatar_url} />
        {iaBloqueada ? (
          <span
            className="absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full bg-muted-foreground text-background ring-2 ring-card"
            title="IA nunca responde este contato"
            aria-label="IA nunca responde"
          >
            <X className="size-2.5" strokeWidth={3} />
          </span>
        ) : null}
      </span>

      {/* Content */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5">
            {pinned ? (
              <Pin className="size-3 shrink-0 -rotate-45 text-primary" aria-label="Fixada" />
            ) : null}
            <span
              className={cn(
                "truncate text-sm text-foreground",
                markedUnread ? "font-semibold" : "font-medium",
              )}
            >
              {displayName}
            </span>
            {/* Which door this thread uses. Only drawn for Instagram:
                WhatsApp is the overwhelming majority here, so badging
                every row would be noise, and the one that needs
                calling out is the exception. Absent entirely until
                migration 047 adds the column. */}
            {conversation.channel === "instagram" ? (
              <AtSign
                className="size-3 shrink-0 text-muted-foreground"
                aria-label="Instagram"
              />
            ) : null}
            <SituacaoBadge situacao={situacao} compact />
          </span>
          <span
            className={cn(
              "shrink-0 text-[11px] tabular-nums",
              conversation.unread_count > 0 ? "font-medium text-primary" : "text-muted-foreground",
            )}
          >
            {timeAgo}
          </span>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            <IntencaoIcon intencao={conversation.ia_intencao} />
            <span className="truncate">{conversation.last_message_text || t("noMessagesYet")}</span>
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {team && (
              <span
                className="h-2 w-2 shrink-0 rounded-full ring-2 ring-background"
                style={{ backgroundColor: team.color }}
                title={`Setor: ${team.name}`}
                aria-label={`Setor: ${team.name}`}
              />
            )}
            {/* Whose it is, only when it is someone else's: "eu" on
                every row of yours was noise. */}
            {owner && owner !== currentUserId && (
              <span
                className="flex h-4 min-w-4 items-center justify-center rounded-full bg-muted px-1 text-[9px] font-semibold text-muted-foreground"
                title={ownerName ? `Com ${ownerName}` : "Atribuída"}
              >
                {initialsOf(ownerName)}
              </span>
            )}
            {/* The customer is waiting for an answer (096): a quiet
                clock and how long, in the corner, not a line of its own. */}
            {!waitLabel && noReply?.waiting ? (
              <span
                className={cn(
                  "inline-flex items-center gap-0.5 text-[10px] font-medium tabular-nums",
                  noReply.late
                    ? "text-amber-700 dark:text-amber-400"
                    : "text-muted-foreground",
                )}
                title={t("noReplyChip", { wait: formatWait(noReply.minutes) })}
                aria-label={t("noReplyChip", { wait: formatWait(noReply.minutes) })}
              >
                <Clock className="size-3 shrink-0" />
                {esperaCurta(noReply.minutes)}
              </span>
            ) : null}
            {conversation.unread_count > 0 ? (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                {conversation.unread_count}
              </span>
            ) : markedUnread ? (
              <span
                className="h-2.5 w-2.5 rounded-full bg-primary"
                title="Marcada como não lida"
                aria-label="Marcada como não lida"
              />
            ) : null}
            {/* Open is the normal state: a green dot on every row only
                looked like a second "online" mark. Only the others show. */}
            {conversation.status !== "open" ? (
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  STATUS_COLORS[conversation.status]
                )}
                title={STATUS_TITLE[conversation.status] ?? conversation.status}
              />
            ) : null}
          </div>
        </div>
        {waitLabel && (
          <span
            className={cn(
              "mt-1.5 inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold",
              wait.late ? "bg-red-600 text-white" : "bg-amber-400 text-amber-950",
            )}
          >
            <Hand className={cn("h-3 w-3 shrink-0", wait.late && "animate-pulse")} />
            <span className="truncate">
              {waitLabel} · {formatWait(wait.minutes)}
            </span>
          </span>
        )}
        {snoozedUntil && now !== undefined ? (
          <span className="mt-1.5 inline-flex max-w-full items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
            <Clock className="h-3 w-3 shrink-0" />
            <span className="truncate">Adiada {snoozeLabel(snoozedUntil, new Date(now))}</span>
          </span>
        ) : null}
      </div>
    </button>
      {withMenu ? (
        <ConversationStateMenu
          conversationId={conversation.id}
          contactId={contact?.id ?? null}
          iaBloqueada={iaBloqueada}
          open={menuOpen}
          onOpenChange={setMenuOpen}
          className={cn(
            "absolute right-2 top-2 h-6 w-6 bg-card opacity-0 shadow-sm ring-1 ring-border transition-opacity",
            "group-hover:opacity-100 focus-visible:opacity-100 data-[popup-open]:opacity-100 [@media(hover:none)]:pointer-events-none",
          )}
        />
      ) : null}
    </div>
  );
}

/**
 * What the customer's last message was about, as the agent read it
 * (101, Fase 1): an icon before the preview, only for what changes what
 * the team does next. Thanks, "ok" and goodbyes draw nothing.
 */
const INTENCAO_ICON: Partial<Record<Intencao, { icon: typeof Clock; className: string }>> = {
  reclamacao: { icon: MessageSquareWarning, className: "text-red-500" },
  compra: { icon: BadgeDollarSign, className: "text-emerald-600 dark:text-emerald-400" },
  preco: { icon: BadgeDollarSign, className: "text-emerald-600 dark:text-emerald-400" },
  agendamento: { icon: CalendarClock, className: "text-sky-600 dark:text-sky-400" },
  suporte: { icon: LifeBuoy, className: "text-muted-foreground" },
  pergunta: { icon: CircleHelp, className: "text-muted-foreground" },
};

function IntencaoIcon({ intencao }: { intencao?: string | null }) {
  if (!isIntencao(intencao)) return null;
  const meta = INTENCAO_ICON[intencao];
  if (!meta) return null;
  const Icon = meta.icon;
  const label = `O cliente: ${INTENCAO_LABEL[intencao]}`;
  return (
    <span title={label} className="inline-flex shrink-0">
      <Icon className={cn("size-3", meta.className)} aria-label={label} role="img" />
    </span>
  );
}
