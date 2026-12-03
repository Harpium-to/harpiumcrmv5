"use client";

import { useCallback, useEffect, useRef } from "react";

import type { Conversation } from "@/types";

// ============================================================
// WhatsApp pictures for the conversations the Inbox shows (087).
//
// A message arriving already brings its contact's picture (the UAZAPI
// webhook). This covers everyone else: contacts from before, and the
// chats copied from the phone. It asks, 20 at a time, for the newest
// conversations whose contact has no picture yet, once per contact per
// visit; the server asks WhatsApp at most once a week per contact, so
// a contact that has no picture costs nothing the next time. A CRM
// without UAZAPI (the official API never hands out pictures) answers
// "not available" and the Inbox stops asking.
// ============================================================

/** Newest conversations looked at per visit: older ones get theirs when they write. */
export const AVATAR_WINDOW = 60;
const PER_CALL = 20;

/**
 * The contacts, among the first `limit` conversations, that have no
 * picture and were not asked about in this visit. Instagram threads are
 * left out: their contact has no WhatsApp. Pure.
 */
export function avatarCandidates(
  conversations: Conversation[],
  asked: ReadonlySet<string>,
  limit: number = AVATAR_WINDOW,
): string[] {
  const out: string[] = [];
  for (const conversation of conversations.slice(0, limit)) {
    const contact = conversation.contact;
    if (!contact || contact.avatar_url || conversation.channel === "instagram") continue;
    if (asked.has(contact.id) || out.includes(contact.id)) continue;
    out.push(contact.id);
  }
  return out;
}

export function useContactAvatars(
  conversations: Conversation[],
  onPhotos: (photos: Record<string, string>) => void,
) {
  const latest = useRef(conversations);
  const report = useRef(onPhotos);
  const asked = useRef(new Set<string>());
  const busy = useRef(false);
  const stopped = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    report.current = onPhotos;
  }, [onPhotos]);

  // One round at a time; when it ends it looks again at the list as it
  // is then, so a conversation that arrived meanwhile is not missed.
  const run = useCallback(async () => {
    if (busy.current || stopped.current) return;
    busy.current = true;
    try {
      for (;;) {
        const ids = avatarCandidates(latest.current, asked.current).slice(0, PER_CALL);
        if (ids.length === 0 || stopped.current || !mounted.current) break;
        for (const id of ids) asked.current.add(id);
        const res = await fetch("/api/contacts/avatars", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids }),
        });
        if (!res.ok) break;
        const json = (await res.json().catch(() => null)) as {
          available?: boolean;
          photos?: Record<string, string>;
        } | null;
        if (json?.available === false) {
          stopped.current = true;
          break;
        }
        const photos = json?.photos ?? {};
        if (mounted.current && Object.keys(photos).length > 0) report.current(photos);
      }
    } catch {
      // Offline or mid-deploy: the letter stays, the next visit tries again.
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    latest.current = conversations;
    void run();
  }, [conversations, run]);
}
