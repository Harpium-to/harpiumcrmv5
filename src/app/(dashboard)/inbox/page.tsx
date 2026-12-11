"use client";

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import {
  CONVERSATION_SELECT,
  normalizeConversation,
} from "@/lib/inbox/conversations";
import type { Conversation, Message, Contact, ConversationStatus, Tag } from "@/types";
import { IA_NUNCA_RESPONDE_EVENT, type IaNuncaRespondeDetail } from "@/components/inbox/conversation-state-menu";
import { useRealtime } from "@/hooks/use-realtime";
import { useContactAvatars } from "@/hooks/use-contact-avatars";
import { useSituacoes } from "@/hooks/use-situacoes";
import { ContextoCard } from "@/components/inbox/contexto-card";
import { ConversationList } from "@/components/inbox/conversation-list";
import { MessageThread } from "@/components/inbox/message-thread";
import { ContactSidebar } from "@/components/inbox/contact-sidebar";
import { toast } from "sonner";
import { WifiOff } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  fetchWhatsAppPathInfo,
  unofficialConnection,
} from "@/lib/channels/whatsapp-connection";
import type { WindowRule } from "@/lib/inbox/session-window";
import {
  appendConversations,
  mergeNewest,
  prependOlder,
  refreshConversations,
} from "@/lib/inbox/paginas";
import {
  NewConversationButton,
  type StartedConversationInfo,
} from "@/components/inbox/new-conversation-dialog";
import { InboxEmptyState } from "@/components/inbox/inbox-empty-state";
import { ConversationStatesProvider } from "@/hooks/use-conversation-states";
import { useFillViewport } from "@/hooks/use-fill-viewport";

// Remembers the agent's show/hide choice for the desktop contact panel
// across reloads and sessions (device-scoped, like the theme prefs).
// v2 (docs/plano-agente-autonomo.md, Fase 3): the panel starts closed
// below 1536 px, so the conversation has the room; each person's own
// choice is kept from then on.
const CONTACT_PANEL_STORAGE_KEY = "wacrm:inbox:contact-panel-open:v2";
/** Wide enough for list + conversation + panel without squeezing. */
const CONTACT_PANEL_AUTO_OPEN_PX = 1536;

export default function InboxPage() {
  const t = useTranslations("Inbox.page");
  const router = useRouter();
  const searchParams = useSearchParams();
  /**
   * `?c=<id>` deep-link support. Used when landing here from the
   * dashboard's recent-conversations list so the right thread opens
   * automatically instead of showing the empty center panel.
   */
  const deepLinkConvId = searchParams.get("c");
  /** `?filtro=sem-resposta`: the grouped "sem resposta" notice (099). */
  const urlFilter = searchParams.get("filtro");

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversation, setActiveConversation] =
    useState<Conversation | null>(null);
  const [activeContact, setActiveContact] = useState<Contact | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [whatsappConnected, setWhatsappConnected] = useState<boolean | null>(
    null
  );
  /** Meta's 24h rule, or none on the QR-code path (lib/inbox/session-window.ts). */
  const [windowRule, setWindowRule] = useState<WindowRule>("meta");
  /** A conversation just opened by "Nova conversa" on the official API. */
  const [autoTemplatesFor, setAutoTemplatesFor] = useState<string | null>(null);
  /**
   * Bumped whenever we want children (ConversationList, MessageThread)
   * to refetch from the DB — used as a safety net against missed
   * realtime events. Bumped on WS reconnect and on tab visibility →
   * visible. The initial mount fetches don't depend on this; they fire
   * once on conversationId-change as usual.
   */
  const [resyncToken, setResyncToken] = useState(0);

  /**
   * Whether the desktop contact sidebar (tags / deals / notes) is shown.
   * Starts closed and is settled after mount: the stored choice, else
   * open only on a wide screen. We deliberately do NOT read localStorage
   * or the window in the initializer: the server renders closed, so
   * reading them synchronously would produce a hydration mismatch.
   */
  const [contactPanelOpen, setContactPanelOpen] = useState(false);
  useEffect(() => {
    try {
      const stored = localStorage.getItem(CONTACT_PANEL_STORAGE_KEY);
      if (stored !== null) {
        setContactPanelOpen(stored === "true");
        return;
      }
    } catch {
      // localStorage can throw in private-browsing / sandboxed contexts.
    }
    setContactPanelOpen(window.innerWidth >= CONTACT_PANEL_AUTO_OPEN_PX);
  }, []);

  const handleToggleContactPanel = useCallback(() => {
    setContactPanelOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(CONTACT_PANEL_STORAGE_KEY, String(next));
      } catch {
        // Persistence is best-effort; ignore storage failures.
      }
      return next;
    });
  }, []);

  // Fire the deep-link auto-select exactly once per URL — subsequent
  // list refreshes (realtime, manual refetch) must not snap the user
  // back to the deep-linked conversation if they've already clicked
  // elsewhere.
  const autoSelectedForDeepLinkRef = useRef<string | null>(null);

  // Tracks conversations whose hydrate fetch is currently in flight. The
  // conv-INSERT and the first-message-INSERT events both call into
  // hydrateConversation; the dedupe here keeps it at one refetch per
  // new conversation even when both events arrive within milliseconds.
  const hydratingConvIdsRef = useRef<Set<string>>(new Set());

  /**
   * Synchronous mirror of the conversation ids currently in `conversations`
   * state. Event handlers need to know "do we already have this conv?"
   * without waiting for a setState updater to run — updaters fire during
   * reconciliation, *after* the synchronous handler code returns, so a
   * `let foundInList = false; setState(p => { foundInList = ...; return ... })`
   * flag reads as `false` in the same tick (this exact bug shipped in #105
   * and caused #106: every incoming message and every status flip fired a
   * redundant DB hydrate, swamping the supabase client and starving the
   * realtime channel). The ref is kept in sync via the effect below.
   */
  const knownConvIdsRef = useRef<Set<string>>(new Set());
  // The rows themselves, for the link opener below.
  const conversationsRef = useRef<Conversation[]>([]);
  // The list came at least once (a link before that waits for it).
  const listLoadedRef = useRef(false);
  useEffect(() => {
    const next = new Set<string>();
    for (const c of conversations) next.add(c.id);
    knownConvIdsRef.current = next;
    conversationsRef.current = conversations;
  }, [conversations]);

  // Pull the conversation row with its `contact` joined and merge it
  // into state. Needed because Supabase Realtime payloads only carry the
  // row's own columns — a brand-new conversation arrives without a
  // contact, which surfaced as "Unknown" names, empty avatars, and
  // (when the conv-INSERT event was delayed past the message-INSERT)
  // conversations stuck on "No messages yet" until the user reloaded.
  // Also self-heals if a realtime event was missed: callers can invoke
  // this whenever they reference a conversation id they don't recognise.
  const hydrateConversation = useCallback(async (convId: string) => {
    if (hydratingConvIdsRef.current.has(convId)) return;
    hydratingConvIdsRef.current.add(convId);
    try {
      const supabase = createClient();
      const read = () =>
        supabase.from("conversations").select(CONVERSATION_SELECT).eq("id", convId).maybeSingle();
      let { data, error } = await read();
      // A brand-new contact: the event can beat the row (or its
      // contact) to this client's read. Try again once before giving
      // up, so the person shows without a reload.
      if (!data && !error) {
        await new Promise((r) => setTimeout(r, 1500));
        ({ data, error } = await read());
      }
      if (error) {
        // Supabase errors have non-enumerable properties — log fields
        // explicitly so the console message isn't just `{}`.
        console.error("Failed to hydrate conversation:", {
          message: error.message,
          details: error.details,
          hint: error.hint,
          code: error.code,
        });
        return;
      }
      if (!data) return;
      const fetched = normalizeConversation(data);
      setConversations((prev) => {
        const existing = prev.find((c) => c.id === fetched.id);
        if (existing) {
          // Already in state — keep its fields (a realtime UPDATE may
          // have landed while the fetch was in flight and patched
          // last_message_text / unread_count to fresher values than
          // the row we just read). Only backfill `contact`, which the
          // realtime payloads never carry.
          return prev.map((c) =>
            c.id === fetched.id
              ? { ...c, contact: c.contact ?? fetched.contact }
              : c,
          );
        }
        return [fetched, ...prev];
      });
    } finally {
      hydratingConvIdsRef.current.delete(convId);
    }
  }, []);

  // Check WhatsApp connection status on mount
  useEffect(() => {
    const checkConnection = async () => {
      const supabase = createClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const user = session?.user;

      if (!user) return;

      // On the unofficial path (QR code) the official-API row below
      // doesn't exist: ask the path endpoint, which knows both sides.
      const unofficial = unofficialConnection(await fetchWhatsAppPathInfo());
      if (unofficial) {
        setWhatsappConnected(unofficial.connected);
        // QR code sends like a phone: no 24h rule there.
        setWindowRule("none");
        return;
      }

      // whatsapp_config is one-row-per-account post-multi-user, so
      // the previous `.eq('user_id', user.id)` would miss the row
      // for any teammate who didn't personally save the config —
      // the "WhatsApp not connected" banner would show in the
      // shared inbox even though the admin had it configured.
      // Resolve account_id via the profile and query by that.
      const { data: profile } = await supabase
        .from("profiles")
        .select("account_id")
        .eq("user_id", user.id)
        .maybeSingle();
      const accountId = profile?.account_id as string | undefined;
      if (!accountId) {
        setWhatsappConnected(false);
        return;
      }

      const { data } = await supabase
        .from("whatsapp_config")
        .select("status")
        .eq("account_id", accountId)
        .maybeSingle();

      setWhatsappConnected(data?.status === "connected");
    };

    checkConnection();
  }, []);

  // Handle realtime message events
  const handleMessageEvent = useCallback(
    (event: { eventType: string; new: Message; old: Partial<Message> }) => {
      const newMsg = event.new;

      if (event.eventType === "INSERT") {
        // Add to messages if it belongs to active conversation
        if (
          activeConversation &&
          newMsg.conversation_id === activeConversation.id
        ) {
          setMessages((prev) => {
            // Avoid duplicates
            if (prev.some((m) => m.id === newMsg.id)) return prev;
            // Replace optimistic message if it exists
            const withoutOptimistic = prev.filter(
              (m) => !m.id.startsWith("temp-")
            );
            return [...withoutOptimistic, newMsg];
          });
        }

        // Update conversation list preview. We need to know *synchronously*
        // whether the conv is already in state to decide between patching
        // the preview and triggering a hydrate — see the comment on
        // knownConvIdsRef for why a closure flag inside the updater would
        // always read false here.
        if (knownConvIdsRef.current.has(newMsg.conversation_id)) {
          setConversations((prev) =>
            prev.map((c) =>
              c.id === newMsg.conversation_id
                ? {
                    ...c,
                    last_message_text: newMsg.content_text ?? "",
                    last_message_at: newMsg.created_at,
                    unread_count:
                      activeConversation?.id === newMsg.conversation_id
                        ? 0
                        : c.unread_count + 1,
                  }
                : c,
            ),
          );
        } else {
          // First time we're seeing this conv: the conv-INSERT event
          // hasn't landed yet, or was missed. Hydrate from the DB so
          // the row surfaces with its `contact` joined; the conv-UPDATE
          // event the webhook emits right after the message INSERT will
          // converge state when it arrives.
          hydrateConversation(newMsg.conversation_id);
        }
      }

      if (event.eventType === "UPDATE") {
        // Update message status
        setMessages((prev) =>
          prev.map((m) => (m.id === newMsg.id ? { ...m, ...newMsg } : m))
        );
      }
    },
    [activeConversation, hydrateConversation]
  );

  // Handle realtime conversation events
  const handleConversationEvent = useCallback(
    (event: {
      eventType: string;
      new: Conversation;
      old: Partial<Conversation>;
    }) => {
      const conv = event.new;

      if (event.eventType === "INSERT") {
        // Prepend immediately for snappy UX so the new conv shows in the
        // list right away, then hydrate to fill in the `contact` join
        // (realtime payloads never include joins). Skip both if we
        // already have the row — that shouldn't happen normally, but
        // out-of-order delivery would have us prepending a duplicate.
        if (!knownConvIdsRef.current.has(conv.id)) {
          setConversations((prev) => {
            if (prev.some((c) => c.id === conv.id)) return prev;
            return [conv, ...prev];
          });
          hydrateConversation(conv.id);
        }
      }

      if (event.eventType === "UPDATE") {
        if (knownConvIdsRef.current.has(conv.id)) {
          // If this UPDATE is for the conv the user is currently viewing,
          // suppress the incoming unread_count — the user is reading it
          // RIGHT NOW, so any positive value would just flicker the badge
          // back on for the ~100ms it takes for the reset effect's server
          // UPDATE to round-trip. Non-active convs take the value as-is.
          const isActive = activeConversation?.id === conv.id;
          setConversations((prev) =>
            prev.map((c) =>
              c.id === conv.id
                ? {
                    ...c,
                    ...conv,
                    unread_count: isActive ? 0 : conv.unread_count,
                  }
                : c,
            ),
          );
        } else {
          // UPDATE arrived before the INSERT (or after a missed INSERT)
          // — fetch the row so it surfaces with its contact joined. The
          // patch contained in `conv` will already be reflected in what
          // the hydrate fetch returns.
          hydrateConversation(conv.id);
        }

        // Update active conversation if it changed
        if (activeConversation && conv.id === activeConversation.id) {
          setActiveConversation((prev) =>
            prev ? { ...prev, ...conv } : prev
          );
        }
      }
    },
    [activeConversation, hydrateConversation]
  );

  // Subscribe to realtime. The `isConnected` flag below feeds the
  // reconnect resync: realtime is best-effort and events sent while the
  // WS was disconnected (laptop sleep, network blip, background-tab
  // throttle) are simply lost. We need a way to catch up.
  const { isConnected } = useRealtime({
    channelName: "inbox-realtime",
    onMessageEvent: handleMessageEvent,
    onConversationEvent: handleConversationEvent,
    enabled: true,
  });

  /**
   * Bump `resyncToken` whenever the realtime channel transitions from
   * disconnected → connected *after* the initial connect. The initial
   * connect is covered by the children's on-mount fetches; only later
   * reconnects need a manual refetch to fill the gap.
   *
   * Tracked via a `was-connected` ref rather than a count so that React
   * strict-mode's dev-only effect double-fire doesn't read as a
   * reconnect.
   */
  const wasConnectedRef = useRef(false);
  const initialConnectDoneRef = useRef(false);
  useEffect(() => {
    if (isConnected && !wasConnectedRef.current) {
      // false → true transition
      if (initialConnectDoneRef.current) {
        setResyncToken((n) => n + 1);
      } else {
        initialConnectDoneRef.current = true;
      }
    }
    wasConnectedRef.current = isConnected;
  }, [isConnected]);

  /**
   * Refetch when the tab regains focus. Background tabs may have their
   * WS throttled by the browser even without a full disconnect, so a
   * visibilitychange → visible is a reliable signal that we may have
   * missed events. Cheap to fire; the children dedupe on their own.
   */
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        setResyncToken((n) => n + 1);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  /**
   * Manual refresh trigger for the thread-header refresh button.
   * Bumps the same resyncToken the reconnect / visibility paths use,
   * so it goes through the existing dedupe & refetch plumbing — no
   * separate code path to keep in sync.
   */
  const handleManualRefresh = useCallback(() => {
    setResyncToken((n) => n + 1);
  }, []);

  /**
   * The contact was edited from the conversation's panel (090): show the
   * new name and data at once, then let the list catch up.
   */
  const handleContactUpdated = useCallback(async (contactId: string) => {
    const { data } = await createClient()
      .from("contacts")
      .select("*")
      .eq("id", contactId)
      .maybeSingle();
    if (data) {
      setActiveContact((prev) => (prev?.id === contactId ? (data as Contact) : prev));
    }
    setResyncToken((n) => n + 1);
  }, []);

  const handleConversationsLoaded = useCallback(
    (loaded: Conversation[], mode: "replace" | "append" | "refresh" = "replace") => {
      // Pages of the list (C8): older ones go below; a re-read puts the
      // newest page on top and keeps the rest.
      if (mode === "append") {
        setConversations((prev) => appendConversations(prev, loaded));
        return;
      }
      // The first read keeps what realtime brought before it landed
      // (a new contact writing while the list was still loading).
      setConversations((prev) => refreshConversations(prev, loaded));
      listLoadedRef.current = true;
      // Resolve a pending deep-link here rather than in an effect — this
      // is an event handler, so the setState calls below are allowed by
      // react-hooks/set-state-in-effect. Runs once per ?c=<id> URL value
      // via the ref, so realtime refreshes of the list can't snap the
      // user back to the deep-linked thread after they've navigated.
      if (
        deepLinkConvId &&
        autoSelectedForDeepLinkRef.current !== deepLinkConvId &&
        loaded.length > 0
      ) {
        autoSelectedForDeepLinkRef.current = deepLinkConvId;
        // If the deep-linked conversation is already the active one
        // (e.g. because the user clicked it in the list and we
        // router.replace()'d the URL, which made the ConversationList
        // refetch and land us back here), do NOT re-apply it. Doing so
        // would setMessages([]) on a thread whose messages have
        // already been loaded by MessageThread — and because
        // conversationId didn't change, MessageThread wouldn't
        // refetch. The thread would read "No messages yet" until a
        // full page reload rehydrated state from scratch.
        if (activeConversation?.id === deepLinkConvId) return;
        const match = loaded.find((c) => c.id === deepLinkConvId);
        if (match) {
          setActiveConversation(match);
          setActiveContact(match.contact ?? null);
          setMessages([]);
          // Mirror the optimistic unread reset that handleSelectConversation
          // does — the user just deep-linked into this conv, treat that the
          // same as a click. Leaves activeConversation.unread_count alone so
          // the MessageThread reset effect still fires the server UPDATE.
          if (match.unread_count > 0) {
            setConversations((prev) =>
              prev.map((c) =>
                c.id === match.id ? { ...c, unread_count: 0 } : c,
              ),
            );
          }
        } else {
          // Further back than the first page (C8): read it on its own.
          const wanted = deepLinkConvId;
          void (async () => {
            const { data } = await createClient()
              .from("conversations")
              .select(CONVERSATION_SELECT)
              .eq("id", wanted)
              .maybeSingle();
            // Not found, or another conversation was opened meanwhile.
            if (!data || autoSelectedForDeepLinkRef.current !== wanted) return;
            const conv = normalizeConversation(data);
            setConversations((prev) =>
              prev.some((c) => c.id === conv.id) ? prev : [{ ...conv, unread_count: 0 }, ...prev],
            );
            setActiveConversation(conv);
            setActiveContact(conv.contact ?? null);
            setMessages([]);
          })();
        }
      }
    },
    [deepLinkConvId, activeConversation?.id]
  );

  /**
   * A link to a conversation while the inbox is already open — the
   * "Nova mensagem de…" notice, a task, the waiting alert. The list
   * doesn't read again then, so the block above never sees it: open it
   * here, reading it first when it isn't in the list (a new contact).
   */
  useEffect(() => {
    if (!deepLinkConvId || !listLoadedRef.current) return;
    if (autoSelectedForDeepLinkRef.current === deepLinkConvId) return;
    autoSelectedForDeepLinkRef.current = deepLinkConvId;
    if (activeConversation?.id === deepLinkConvId) return;
    const wanted = deepLinkConvId;
    void (async () => {
      let conv = conversationsRef.current.find((c) => c.id === wanted) ?? null;
      if (!conv) {
        const { data } = await createClient()
          .from("conversations")
          .select(CONVERSATION_SELECT)
          .eq("id", wanted)
          .maybeSingle();
        if (!data || autoSelectedForDeepLinkRef.current !== wanted) return;
        conv = normalizeConversation(data);
      }
      const opened = conv;
      setConversations((prev) =>
        prev.some((c) => c.id === opened.id)
          ? prev.map((c) => (c.id === opened.id && c.unread_count > 0 ? { ...c, unread_count: 0 } : c))
          : [{ ...opened, unread_count: 0 }, ...prev],
      );
      setActiveConversation(opened);
      setActiveContact(opened.contact ?? null);
      setMessages([]);
    })();
  }, [deepLinkConvId, activeConversation?.id]);

  // "IA nunca responde" turned on or off from the list's menu: the
  // mark on the photo and the thread's banner change at once; the next
  // read of the list brings the real tag.
  useEffect(() => {
    const onChange = (e: Event) => {
      const { contactId, ligar } = (e as CustomEvent<IaNuncaRespondeDetail>).detail;
      const patch = (contact: Contact): Contact => {
        const others = (contact.tags ?? []).filter((t) => !t.ai_never_reply);
        return {
          ...contact,
          tags: ligar
            ? [
                ...others,
                {
                  id: `ia-nunca-responde-${contactId}`,
                  name: "IA nunca responde",
                  color: "#6b7280",
                  ai_never_reply: true,
                } as Tag,
              ]
            : others,
        };
      };
      setConversations((prev) =>
        prev.map((c) => (c.contact?.id === contactId ? { ...c, contact: patch(c.contact) } : c)),
      );
      setActiveConversation((prev) =>
        prev?.contact?.id === contactId ? { ...prev, contact: patch(prev.contact) } : prev,
      );
    };
    window.addEventListener(IA_NUNCA_RESPONDE_EVENT, onChange);
    return () => window.removeEventListener(IA_NUNCA_RESPONDE_EVENT, onChange);
  }, []);

  const handleSelectConversation = useCallback(
    (conv: Conversation) => {
      // Re-clicking the already-active conversation would clear the
      // messages array, but the fetch effect in MessageThread only re-runs
      // when conversationId changes — so messages would stay empty until
      // the user navigated away and back. Bail out early instead.
      if (activeConversation?.id === conv.id) return;
      setActiveConversation(conv);
      setActiveContact(conv.contact ?? null);
      setMessages([]);
      // Optimistically clear the unread badge for this conv. The
      // server-side reset is fired by the unread-reset effect inside
      // MessageThread (which reads activeConversation.unread_count, not
      // the list copy — so we deliberately leave that intact below to
      // keep the effect firing), and the realtime UPDATE that comes
      // back will sync to 0 again as a no-op. Zeroing the list copy
      // here means the user sees the badge disappear the instant they
      // click instead of waiting for the round-trip — and it persists
      // even if the realtime UPDATE is dropped.
      setConversations((prev) =>
        prev.map((c) =>
          c.id === conv.id && c.unread_count > 0
            ? { ...c, unread_count: 0 }
            : c,
        ),
      );
      // Record the selection on the deep-link ref BEFORE we change the
      // URL. The router.replace below flips `deepLinkConvId`, which can
      // in turn cause ConversationList to refetch and eventually call
      // handleConversationsLoaded again. Without this line, the ref
      // still points at the previous value, the auto-select block
      // sees `ref !== deepLinkConvId`, fires a second time, and
      // clobbers the messages MessageThread just fetched.
      autoSelectedForDeepLinkRef.current = conv.id;
      // Reflect the selection in the URL so a refresh lands the user
      // back in the same thread, and so copy-paste links work. Use
      // replace() to avoid polluting browser history with every click.
      router.replace(`/inbox?c=${conv.id}`, { scroll: false });
    },
    [activeConversation?.id, router]
  );

  // "Nova conversa": the API answered with the conversation (new or
  // existing). Read it with its contact, put it in the list and open it.
  const handleConversationStarted = useCallback(
    async ({ conversationId, provider }: StartedConversationInfo) => {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("conversations")
        .select(CONVERSATION_SELECT)
        .eq("id", conversationId)
        .maybeSingle();
      if (error || !data) {
        toast.error(t("openFailed"));
        return;
      }
      const conv = normalizeConversation(data);
      setConversations((prev) =>
        prev.some((c) => c.id === conv.id)
          ? prev.map((c) => (c.id === conv.id ? { ...c, ...conv } : c))
          : [conv, ...prev],
      );
      if (provider === "meta") setAutoTemplatesFor(conv.id);
      handleSelectConversation(conv);
    },
    [handleSelectConversation, t],
  );

  // WhatsApp pictures for the contacts the list shows (087). Only the
  // list and the contact panel draw them; the open conversation object
  // is left alone so the thread's own effects don't refire.
  const handlePhotos = useCallback((photos: Record<string, string>) => {
    setConversations((prev) =>
      prev.map((c) =>
        c.contact && photos[c.contact.id]
          ? { ...c, contact: { ...c.contact, avatar_url: photos[c.contact.id] } }
          : c,
      ),
    );
    setActiveContact((prev) =>
      prev && photos[prev.id] ? { ...prev, avatar_url: photos[prev.id] } : prev,
    );
  }, []);
  useContactAvatars(conversations, handlePhotos);

  // Cliente, Em negociação, Quer ser cliente… next to each name (088).
  const { situacoes, definir: handleSituacao } = useSituacoes(conversations);
  // The open conversation's newest message, as the list keeps it fresh.
  const activeLastMessageAt = useMemo(
    () =>
      activeConversation
        ? conversations.find((c) => c.id === activeConversation.id)?.last_message_at ??
          activeConversation.last_message_at ??
          null
        : null,
    [conversations, activeConversation],
  );

  const clearAutoTemplates = useCallback(() => setAutoTemplatesFor(null), []);

  // Mobile "back" — deselect the conversation so the list pane comes
  // back. Also clears the ?c= param so a refresh lands on the list
  // instead of re-opening the thread the user just backed out of.
  const handleCloseConversation = useCallback(() => {
    setActiveConversation(null);
    setActiveContact(null);
    setMessages([]);
    // Clearing the ref lets the deep-link auto-selector fire again if
    // the user later visits /inbox?c=<same-id> — desirable UX.
    autoSelectedForDeepLinkRef.current = null;
    router.replace("/inbox", { scroll: false });
  }, [router]);


  const handleMessagesLoaded = useCallback(
    (loaded: Message[], opts?: { resync: boolean }) => {
      // Read again (C8): what was opened further back stays.
      setMessages((prev) => (opts?.resync ? mergeNewest(prev, loaded) : loaded));
    },
    [],
  );

  const handleOlderMessagesLoaded = useCallback((older: Message[]) => {
    setMessages((prev) => prependOlder(prev, older));
  }, []);

  const handleNewMessage = useCallback((msg: Message) => {
    setMessages((prev) => {
      if (prev.some((m) => m.id === msg.id)) return prev;
      return [...prev, msg];
    });
  }, []);

  const handleUpdateMessage = useCallback(
    (id: string, updates: Partial<Message>) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === id ? { ...m, ...updates } : m))
      );
    },
    []
  );

  const handleStatusChange = useCallback(
    (conversationId: string, status: ConversationStatus) => {
      setConversations((prev) =>
        prev.map((c) => (c.id === conversationId ? { ...c, status } : c))
      );
      if (activeConversation?.id === conversationId) {
        setActiveConversation((prev) => (prev ? { ...prev, status } : prev));
      }
    },
    [activeConversation]
  );

  const handleAssignChange = useCallback(
    (conversationId: string, assignedAgentId: string | null, teamId?: string | null) => {
      const patch = (c: Conversation): Conversation => ({
        ...c,
        assigned_agent_id: assignedAgentId ?? undefined,
        ...(teamId !== undefined ? { team_id: teamId } : {}),
      });
      setConversations((prev) => prev.map((c) => (c.id === conversationId ? patch(c) : c)));
      if (activeConversation?.id === conversationId) {
        setActiveConversation((prev) => (prev ? patch(prev) : prev));
      }
    },
    [activeConversation]
  );

  // Open conversations each person owns — the "Transferir" dialog shows
  // it next to every name, so nobody piles work on the busiest person.
  const openCountByUser = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const c of conversations) {
      if (c.status === "closed" || !c.assigned_agent_id) continue;
      counts[c.assigned_agent_id] = (counts[c.assigned_agent_id] ?? 0) + 1;
    }
    return counts;
  }, [conversations]);

  // On mobile (<lg) we show a SINGLE pane — either the list or the
  // thread — rather than cramming both side-by-side. Selecting a
  // conversation slides the thread in; the thread's back button pops
  // it back to the list. On lg+ both panes render side-by-side as
  // before, unchanged.
  const hasActiveConv = !!activeConversation;

  // The inbox fills the window below whatever is above it (top bar,
  // support banner) instead of guessing that height.
  const fill = useFillViewport<HTMLDivElement>(0);

  return (
    <ConversationStatesProvider activeId={activeConversation?.id ?? null}>
    {/* The side margins match <main>'s padding exactly (a wider
        negative margin scrolled the whole page sideways), and the
        bottom one cancels <main>'s padding so nothing scrolls. */}
    <div
      ref={fill.ref}
      style={fill.style}
      className="-mx-3 -mb-10 flex flex-col overflow-hidden sm:-mx-4 sm:-mb-14"
    >
      {/* WhatsApp connection banner — in the flex column, not absolute,
          so it pushes the panels down instead of overlapping them. */}
      {whatsappConnected === false && (
        <div className="flex shrink-0 items-center justify-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-4 py-2">
          <WifiOff className="h-4 w-4 text-amber-400" />
          <p className="text-xs text-amber-400">
            {t("whatsappNotConnected")}
          </p>
        </div>
      )}

      <div className="flex flex-1 overflow-hidden">
        {/* Left panel: Conversation list.
            Hidden on mobile when a conversation is selected so the
            thread can occupy the full width. Always visible on lg+. */}
        <div
          className={cn(
            "flex h-full flex-1 lg:flex-none",
            hasActiveConv ? "hidden lg:flex" : "flex",
          )}
        >
          <ConversationList
            activeConversationId={activeConversation?.id ?? null}
            onSelect={handleSelectConversation}
            conversations={conversations}
            onConversationsLoaded={handleConversationsLoaded}
            resyncToken={resyncToken}
            situacoes={situacoes}
            urlFilter={urlFilter}
            headerAction={<NewConversationButton onStarted={handleConversationStarted} />}
            emptyState={
              <InboxEmptyState
                connected={whatsappConnected}
                action={<NewConversationButton onStarted={handleConversationStarted} />}
              />
            }
          />
        </div>

        {/* Center panel: Message thread.
            Hidden on mobile when no conversation is selected so the
            list can occupy the full width. Always visible on lg+
            (shows its own empty-state if no thread is picked yet).

            `min-w-0` is load-bearing: without it, a single wide piece
            of content inside the thread (long quote preview, very
            long URL in a message body) forces the flex child past
            its share and pushes the contact-sidebar panel off-screen
            on the right. Issue #165. */}
        <div
          className={cn(
            "flex h-full min-w-0 flex-1 lg:flex",
            hasActiveConv ? "flex" : "hidden lg:flex",
          )}
        >
          <MessageThread
            conversation={activeConversation}
            contact={activeContact}
            messages={messages}
            onMessagesLoaded={handleMessagesLoaded}
            onOlderMessagesLoaded={handleOlderMessagesLoaded}
            onNewMessage={handleNewMessage}
            onUpdateMessage={handleUpdateMessage}
            onStatusChange={handleStatusChange}
            onAssignChange={handleAssignChange}
            openCountByUser={openCountByUser}
            onBack={handleCloseConversation}
            resyncToken={resyncToken}
            onRefresh={handleManualRefresh}
            contactPanelOpen={contactPanelOpen}
            onToggleContactPanel={handleToggleContactPanel}
            windowRule={windowRule}
            autoOpenTemplatesFor={autoTemplatesFor}
            onTemplatesAutoOpened={clearAutoTemplates}
            contextSlot={
              activeConversation ? (
                <ContextoCard
                  key={activeConversation.id}
                  conversationId={activeConversation.id}
                  lastMessageAt={activeLastMessageAt}
                  onSituacao={handleSituacao}
                />
              ) : null
            }
          />
        </div>

        {/* Right panel: Contact sidebar — desktop only, and only when the
            agent hasn't collapsed it via the thread-header toggle (#258).
            On mobile it's always hidden (the `lg:block` below), so the
            toggle — which is itself desktop-only — never affects it. */}
        {contactPanelOpen && (
          <div className="hidden lg:block motion-panel">
            <ContactSidebar
              contact={activeContact}
              conversationId={activeConversation?.id ?? null}
              onContactUpdated={handleContactUpdated}
            />
          </div>
        )}
      </div>
    </div>
    </ConversationStatesProvider>
  );
}
