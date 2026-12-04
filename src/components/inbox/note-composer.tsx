"use client";

import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Loader2, MessageSquare, StickyNote } from "lucide-react";

import { Button } from "@/components/ui/button";
import { initials, useMembers } from "@/hooks/use-atendimento";
import { useAuth } from "@/hooks/use-auth";
import { insertMention, matchMembers, mentionName, mentionQuery, mentionsIn } from "@/lib/inbox/notas";
import { moveHighlight } from "@/lib/inbox/slash";
import { cn } from "@/lib/utils";

/**
 * "Nota interna" (C2): text only the team sees, in the conversation
 * among the messages. "@" lists the colleagues; whoever is named gets a
 * notification. Enter saves, Shift+Enter breaks the line, Esc goes back
 * to writing to the customer.
 */
export function NoteComposer({
  onSave,
  onExit,
}: {
  /** True when saved — the box empties. */
  onSave: (text: string, mentions: string[]) => Promise<boolean>;
  onExit: () => void;
}) {
  const { user } = useAuth();
  const { members } = useMembers();
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [saving, setSaving] = useState(false);
  const [highlight, setHighlight] = useState(0);
  // Esc on the list closes it for this "@…" only.
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  const colleagues = useMemo(() => members.filter((m) => m.user_id !== user?.id), [members, user?.id]);
  const query = mentionQuery(text, caret);
  const matches = query && closedAt !== query.start ? matchMembers(colleagues, query.query).slice(0, 6) : [];
  const active = Math.min(highlight, Math.max(0, matches.length - 1));

  const grow = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  };

  const pick = (m: (typeof colleagues)[number]) => {
    if (!query) return;
    const next = insertMention(text, query.start, caret, mentionName(m));
    setText(next.text);
    setCaret(next.caret);
    setHighlight(0);
    requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
      grow();
    });
  };

  const save = async () => {
    const trimmed = text.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    const ok = await onSave(trimmed, mentionsIn(trimmed, colleagues));
    setSaving(false);
    if (ok) {
      setText("");
      setCaret(0);
      requestAnimationFrame(grow);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (matches.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setHighlight(moveHighlight(active, e.key === "ArrowDown" ? 1 : -1, matches.length));
        return;
      }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        e.preventDefault();
        const m = matches[active];
        if (m) pick(m);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (query) setClosedAt(query.start);
        return;
      }
    }
    if (e.key === "Escape") {
      e.preventDefault();
      onExit();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void save();
    }
  };

  const track = (el: HTMLTextAreaElement) => setCaret(el.selectionStart ?? el.value.length);

  return (
    <div className="relative flex items-end gap-2">
      {matches.length > 0 ? (
        <ul
          role="listbox"
          aria-label="Chamar alguém da equipe"
          className="absolute bottom-full left-11 z-20 mb-2 w-64 overflow-hidden rounded-lg border border-border bg-popover py-1 shadow-lg"
        >
          {matches.map((m, i) => (
            <li key={m.user_id} role="option" aria-selected={i === active}>
              <button
                type="button"
                onMouseDown={(e) => {
                  // Keep the caret in the box.
                  e.preventDefault();
                  pick(m);
                }}
                onMouseEnter={() => setHighlight(i)}
                className={cn(
                  "flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm",
                  i === active ? "bg-muted text-foreground" : "text-popover-foreground",
                )}
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[10px] font-semibold text-primary">
                  {initials(mentionName(m))}
                </span>
                <span className="min-w-0 flex-1 truncate">{mentionName(m)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <button
        type="button"
        onClick={onExit}
        title="Voltar a escrever para o cliente (Esc)"
        aria-label="Voltar a escrever para o cliente"
        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <MessageSquare className="h-4 w-4" />
      </button>

      <textarea
        ref={ref}
        value={text}
        autoFocus
        rows={1}
        onChange={(e) => {
          setText(e.target.value);
          track(e.target);
          setClosedAt(null);
          setHighlight(0);
          grow();
        }}
        onSelect={(e) => track(e.currentTarget)}
        onKeyDown={onKeyDown}
        placeholder="Nota interna: só a equipe vê. Use @ para chamar alguém"
        aria-label="Nota interna"
        className="flex-1 resize-none rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-950 placeholder:text-amber-800/60 outline-none focus:border-amber-400 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-50 dark:placeholder:text-amber-100/50"
      />

      <Button
        size="sm"
        disabled={!text.trim() || saving}
        onClick={() => void save()}
        title="Salvar nota (Enter)"
        className="h-9 shrink-0 gap-1.5 bg-amber-500 px-3 text-amber-950 hover:bg-amber-400"
      >
        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <StickyNote className="h-4 w-4" />}
        <span className="hidden sm:inline">Salvar nota</span>
      </Button>
    </div>
  );
}
