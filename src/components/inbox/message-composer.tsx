"use client";

import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useMemo,
  KeyboardEvent,
} from "react";
import {
  Send,
  LayoutTemplate,
  Paperclip,
  Image as ImageIcon,
  Video,
  FileText,
  Mic,
  Pause,
  Play,
  Square,
  Trash2,
  X,
  Loader2,
  Sparkles,
  Plus,
  MessageSquareDashed,
  Zap,
  CalendarClock,
  StickyNote,
  Smile,
  Wand2,
  Undo2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { GatedButton } from "@/components/ui/gated-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCan } from "@/hooks/use-can";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  uploadAccountMedia,
  deleteAccountMedia,
  MEDIA_MAX_BYTES_BY_KIND,
} from "@/lib/storage/upload-media";
import { ReplyQuote } from "./reply-quote";
import { useTranslations } from "next-intl";
import {
  InteractiveBuilder,
  blankButtonsPayload,
} from "@/components/interactive/interactive-builder";
import { validateInteractivePayload } from "@/lib/whatsapp/interactive";
import type { InteractiveMessagePayload, QuickReply } from "@/types";
import { QuickReplyPicker, useQuickReplyList } from "./quick-reply-picker";
import { ConversationShortcuts, SlashQuickReplies } from "./conversation-shortcuts";
import { SempreIgualHint } from "./sempre-igual-hint";
import { VoiceLevel } from "./voice-level";
import { ScheduleMessageDialog } from "./schedule-message-dialog";
import { NoteComposer } from "./note-composer";
import { OPEN_NOTE_EVENT } from "@/lib/inbox/atalhos";
import { ATTACH_FILE_EVENT, EMOJIS, kindForFile, PICKER_ACCEPT } from "@/lib/inbox/arquivos";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { REWRITE_IDLE_MS, shouldOfferRewrite } from "@/lib/ai/reescrever";
import { matchQuickReplies, moveHighlight, slashQuery } from "@/lib/inbox/slash";
import { fillQuickReply, type QuickReplyContact } from "@/lib/quick-replies/variables";

/** Media content types an agent can send from the composer. */
export type ComposerMediaKind = "image" | "video" | "document" | "audio";

/** Supabase Storage bucket holding agent-sent chat attachments (migration 023). */
export const CHAT_MEDIA_BUCKET = "chat-media";

/** Meta caps media captions at 1024 chars. Enforced here and in the send route. */
export const MEDIA_CAPTION_MAX = 1024;

/** Hard cap on a single voice recording so it can't blow the upload/
 *  transcode limits — auto-stops the recorder when reached. */
const MAX_RECORDING_SECONDS = 5 * 60;

export interface SendMediaPayload {
  kind: ComposerMediaKind;
  /** Public chat-media URL Meta fetches at send time. */
  mediaUrl: string;
  /** Storage object path — lets the caller GC the object if the send fails. */
  path: string;
  /** Optional caption (image/video/document only). */
  caption?: string;
  /** Original file name — surfaced to the recipient for documents. */
  filename?: string;
  replyToId?: string;
}

interface ReplyDraft {
  /** Internal UUID of the message being replied to — sent back through onSend. */
  id: string;
  authorLabel: string;
  preview: string;
}

// PICKER_ACCEPT mirrors the chat-media bucket's allowed_mime_types
// (migration 023) for the file picker so unsupported files are rejected
// before upload rather than failing with a confusing Storage error. Audio
// has no picker — it's captured via the recorder. (lib/inbox/arquivos.ts)

interface MediaDraft {
  kind: ComposerMediaKind;
  mediaUrl: string;
  /**
   * Storage path — used to GC the object if the draft is discarded.
   * Empty for a quick reply's file, which the reply keeps owning.
   */
  path: string;
  filename: string;
  caption: string;
}

interface MessageComposerProps {
  conversationId: string;
  sessionExpired: boolean;
  onSend: (text: string, replyToId?: string) => void;
  onSendMedia: (payload: SendMediaPayload) => void;
  onSendInteractive: (payload: InteractiveMessagePayload, replyToId?: string) => void;
  onOpenTemplates: () => void;
  replyTo?: ReplyDraft | null;
  onClearReply?: () => void;
  /** Whose data fills `{{nome}}` and the other quick-reply variables. */
  quickReplyContact?: QuickReplyContact | null;
  /** "Nota interna" (C2): saves a note only the team sees. Without it
   *  the composer has no note mode. True when saved. */
  onSaveNote?: (text: string, mentions: string[]) => Promise<boolean>;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/** Worker that encodes mic input to Ogg/Opus entirely in the browser
 *  (vendored from opus-recorder into /public). Recording client-side in a
 *  Meta-accepted format means no server ffmpeg / transcode step. */
const OPUS_ENCODER_PATH = "/opus/encoderWorker.min.js";

export function MessageComposer({
  conversationId,
  sessionExpired,
  onSend,
  onSendMedia,
  onSendInteractive,
  onOpenTemplates,
  replyTo,
  onClearReply,
  quickReplyContact,
  onSaveNote,
}: MessageComposerProps) {
  const t = useTranslations("Inbox.composer");

  const [text, setText] = useState("");
  // The last text sent from here: "Você digita isso sempre" (C7) still
  // shows after Enter, when the repeated message is already gone.
  const [lastSent, setLastSent] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // "Melhorar texto": once the person stops typing, a small button over
  // the box rewrites what they wrote (spelling, punctuation, a little
  // polish). `rewriteIdle` flips on REWRITE_IDLE_MS after the last key;
  // `beforeRewrite` keeps the original so "Desfazer" can bring it back
  // until they type again.
  const [rewriteIdle, setRewriteIdle] = useState(false);
  const [rewriting, setRewriting] = useState(false);
  const [beforeRewrite, setBeforeRewrite] = useState<string | null>(null);
  useEffect(() => {
    setRewriteIdle(false);
    if (!text.trim()) return;
    const id = window.setTimeout(() => setRewriteIdle(true), REWRITE_IDLE_MS);
    return () => window.clearTimeout(id);
  }, [text]);

  // Interactive-message builder dialog + quick-reply picker.
  const [interactiveOpen, setInteractiveOpen] = useState(false);
  const [interactivePayload, setInteractivePayload] =
    useState<InteractiveMessagePayload>(blankButtonsPayload);
  const [savingQuickReply, setSavingQuickReply] = useState(false);
  const [quickReplyOpen, setQuickReplyOpen] = useState(false);
  // "Agendar envio" (C2): what is in the box, at a set time.
  const [scheduleOpen, setScheduleOpen] = useState(false);
  // "Nota interna" (C2): the box writes to the team instead. N, outside
  // the boxes, opens it too (lib/inbox/atalhos.ts).
  const [noteMode, setNoteMode] = useState(false);
  useEffect(() => {
    if (!onSaveNote) return;
    const open = () => setNoteMode(true);
    window.addEventListener(OPEN_NOTE_EVENT, open);
    return () => window.removeEventListener(OPEN_NOTE_EVENT, open);
  }, [onSaveNote]);
  // "/" at the start of the box searches the quick replies (as in
  // WhatsApp Business); Esc closes the list for this "/…".
  const [slashClosed, setSlashClosed] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  // The keyboard help, also on ⌘/ / Ctrl+/.
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  // Media attachment state. `draft` holds an uploaded-but-not-yet-sent
  // attachment; `busy` covers the upload/transcode window.
  const [draft, setDraft] = useState<MediaDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const documentInputRef = useRef<HTMLInputElement>(null);
  // Mirror of `draft` for the unmount cleanup, which can't read render
  // state. Kept in sync below so navigating away with a staged-but-unsent
  // attachment GCs the orphaned object.
  const draftRef = useRef<MediaDraft | null>(null);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  // Best-effort GC of a staged object the user never sent. Fire-and-forget.
  const removeStaged = useCallback((path: string | undefined) => {
    if (!path) return;
    void deleteAccountMedia(CHAT_MEDIA_BUCKET, path).catch(() => {});
  }, []);

  // Voice recording state. The recorder encodes Ogg/Opus in-browser
  // (opus-recorder) so there's no server-side transcode.
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const recorderRef = useRef<import("opus-recorder").default | null>(null);
  const cancelledRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // The mic button beside Send (as in WhatsApp Web): "Enviar" on the
  // recording bar sends the voice note at once; "Parar e ouvir" stages
  // it for a listen first, as before.
  const [paused, setPaused] = useState(false);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [sendingVoice, setSendingVoice] = useState(false);
  const sendOnStopRef = useRef(false);

  // Viewers (read-only role) can browse the inbox but never send.
  // For solo users this is always true — single-owner accounts pass
  // every capability — so the disabled branch is a no-op there.
  const canSend = useCan("send-messages");
  const readOnly = !canSend;
  // Media (like free-form text) is only allowed inside the 24h window.
  const inputsDisabled = readOnly || sessionExpired;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const startTimer = useCallback(() => {
    if (timerRef.current !== null) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => setRecordSeconds((s) => s + 1), 1000);
  }, []);

  // Tear down any live recording + timer on unmount so a mid-record
  // navigation doesn't leak the mic, and GC a staged-but-unsent
  // attachment so it doesn't orphan in the bucket.
  useEffect(() => {
    return () => {
      clearTimer();
      cancelledRef.current = true;
      // stop() releases the mic stream + audio context inside opus-recorder.
      void recorderRef.current?.stop().catch(() => {});
      removeStaged(draftRef.current?.path);
    };
  }, [clearTimer, removeStaged]);

  const adjustHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    // Max 4 lines (~96px)
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
  }, []);

  const handleSend = useCallback(async () => {
    const trimmed = text.trim();
    if (!trimmed || sending || sessionExpired) return;

    setSending(true);
    try {
      onSend(trimmed, replyTo?.id);
      setLastSent(trimmed);
      setText("");
      setBeforeRewrite(null);
      if (textareaRef.current) {
        textareaRef.current.style.height = "auto";
      }
    } finally {
      setSending(false);
    }
  }, [text, sending, sessionExpired, onSend, replyTo?.id]);

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const value = e.target.value;
      setText(value);
      setBeforeRewrite(null);
      // A new "/…" opens the list again; a new search starts at the top.
      if (!value.startsWith("/")) setSlashClosed(false);
      setSlashIndex(0);
      adjustHeight();
    },
    [adjustHeight]
  );

  // Ask the AI assistant for a suggested reply and drop it into the
  // composer for the agent to edit + send. Read-only server-side —
  // nothing is sent until the agent hits Send.
  const handleDraft = useCallback(async () => {
    if (drafting) return;
    setDrafting(true);
    try {
      const res = await fetch("/api/ai/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation_id: conversationId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.code === "ai_not_configured") {
          toast.error("A IA ainda não está configurada — ative em Agentes › Configuração.");
        } else {
          toast.error(data.error ?? "Não consegui escrever uma resposta.");
        }
        return;
      }
      const draftText = typeof data.draft === "string" ? data.draft.trim() : "";
      if (!draftText) {
        toast.error("O assistente não devolveu uma resposta.");
        return;
      }
      setText(draftText);
      // Let the textarea grow to fit and drop the cursor at the end so
      // the agent can tweak immediately.
      requestAnimationFrame(() => {
        adjustHeight();
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    } catch {
      toast.error("Não consegui falar com o assistente de IA.");
    } finally {
      setDrafting(false);
    }
  }, [drafting, conversationId, adjustHeight]);

  // Put text in the box and keep the cursor at the end (after a rewrite
  // or its undo).
  const replaceText = useCallback(
    (next: string) => {
      setText(next);
      requestAnimationFrame(() => {
        adjustHeight();
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    },
    [adjustHeight]
  );

  const handleRewrite = useCallback(async () => {
    const original = text;
    if (rewriting || !shouldOfferRewrite(original)) return;
    setRewriting(true);
    try {
      const res = await fetch("/api/ai/reescrever", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: original, conversation_id: conversationId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.code === "ai_not_configured") {
          toast.error("A IA ainda não está configurada — ative em Agentes › Configuração.");
        } else {
          toast.error(data.error ?? "Não consegui melhorar o texto.");
        }
        return;
      }
      const better = typeof data.text === "string" ? data.text.trim() : "";
      // Typed meanwhile: what they wrote now wins over the old rewrite.
      if (!better || textareaRef.current?.value !== original) return;
      if (better === original.trim()) {
        toast.success("O texto já estava certinho.");
        return;
      }
      replaceText(better);
      setBeforeRewrite(original);
    } catch {
      toast.error("Não consegui falar com a IA.");
    } finally {
      setRewriting(false);
    }
  }, [text, rewriting, conversationId, replaceText]);

  const undoRewrite = useCallback(() => {
    if (beforeRewrite === null) return;
    replaceText(beforeRewrite);
    setBeforeRewrite(null);
  }, [beforeRewrite, replaceText]);

  // ---- Interactive message + quick replies --------------------------

  const openInteractiveBuilder = useCallback(
    (seed?: InteractiveMessagePayload) => {
      setInteractivePayload(seed ?? blankButtonsPayload());
      setInteractiveOpen(true);
    },
    [],
  );

  const sendInteractive = useCallback(() => {
    const result = validateInteractivePayload(interactivePayload);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    onSendInteractive(interactivePayload, replyTo?.id);
    setInteractiveOpen(false);
    onClearReply?.();
  }, [interactivePayload, onSendInteractive, replyTo?.id, onClearReply]);

  // Persist the current builder payload as a reusable interactive snippet.
  const saveAsQuickReply = useCallback(async () => {
    const result = validateInteractivePayload(interactivePayload);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    const title = window
      .prompt(t("quickReplyNamePrompt"))
      ?.trim();
    if (!title) return;
    setSavingQuickReply(true);
    try {
      const res = await fetch("/api/quick-replies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          kind: "interactive",
          interactive_payload: interactivePayload,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? t("quickReplySaveError"));
        return;
      }
      toast.success(t("quickReplySaved"));
    } catch {
      toast.error(t("quickReplySaveError"));
    } finally {
      setSavingQuickReply(false);
    }
  }, [interactivePayload, t]);

  // A picked quick reply: text fills the composer; interactive opens the
  // builder pre-filled so the agent can tweak before sending; a file is
  // staged like an attachment, caption filled in, for the agent to send.
  const handlePickQuickReply = useCallback(
    (qr: QuickReply) => {
      setQuickReplyOpen(false);
      if (qr.kind === "interactive" && qr.interactive_payload) {
        openInteractiveBuilder(qr.interactive_payload);
        return;
      }
      if (qr.kind === "media" && qr.media_kind && qr.media_url) {
        // An attachment staged before stays this agent's to discard.
        removeStaged(draftRef.current?.path);
        setDraft({
          kind: qr.media_kind,
          mediaUrl: qr.media_url,
          // Not this draft's to delete: the quick reply owns the file.
          path: "",
          filename: qr.media_filename ?? "documento",
          caption:
            qr.media_kind === "audio"
              ? ""
              : fillQuickReply(qr.content_text ?? "", quickReplyContact ?? {}).text,
        });
        return;
      }
      // Variables are filled here, before the text reaches the box, so
      // what the agent reviews is what the customer will read.
      const body = fillQuickReply(qr.content_text ?? "", quickReplyContact ?? {}).text;
      // Separate the snippet from any existing draft with a newline so the
      // words don't run together ("Thanks" + "we'll…" → "Thankswe'll…").
      setText((prev) =>
        prev && !/\s$/.test(prev) ? `${prev}\n${body}` : `${prev}${body}`,
      );
      requestAnimationFrame(() => {
        adjustHeight();
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    },
    [openInteractiveBuilder, adjustHeight, quickReplyContact, removeStaged],
  );

  // ---- "/" quick replies and keys ------------------------------------

  const slash = slashClosed || inputsDisabled ? null : slashQuery(text);
  const { items: quickReplies, loading: quickRepliesLoading } = useQuickReplyList(slash !== null);
  const slashMatches = useMemo(
    () => (slash === null ? [] : matchQuickReplies(quickReplies, slash)),
    [slash, quickReplies],
  );
  const slashHighlight = Math.min(slashIndex, Math.max(0, slashMatches.length - 1));

  const pickSlash = useCallback(
    (qr: QuickReply) => {
      // The "/…" search goes; the reply takes its place.
      setText("");
      setSlashClosed(false);
      setSlashIndex(0);
      handlePickQuickReply(qr);
    },
    [handlePickQuickReply],
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (slash !== null) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          setSlashIndex(moveHighlight(slashHighlight, e.key === "ArrowDown" ? 1 : -1, slashMatches.length));
          return;
        }
        if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
          // With the list open, Enter never sends "/…" to the customer:
          // it picks the highlighted reply, or waits for Esc.
          if (e.key === "Enter" || slashMatches.length > 0) e.preventDefault();
          const qr = slashMatches[slashHighlight];
          if (qr) pickSlash(qr);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setSlashClosed(true);
          return;
        }
      }
      if (e.key === "Escape" && replyTo && onClearReply) {
        e.preventDefault();
        onClearReply();
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    },
    [slash, slashHighlight, slashMatches, pickSlash, replyTo, onClearReply, handleSend]
  );

  // ⌘/ (Ctrl+/ on Windows) opens the shortcuts from anywhere in the inbox.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "/") {
        e.preventDefault();
        setShortcutsOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Upload a captured file to chat-media and stage it as a draft.
  const stageUpload = useCallback(
    async (kind: ComposerMediaKind, file: File) => {
      // Per-kind ceiling mirrors Meta's caps (image 5 MB, etc.) so we
      // reject before upload rather than orphaning an object that Meta
      // would then refuse at send.
      const max = MEDIA_MAX_BYTES_BY_KIND[kind];
      if (file.size > max) {
        toast.error(
          `File is ${(file.size / 1024 / 1024).toFixed(1)} MB — ${kind} limit is ${Math.round(
            max / 1024 / 1024,
          )} MB.`,
        );
        return;
      }
      setBusy(true);
      try {
        const { publicUrl, path } = await uploadAccountMedia(CHAT_MEDIA_BUCKET, file);
        // Replacing an existing draft? GC the previous object first.
        removeStaged(draftRef.current?.path);
        setDraft({ kind, mediaUrl: publicUrl, path, filename: file.name, caption: "" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Falha no envio do arquivo.");
      } finally {
        setBusy(false);
      }
    },
    [removeStaged],
  );

  const handlePicked = useCallback(
    (kind: "image" | "video" | "document", file: File | undefined) => {
      if (file) void stageUpload(kind, file);
    },
    [stageUpload],
  );

  // A file pasted in the box or dropped on the conversation (C2): the
  // same staging as the picker, with the kind read from the file.
  const attachFile = useCallback(
    (file: File) => {
      if (readOnly) return;
      if (sessionExpired) {
        toast.error("A janela de 24 horas fechou: agora só dá para enviar um modelo.");
        return;
      }
      if (draftRef.current || busy) {
        toast.error("Envie ou descarte o arquivo que já está anexado.");
        return;
      }
      const kind = kindForFile(file);
      if (!kind) {
        toast.error("Esse tipo de arquivo não vai pelo WhatsApp. Use foto (JPG, PNG), vídeo MP4 ou documento (PDF, Word, Excel).");
        return;
      }
      void stageUpload(kind, file);
    },
    [readOnly, sessionExpired, busy, stageUpload],
  );
  const attachRef = useRef(attachFile);
  useEffect(() => {
    attachRef.current = attachFile;
  });
  useEffect(() => {
    const onAttach = (e: Event) => {
      const file = (e as CustomEvent<{ file?: File }>).detail?.file;
      if (file) attachRef.current(file);
    };
    window.addEventListener(ATTACH_FILE_EVENT, onAttach);
    return () => window.removeEventListener(ATTACH_FILE_EVENT, onAttach);
  }, []);

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const file = Array.from(e.clipboardData?.files ?? [])[0];
      if (!file) return; // plain text: the textarea takes it
      e.preventDefault();
      attachFile(file);
    },
    [attachFile],
  );

  // An emoji at the caret (C2).
  const [emojiOpen, setEmojiOpen] = useState(false);
  const insertEmoji = useCallback(
    (emoji: string) => {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? text.length;
      const end = el?.selectionEnd ?? text.length;
      const next = text.slice(0, start) + emoji + text.slice(end);
      setText(next);
      setEmojiOpen(false);
      requestAnimationFrame(() => {
        const box = textareaRef.current;
        if (!box) return;
        box.focus();
        const at = start + emoji.length;
        box.setSelectionRange(at, at);
        adjustHeight();
      });
    },
    [text, adjustHeight],
  );

  // ---- Voice recording (client-side Ogg/Opus, no server transcode) ---

  // The encoded Ogg/Opus file from opus-recorder → upload as an audio
  // draft. WhatsApp renders Ogg/Opus as a playable voice note.
  // What a finished take is sent with: read when it arrives, not when
  // the recording started (the recorder keeps its first callback).
  const latestRef = useRef({ onSendMedia, onClearReply, replyToId: replyTo?.id });
  useEffect(() => {
    latestRef.current = { onSendMedia, onClearReply, replyToId: replyTo?.id };
  });

  const finalizeRecording = useCallback(
    async (bytes: Uint8Array) => {
      const sendNow = sendOnStopRef.current;
      sendOnStopRef.current = false;
      // Uint8Array is a valid BlobPart at runtime; the cast sidesteps the
      // lib.dom ArrayBufferLike-vs-ArrayBuffer generic mismatch.
      const file = new File([bytes as unknown as BlobPart], `voice-${Date.now()}.ogg`, {
        type: "audio/ogg",
      });
      if (file.size === 0) return; // cancelled / empty take
      if (file.size > MEDIA_MAX_BYTES_BY_KIND.audio) {
        toast.error("A gravação ficou longa demais (mais de 16 MB).");
        return;
      }
      setBusy(true);
      if (sendNow) setSendingVoice(true);
      try {
        const { publicUrl, path } = await uploadAccountMedia(CHAT_MEDIA_BUCKET, file);
        if (sendNow) {
          // Straight out as a voice note, like WhatsApp: no preview.
          const { onSendMedia: send, onClearReply: clear, replyToId } = latestRef.current;
          send({ kind: "audio", mediaUrl: publicUrl, path, replyToId });
          clear?.();
        } else {
          removeStaged(draftRef.current?.path);
          setDraft({ kind: "audio", mediaUrl: publicUrl, path, filename: file.name, caption: "" });
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Falha no envio do arquivo.");
      } finally {
        setBusy(false);
        setSendingVoice(false);
      }
    },
    [removeStaged],
  );
  const finalizeRef = useRef(finalizeRecording);
  useEffect(() => {
    finalizeRef.current = finalizeRecording;
  }, [finalizeRecording]);

  const startRecording = useCallback(async () => {
    if (inputsDisabled || busy || recording) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
      toast.error("Este navegador não permite gravar áudio.");
      return;
    }
    try {
      // Lazy-load the encoder (≈400 KB worker) only when the user records,
      // keeping it out of the main bundle.
      const { default: Recorder } = await import("opus-recorder");
      const recorder = new Recorder({
        encoderPath: OPUS_ENCODER_PATH,
        numberOfChannels: 1,
        encoderApplication: 2048, // VOIP — tuned for speech
        encoderSampleRate: 48000,
        streamPages: false, // one callback with the complete file on stop
      });
      cancelledRef.current = false;
      sendOnStopRef.current = false;
      recorder.ondataavailable = (bytes) => {
        if (cancelledRef.current) return;
        void finalizeRef.current(bytes);
      };
      recorderRef.current = recorder;
      await recorder.start();
      // A meter on the mic, beside the recording (not part of the file).
      let meter: AnalyserNode | null = null;
      try {
        meter = recorder.audioContext.createAnalyser();
        meter.fftSize = 1024;
        recorder.sourceNode?.connect(meter);
      } catch {
        meter = null;
      }
      setAnalyser(meter);
      setPaused(false);
      setRecording(true);
      setRecordSeconds(0);
      startTimer();
    } catch (err) {
      void recorderRef.current?.stop().catch(() => {});
      recorderRef.current = null;
      // Blocked once, the browser stops asking: say where to allow it.
      const blocked = err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError");
      toast.error(blocked ? t("micBlocked") : t("micUnavailable"), { duration: 8000 });
    }
  }, [inputsDisabled, busy, recording, startTimer, t]);

  // End the take: `send` sends it at once, otherwise it waits as a draft
  // with a player ("Parar e ouvir").
  const finishRecording = useCallback(
    (send: boolean) => {
      const recorder = recorderRef.current;
      sendOnStopRef.current = send;
      clearTimer();
      setRecording(false);
      setPaused(false);
      setAnalyser(null);
      void recorder
        ?.stop()
        .then(() => recorder.close())
        .catch(() => {});
    },
    [clearTimer],
  );

  const stopRecording = useCallback(() => finishRecording(false), [finishRecording]);
  const sendRecording = useCallback(() => finishRecording(true), [finishRecording]);

  const cancelRecording = useCallback(() => {
    cancelledRef.current = true;
    finishRecording(false);
  }, [finishRecording]);

  const togglePause = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    if (recorder.state === "paused") {
      recorder.resume();
      setPaused(false);
      startTimer();
    } else if (recorder.state === "recording") {
      void recorder.pause().catch(() => {});
      clearTimer();
      setPaused(true);
    }
  }, [clearTimer, startTimer]);

  // Esc throws the take away, as in WhatsApp.
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancelRecording();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [recording, cancelRecording]);

  // Auto-stop at the cap so a forgotten recording can't blow the
  // upload size limit.
  useEffect(() => {
    if (recording && recordSeconds >= MAX_RECORDING_SECONDS) {
      stopRecording();
    }
  }, [recording, recordSeconds, stopRecording]);

  // ---- Draft send / discard -----------------------------------------

  const sendDraft = useCallback(() => {
    if (!draft || busy) return;
    onSendMedia({
      kind: draft.kind,
      mediaUrl: draft.mediaUrl,
      path: draft.path,
      // Audio takes no caption (Meta rejects it). Everything else: the
      // trimmed caption, or undefined when blank.
      caption:
        draft.kind === "audio" ? undefined : draft.caption.trim() || undefined,
      filename: draft.kind === "document" ? draft.filename : undefined,
      replyToId: replyTo?.id,
    });
    // The object is now owned by the sent message — clear without GC.
    setDraft(null);
    onClearReply?.();
  }, [draft, busy, onSendMedia, replyTo?.id, onClearReply]);

  // Discard GCs the staged object — it was uploaded but never sent.
  const discardDraft = useCallback(() => {
    removeStaged(draft?.path);
    setDraft(null);
  }, [draft?.path, removeStaged]);

  const setCaption = useCallback((caption: string) => {
    setDraft((d) => (d ? { ...d, caption } : d));
  }, []);

  // ---- Render --------------------------------------------------------

  return (
    <div className="border-t border-border bg-card p-3">
      {replyTo && (
        <div className="mb-2">
          <ReplyQuote
            authorLabel={replyTo.authorLabel}
            preview={replyTo.preview}
            onDismiss={onClearReply}
          />
        </div>
      )}
      {sessionExpired && (
        <div className="mb-2 flex items-center justify-between rounded-lg bg-amber-500/10 px-3 py-2">
          <p className="text-xs text-amber-400">
            {t("sessionExpiredHint")}
          </p>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-amber-400 hover:text-amber-300"
            onClick={onOpenTemplates}
          >
            <LayoutTemplate className="mr-1 h-3 w-3" />
            {t("templates")}
          </Button>
        </div>
      )}
      {!readOnly && !noteMode ? <SempreIgualHint text={text} lastSent={lastSent} /> : null}

      {/* Hidden file inputs driven by the attach menu. */}
      <input
        ref={imageInputRef}
        type="file"
        accept={PICKER_ACCEPT.image}
        className="hidden"
        onChange={(e) => {
          handlePicked("image", e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        ref={videoInputRef}
        type="file"
        accept={PICKER_ACCEPT.video}
        className="hidden"
        onChange={(e) => {
          handlePicked("video", e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        ref={documentInputRef}
        type="file"
        accept={PICKER_ACCEPT.document}
        className="hidden"
        onChange={(e) => {
          handlePicked("document", e.target.files?.[0]);
          e.target.value = "";
        }}
      />

      {draft ? (
        <MediaDraftPreview
          draft={draft}
          busy={busy}
          readOnly={readOnly}
          onCaptionChange={setCaption}
          onDiscard={discardDraft}
          onSend={sendDraft}
          t={t}
        />
      ) : recording ? (
        // Recording bar — replaces the composer while the mic is live:
        // discard, the time and the voice's level, pause, listen first,
        // and send at once.
        <div className="flex items-center gap-1.5 rounded-xl border border-border bg-muted px-1.5 py-1.5">
          <button
            type="button"
            onClick={cancelRecording}
            title={t("discardRecording")}
            aria-label={t("discardRecording")}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-card hover:text-destructive"
          >
            <Trash2 className="h-4 w-4" />
          </button>
          <span
            className={cn("h-2.5 w-2.5 shrink-0 rounded-full bg-red-500", !paused && "animate-pulse")}
          />
          <span
            className="shrink-0 text-sm tabular-nums text-foreground"
            aria-label={t("recording", {
              current: formatDuration(recordSeconds),
              max: formatDuration(MAX_RECORDING_SECONDS),
            })}
            title={t("recordingMax", { max: formatDuration(MAX_RECORDING_SECONDS) })}
          >
            {formatDuration(recordSeconds)}
          </span>
          {paused ? (
            <span className="shrink-0 text-xs text-muted-foreground">{t("pausedLabel")}</span>
          ) : null}
          <VoiceLevel analyser={analyser} paused={paused} className="mx-1 flex-1" />
          <button
            type="button"
            onClick={togglePause}
            title={paused ? t("resumeRecording") : t("pauseRecording")}
            aria-label={paused ? t("resumeRecording") : t("pauseRecording")}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-card hover:text-foreground"
          >
            {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={stopRecording}
            title={t("stopAndListen")}
            aria-label={t("stopAndListen")}
            className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-card hover:text-foreground"
          >
            <Square className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t("stopAndListen")}</span>
          </button>
          <Button
            size="sm"
            onClick={sendRecording}
            className="h-9 w-9 shrink-0 bg-primary p-0 hover:bg-primary/90"
            title={t("sendVoice")}
            aria-label={t("sendVoice")}
          >
            <Send className="h-4 w-4" />
          </Button>
        </div>
      ) : sendingVoice ? (
        <div className="flex items-center gap-2 rounded-xl border border-border bg-muted px-4 py-2.5 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t("sendingVoice")}
        </div>
      ) : noteMode && onSaveNote ? (
        <NoteComposer
          onSave={onSaveNote}
          onExit={() => {
            setNoteMode(false);
            requestAnimationFrame(() => textareaRef.current?.focus());
          }}
        />
      ) : (
        <div className="relative flex items-end gap-2">
          {slash !== null && (
            <SlashQuickReplies
              query={slash}
              items={slashMatches}
              total={quickReplies.length}
              loading={quickRepliesLoading}
              highlight={slashHighlight}
              onHighlight={setSlashIndex}
              onPick={pickSlash}
            />
          )}
          {/* Attach menu — photo / video / document. Voice is the mic
              beside Send. */}
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={inputsDisabled || busy}
              title={
                readOnly
                  ? t("readOnlyTitle")
                  : inputsDisabled
                    ? undefined
                    : t("attachMedia")
              }
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md p-0 text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Paperclip className="h-4 w-4" />
              )}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="border-border bg-popover">
              <DropdownMenuItem onClick={() => imageInputRef.current?.click()}>
                <ImageIcon className="mr-2 h-4 w-4" />
                {t("photo")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => videoInputRef.current?.click()}>
                <Video className="mr-2 h-4 w-4" />
                {t("video")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => documentInputRef.current?.click()}>
                <FileText className="mr-2 h-4 w-4" />
                {t("document")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* + menu — interactive messages + quick replies. Gated on the
              24h window like free-form text (interactive requires it). */}
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={inputsDisabled}
              title={
                readOnly
                  ? t("readOnlyTitle")
                  : inputsDisabled
                    ? undefined
                    : t("moreActions")
              }
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md p-0 text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="border-border bg-popover">
              <DropdownMenuItem onClick={() => openInteractiveBuilder()}>
                <MessageSquareDashed className="mr-2 h-4 w-4" />
                {t("interactiveMessage")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setQuickReplyOpen(true)}>
                <Zap className="mr-2 h-4 w-4" />
                {t("quickReplies")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setScheduleOpen(true)}>
                <CalendarClock className="mr-2 h-4 w-4" />
                {t("scheduleSend")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <GatedButton
            variant="ghost"
            size="sm"
            canAct={!readOnly}
            gateReason="send messages"
            title={readOnly ? undefined : t("sendTemplate")}
            className="h-9 w-9 shrink-0 p-0 text-muted-foreground hover:text-foreground"
            onClick={onOpenTemplates}
          >
            <LayoutTemplate className="h-4 w-4" />
          </GatedButton>

          <GatedButton
            variant="ghost"
            size="sm"
            canAct={!readOnly}
            gateReason="send messages"
            disabled={drafting}
            title={readOnly ? undefined : t("draftWithAI")}
            className="h-9 w-9 shrink-0 p-0 text-muted-foreground hover:text-primary"
            onClick={handleDraft}
          >
            {drafting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
          </GatedButton>

          {/* Emojis — the phone's keyboard has its own, so desktop only. */}
          <Popover open={emojiOpen} onOpenChange={setEmojiOpen}>
            <PopoverTrigger
              disabled={inputsDisabled}
              title={inputsDisabled ? undefined : t("emoji")}
              aria-label={t("emoji")}
              className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-md p-0 text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 sm:inline-flex"
            >
              <Smile className="h-4 w-4" />
            </PopoverTrigger>
            <PopoverContent side="top" align="start" sideOffset={8} className="w-72 p-2">
              <div className="grid grid-cols-8 gap-0.5">
                {EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => insertEmoji(emoji)}
                    className="flex h-8 w-8 items-center justify-center rounded-md text-lg hover:bg-muted"
                    aria-label={emoji}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </PopoverContent>
          </Popover>

          {/* Nota interna — also when the 24h window is closed: it never
              goes to the customer. */}
          {onSaveNote ? (
            <GatedButton
              variant="ghost"
              size="sm"
              canAct={!readOnly}
              gateReason="send messages"
              title={readOnly ? undefined : t("internalNote")}
              aria-label={t("internalNote")}
              className="h-9 w-9 shrink-0 p-0 text-muted-foreground hover:text-amber-600"
              onClick={() => setNoteMode(true)}
            >
              <StickyNote className="h-4 w-4" />
            </GatedButton>
          ) : null}

          <div className="relative min-w-0 flex-1">
          {/* "Melhorar texto" / "Desfazer": floats over the box's top
              right corner once the person stops typing. */}
          {!readOnly && !sessionExpired && (rewriting || beforeRewrite !== null || (rewriteIdle && shouldOfferRewrite(text))) ? (
            <div className="motion-enter absolute bottom-full right-1.5 z-10 mb-1.5 flex items-center gap-1">
              {beforeRewrite !== null && !rewriting ? (
                <button
                  type="button"
                  onClick={undoRewrite}
                  className="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-background px-2.5 text-xs font-medium text-muted-foreground shadow-sm transition-colors hover:text-foreground"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                  {t("rewriteUndo")}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleRewrite()}
                  disabled={rewriting}
                  title={t("rewriteTitle")}
                  className="inline-flex h-7 items-center gap-1 rounded-full border border-primary/30 bg-background px-2.5 text-xs font-medium text-primary shadow-sm transition-colors hover:bg-primary/10 disabled:opacity-70"
                >
                  {rewriting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Wand2 className="h-3.5 w-3.5" />
                  )}
                  {rewriting ? t("rewriting") : t("rewrite")}
                </button>
              )}
            </div>
          ) : null}
          <textarea
            ref={textareaRef}
            data-composer
            value={text}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              readOnly
                ? t("readOnlyPlaceholder")
                : sessionExpired
                  ? t("sessionExpiredPlaceholder")
                  : t("typeMessagePlaceholder")
            }
            disabled={sessionExpired || readOnly}
            rows={1}
            // Textarea keeps its own inline title — the GatedButton
            // wrapping pattern doesn't apply to non-button inputs.
            // The placeholder text also surfaces the read-only state.
            title={readOnly ? t("readOnlyTitle") : undefined}
            className={cn(
              "block w-full resize-none rounded-xl border border-border bg-muted px-4 py-2.5 text-sm text-foreground placeholder-muted-foreground outline-none transition-colors focus:border-primary/50",
              (sessionExpired || readOnly) && "cursor-not-allowed opacity-50"
            )}
          />
          </div>

          {/* Empty box: the mic, as in WhatsApp Web. Typing brings Send back. */}
          {text.trim() ? (
            <GatedButton
              size="sm"
              canAct={!readOnly}
              gateReason="send messages"
              disabled={sessionExpired || sending}
              onClick={handleSend}
              title={readOnly ? undefined : t("send")}
              className="h-9 w-9 shrink-0 bg-primary p-0 hover:bg-primary/90 disabled:opacity-40"
            >
              <Send className="h-4 w-4" />
            </GatedButton>
          ) : (
            <GatedButton
              size="sm"
              canAct={!readOnly}
              gateReason="send messages"
              disabled={sessionExpired || busy}
              onClick={() => void startRecording()}
              title={readOnly || sessionExpired ? undefined : t("recordVoice")}
              aria-label={t("recordVoice")}
              className="h-9 w-9 shrink-0 bg-primary p-0 hover:bg-primary/90 disabled:opacity-40"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mic className="h-4 w-4" />}
            </GatedButton>
          )}
        </div>
      )}

      {/* Hint sits outside the flex row so its height doesn't push
          `items-end` buttons below the textarea. Indented to line up
          under the textarea left edge. */}
      {!draft && !recording && (
        <div className="mt-1 flex items-start justify-between gap-3">
          <p className="pl-[5.5rem] text-[10px] text-muted-foreground">
            {noteMode && onSaveNote ? t("internalNoteHint") : t("draftHint")}
          </p>
          <ConversationShortcuts open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
        </div>
      )}

      {/* Interactive-message builder dialog. */}
      <Dialog open={interactiveOpen} onOpenChange={setInteractiveOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("interactiveMessage")}</DialogTitle>
          </DialogHeader>
          <div className="max-h-[70vh] overflow-y-auto">
            <InteractiveBuilder
              value={interactivePayload}
              onChange={setInteractivePayload}
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={savingQuickReply}
              onClick={saveAsQuickReply}
            >
              {savingQuickReply ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" />
              ) : (
                <Zap className="mr-1 h-4 w-4" />
              )}
              {t("saveAsQuickReply")}
            </Button>
            <Button onClick={sendInteractive}>
              <Send className="mr-1 h-4 w-4" />
              {t("send")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Quick-reply picker. */}
      <QuickReplyPicker
        open={quickReplyOpen}
        onOpenChange={setQuickReplyOpen}
        onPick={handlePickQuickReply}
      />

      {scheduleOpen ? (
        <ScheduleMessageDialog
          conversationId={conversationId}
          initialText={text}
          onClose={() => setScheduleOpen(false)}
          onScheduled={() => {
            setText("");
            requestAnimationFrame(adjustHeight);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Staged-attachment preview with caption + send/discard. Declared at
 * module scope (not nested in MessageComposer) so React keeps it mounted
 * across the parent's re-renders — a nested component would remount the
 * caption input on every keystroke and drop focus.
 */
function MediaDraftPreview({
  draft,
  busy,
  readOnly,
  onCaptionChange,
  onDiscard,
  onSend,
  t,
}: {
  draft: MediaDraft;
  busy: boolean;
  readOnly: boolean;
  onCaptionChange: (caption: string) => void;
  onDiscard: () => void;
  onSend: () => void;
  t: ReturnType<typeof useTranslations>;
}) {
  return (
    <div className="rounded-xl border border-border bg-muted/40 p-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {draft.kind === "image" && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={draft.mediaUrl}
              alt={draft.filename}
              className="max-h-40 rounded-lg object-cover"
            />
          )}
          {draft.kind === "video" && (
            <video src={draft.mediaUrl} controls className="max-h-40 rounded-lg" />
          )}
          {draft.kind === "audio" && (
            <audio src={draft.mediaUrl} controls className="w-full" />
          )}
          {draft.kind === "document" && (
            <div className="flex items-center gap-2 text-sm text-foreground">
              <FileText className="h-5 w-5 shrink-0 text-muted-foreground" />
              <span className="truncate">{draft.filename}</span>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onDiscard}
          aria-label={t("removeAttachment")}
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-2 flex items-end gap-2">
        {draft.kind !== "audio" && (
          <input
            value={draft.caption}
            maxLength={MEDIA_CAPTION_MAX}
            onChange={(e) => onCaptionChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                onSend();
              }
            }}
            placeholder={t("addCaption")}
            className="flex-1 rounded-xl border border-border bg-muted px-4 py-2.5 text-sm text-foreground placeholder-muted-foreground outline-none transition-colors focus:border-primary/50"
          />
        )}
        <GatedButton
          size="sm"
          canAct={!readOnly}
          gateReason="send messages"
          disabled={busy}
          onClick={onSend}
          className={cn(
            "h-9 w-9 shrink-0 bg-primary p-0 hover:bg-primary/90 disabled:opacity-40",
            draft.kind === "audio" && "ml-auto",
          )}
        >
          <Send className="h-4 w-4" />
        </GatedButton>
      </div>
    </div>
  );
}
