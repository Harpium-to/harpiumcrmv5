"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useWaitingConversations } from "@/hooks/use-waiting-conversations";
import {
  attentionCount,
  DEFAULT_PREFS,
  electTab,
  messageAlert,
  notificationAlert,
  parsePrefs,
  prefsKey,
  presenceOf,
  titleWithCount,
  type AlertPrefs,
  type ConversationRow,
  type NotificationRow,
  type TabClaim,
  type TabPresence,
} from "@/lib/avisos/regras";
import { playPing, unlockSound } from "@/lib/avisos/som";

/**
 * Avisos (C3): a sound and a notice on the computer's screen when a
 * customer writes or a conversation comes to you, and "(3)" in the tab.
 *
 * One provider for the whole dashboard, inside the keyed
 * WaitingConversationsProvider (so switching CRMs starts over). It
 * keeps the unread count per conversation, which the menu's Inbox dot
 * also reads (`useTotalUnread`), so there is one Realtime channel for
 * it instead of one per reader.
 *
 * With the CRM open in several tabs every tab hears the same event;
 * they tell each other where they are over a BroadcastChannel and
 * exactly one pings (`electTab`).
 */

export type DesktopPermission = NotificationPermission | "unsupported";

interface AvisosState {
  /** Conversations with at least one unread message. */
  totalUnread: number;
  prefs: AlertPrefs;
  setPrefs: (next: Partial<AlertPrefs>) => void;
  permission: DesktopPermission;
  /** Asks the browser (must run from a click) and turns the notice on. */
  enableDesktop: () => Promise<DesktopPermission>;
  /** "Testar aviso": what a new message would do in this tab. */
  test: () => void;
}

const AvisosContext = createContext<AvisosState>({
  totalUnread: 0,
  prefs: DEFAULT_PREFS,
  setPrefs: () => {},
  permission: "unsupported",
  enableDesktop: async () => "unsupported",
  test: () => {},
});

export function useAvisos(): AvisosState {
  return useContext(AvisosContext);
}

/** For the menu's Inbox dot. */
export function useTotalUnread(): number {
  return useContext(AvisosContext).totalUnread;
}

/** This page load's name in the elections (module scope: one per tab). */
const TAB_ID =
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

// Preferences and the browser's permission live outside React
// (localStorage, the Notification API); useSyncExternalStore reads
// them, and this tab's own writes ping its subscribers.
const localChange = new EventTarget();
const PREFS_EVENT = "prefs";
const PERMISSION_EVENT = "permission";

function subscribePrefs(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  localChange.addEventListener(PREFS_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    localChange.removeEventListener(PREFS_EVENT, onChange);
  };
}

function readPrefsRaw(userId: string | null): string | null {
  if (!userId) return null;
  try {
    return localStorage.getItem(prefsKey(userId));
  } catch {
    return null;
  }
}

function subscribePermission(onChange: () => void): () => void {
  localChange.addEventListener(PERMISSION_EVENT, onChange);
  // Allowing or blocking from the address bar while the page is open.
  let status: PermissionStatus | null = null;
  let gone = false;
  navigator.permissions
    ?.query({ name: "notifications" as PermissionName })
    .then((s) => {
      if (gone) return;
      status = s;
      s.addEventListener("change", onChange);
    })
    .catch(() => {});
  return () => {
    gone = true;
    localChange.removeEventListener(PERMISSION_EVENT, onChange);
    status?.removeEventListener("change", onChange);
  };
}

/** How long the tabs wait for each other's claims before deciding. */
const ELECTION_MS = 250;
const CHANNEL = "harpium-avisos";

type Wire =
  | { type: "claim"; key: string; claim: TabClaim }
  | { type: "acted"; key: string };

function readPermission(): DesktopPermission {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return Notification.permission;
}

function openConversationHere(): string | null {
  if (typeof window === "undefined") return null;
  if (!window.location.pathname.startsWith("/inbox")) return null;
  return new URLSearchParams(window.location.search).get("c");
}

function presenceFor(conversationId: string | null): TabPresence {
  return presenceOf({
    visible: document.visibilityState === "visible",
    focused: document.hasFocus(),
    openConversationId: openConversationHere(),
    conversationId,
  });
}

interface Alert {
  key: string;
  conversationId: string | null;
  /** Filled in by the tab that wins, so only it looks the name up. */
  resolve: () => Promise<{ title: string; body: string }>;
}

export function AvisosProvider({ children }: { children: React.ReactNode }) {
  const t = useTranslations("Avisos");
  const router = useRouter();
  const pathname = usePathname();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const { items: waiting, now } = useWaitingConversations();

  const [unread, setUnread] = useState<Map<string, number>>(new Map());
  const unreadRef = useRef<Map<string, number>>(new Map());
  const prefsRaw = useSyncExternalStore(
    subscribePrefs,
    () => readPrefsRaw(userId),
    () => null,
  );
  const prefs = useMemo(() => parsePrefs(prefsRaw), [prefsRaw]);
  const prefsRef = useRef<AlertPrefs>(DEFAULT_PREFS);
  useEffect(() => {
    prefsRef.current = prefs;
  }, [prefs]);
  const permission = useSyncExternalStore<DesktopPermission>(
    subscribePermission,
    readPermission,
    () => "unsupported",
  );

  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  }, [router]);

  const setPrefs = useCallback(
    (patch: Partial<AlertPrefs>) => {
      const next = { ...prefsRef.current, ...patch };
      prefsRef.current = next;
      if (!userId) return;
      try {
        localStorage.setItem(prefsKey(userId), JSON.stringify(next));
      } catch {
        // Private mode or full storage: nothing to keep.
      }
      localChange.dispatchEvent(new Event(PREFS_EVENT));
    },
    [userId],
  );

  const enableDesktop = useCallback(async (): Promise<DesktopPermission> => {
    let result = readPermission();
    if (result === "default") {
      try {
        result = await Notification.requestPermission();
      } catch {
        result = readPermission();
      }
      localChange.dispatchEvent(new Event(PERMISSION_EVENT));
    }
    if (result === "granted") setPrefs({ desktop: true });
    return result;
  }, [setPrefs]);

  // Audio stays muted until the person interacts with the page.
  useEffect(() => {
    const unlock = () => unlockSound();
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  // ---- what the winning tab does ----
  const deliver = useCallback(
    async (alert: Alert, presence: TabPresence, kind: "message" | "notice") => {
      const p = prefsRef.current;
      const desktop = presence === "background" && p.desktop && readPermission() === "granted";
      const showToast = presence === "focused" && kind === "notice";
      if (!desktop && !p.sound && !showToast) return;
      if (p.sound) playPing();
      if (!desktop && !showToast) return;
      const { title, body } = await alert.resolve();
      const open = () => {
        if (alert.conversationId) routerRef.current.push(`/inbox?c=${alert.conversationId}`);
      };
      if (showToast) {
        toast(title, {
          description: body || undefined,
          duration: 8_000,
          action: alert.conversationId ? { label: tRef.current("open"), onClick: open } : undefined,
        });
        return;
      }
      try {
        const n = new Notification(title, {
          body,
          // One notice per conversation on the screen: a second message
          // replaces the first instead of piling up.
          tag: alert.conversationId ? `harpium-conversa-${alert.conversationId}` : alert.key,
          icon: "/icon",
        });
        n.onclick = () => {
          window.focus();
          open();
          n.close();
        };
      } catch {
        // Phones only show notices through a service worker (plan of
        // its own); the sound above already went.
      }
    },
    [],
  );

  // ---- the tabs agree on who pings ----
  const claimsRef = useRef<Map<string, { claims: TabClaim[]; at: number; acted: boolean }>>(new Map());
  const channelRef = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const bc = new BroadcastChannel(CHANNEL);
    channelRef.current = bc;
    bc.onmessage = (e: MessageEvent<Wire>) => {
      const msg = e.data;
      if (!msg || typeof msg !== "object" || typeof msg.key !== "string") return;
      const entry = claimsRef.current.get(msg.key) ?? { claims: [], at: Date.now(), acted: false };
      if (msg.type === "claim") entry.claims.push(msg.claim);
      if (msg.type === "acted") entry.acted = true;
      claimsRef.current.set(msg.key, entry);
    };
    return () => {
      bc.close();
      channelRef.current = null;
    };
  }, []);

  const raise = useCallback(
    (alert: Alert, kind: "message" | "notice") => {
      const p = prefsRef.current;
      if (!p.sound && !p.desktop && kind === "message") return;
      const mine: TabClaim = { tabId: TAB_ID, presence: presenceFor(alert.conversationId) };
      const bc = channelRef.current;
      if (!bc) {
        if (mine.presence !== "viewing") void deliver(alert, mine.presence, kind);
        return;
      }
      const map = claimsRef.current;
      // Forget elections nobody needs any more.
      const cutoff = Date.now() - 10_000;
      for (const [k, v] of map) if (v.at < cutoff) map.delete(k);
      const entry = map.get(alert.key) ?? { claims: [], at: Date.now(), acted: false };
      entry.claims.push(mine);
      map.set(alert.key, entry);
      bc.postMessage({ type: "claim", key: alert.key, claim: mine } satisfies Wire);
      window.setTimeout(() => {
        const current = claimsRef.current.get(alert.key);
        if (!current || current.acted) return;
        const winner = electTab(current.claims);
        if (!winner || winner.tabId !== TAB_ID) return;
        current.acted = true;
        channelRef.current?.postMessage({ type: "acted", key: alert.key } satisfies Wire);
        void deliver(alert, winner.presence, kind);
      }, ELECTION_MS);
    },
    [deliver],
  );

  const test = useCallback(() => {
    unlockSound();
    const p = prefsRef.current;
    if (p.sound) {
      // The click that asked for the test just unlocked the audio;
      // give it a moment to start.
      window.setTimeout(() => playPing({ force: true }), 60);
    }
    if (p.desktop && readPermission() === "granted") {
      try {
        new Notification(tRef.current("testTitle"), { body: tRef.current("testBody"), icon: "/icon" });
      } catch {
        // see deliver()
      }
    }
  }, []);

  // ---- Realtime: unread counts, new messages, notices ----
  useEffect(() => {
    if (!userId) return;
    const supabase = createClient();
    let cancelled = false;
    let loaded = false;

    const commit = (next: Map<string, number>) => {
      unreadRef.current = next;
      setUnread(next);
    };

    const contactName = async (contactId: string | null): Promise<string | null> => {
      if (!contactId) return null;
      const { data } = await supabase
        .from("contacts")
        .select("name, phone")
        .eq("id", contactId)
        .maybeSingle();
      const c = data as { name?: string | null; phone?: string | null } | null;
      return c?.name?.trim() || c?.phone || null;
    };

    (async () => {
      // Only the ones with something unread: the rest count as zero.
      const { data, error } = await supabase
        .from("conversations")
        .select("id, unread_count")
        .gt("unread_count", 0);
      if (cancelled) return;
      loaded = true;
      if (error || !data) return;
      const next = new Map<string, number>();
      for (const row of data as { id: string; unread_count: number | null }[]) {
        next.set(row.id, row.unread_count ?? 0);
      }
      commit(next);
    })();

    const conversations = supabase
      .channel("avisos-conversations")
      .on("postgres_changes", { event: "*", schema: "public", table: "conversations" }, (payload) => {
        const prev = unreadRef.current;
        if (payload.eventType === "DELETE") {
          const id = (payload.old as { id?: string }).id;
          if (id && prev.has(id)) {
            const next = new Map(prev);
            next.delete(id);
            commit(next);
          }
          return;
        }
        const row = payload.new as ConversationRow;
        const count = row.unread_count ?? 0;
        const before = prev.get(row.id);
        if ((before ?? 0) !== count) {
          const next = new Map(prev);
          if (count > 0) next.set(row.id, count);
          else next.delete(row.id);
          commit(next);
        }
        if (!loaded) return;
        const alert = messageAlert(before, row, { userId, scope: prefsRef.current.scope });
        if (!alert) return;
        raise(
          {
            key: alert.key,
            conversationId: alert.conversationId,
            resolve: async () => {
              const name = (await contactName(alert.contactId)) ?? tRef.current("someone");
              return {
                title: alert.waiting
                  ? tRef.current("waitingTitle", { name })
                  : tRef.current("messageTitle", { name }),
                body: alert.preview || tRef.current("messageNoText"),
              };
            },
          },
          "message",
        );
      })
      .subscribe();

    const notices = supabase
      .channel("avisos-notifications")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications" }, (payload) => {
        const alert = notificationAlert(payload.new as NotificationRow);
        if (!alert) return;
        raise(
          {
            key: alert.key,
            conversationId: alert.conversationId,
            resolve: async () => ({ title: alert.title, body: alert.body }),
          },
          "notice",
        );
      })
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(conversations);
      supabase.removeChannel(notices);
    };
  }, [userId, raise]);

  // ---- "(3) Harpium CRM" in the tab, from any screen ----
  const count = attentionCount(
    unread.keys(),
    waiting.map((w) => w.id),
  );
  useEffect(() => {
    document.title = titleWithCount(document.title, count);
  }, [count, pathname, now]);

  const value = useMemo<AvisosState>(
    () => ({
      totalUnread: unread.size,
      prefs,
      setPrefs,
      permission,
      enableDesktop,
      test,
    }),
    [unread, prefs, setPrefs, permission, enableDesktop, test],
  );

  return <AvisosContext.Provider value={value}>{children}</AvisosContext.Provider>;
}
