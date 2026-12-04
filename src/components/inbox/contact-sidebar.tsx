"use client";

import { useState, useEffect, useCallback } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { cn } from "@/lib/utils";
import type { Contact, Deal, ContactNote, Tag } from "@/types";
import {
  Phone,
  Mail,
  Copy,
  Check,
  User,
  Tag as TagIcon,
  DollarSign,
  StickyNote,
  Plus,
  Pencil,
  X,
  ListChecks,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { useTranslations } from "next-intl";
import { useCan } from "@/hooks/use-can";
import { NewDealButton } from "@/components/inbox/new-deal-button";
import { SequencePanel } from "@/components/automations/sequence-menu";
import { ContactAppointments } from "@/components/agenda/contact-appointments";
import { ContactTasks } from "@/components/contacts/contact-tasks";
import { ContactFieldsSummary } from "@/components/contacts/contact-fields-summary";
import { ContactDetailView } from "@/components/contacts/contact-detail-view";
import { CONTACT_TAGS_EVENT } from "./contexto-card";
import { announceNotesChanged, NOTES_CHANGED_EVENT } from "@/lib/inbox/notas";
import { removeContactTag, TagPicker } from "./contact-tag-chips";

interface ContactSidebarProps {
  contact: Contact | null;
  /** The open thread — a deal created here links back to it. */
  conversationId?: string | null;
  /** After the contact was edited here (090): the inbox shows the new data. */
  onContactUpdated?: (contactId: string) => void;
}

export function ContactSidebar({
  contact,
  conversationId = null,
  onContactUpdated,
}: ContactSidebarProps) {
  const tSidebar = useTranslations("Inbox.sidebar");
  const tThread = useTranslations("Inbox.messageThread");

  const { accountId } = useAuth();
  const canCreateDeals = useCan("send-messages");
  const [copied, setCopied] = useState(false);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [notes, setNotes] = useState<ContactNote[]>([]);
  const [tags, setTags] = useState<(Tag & { contact_tag_id: string })[]>([]);
  const [newNote, setNewNote] = useState("");
  const [addingNote, setAddingNote] = useState(false);
  // "Editar" (090): the same contact sheet as the Contatos screen.
  const [editing, setEditing] = useState(false);

  const fetchContactData = useCallback(async () => {
    if (!contact) return;

    const supabase = createClient();

    // Fetch deals, notes, and tags in parallel
    const [dealsRes, notesRes, tagsRes] = await Promise.all([
      supabase
        .from("deals")
        .select("*, stage:pipeline_stages(*)")
        .eq("contact_id", contact.id)
        .order("created_at", { ascending: false }),
      supabase
        .from("contact_notes")
        .select("*")
        .eq("contact_id", contact.id)
        .order("created_at", { ascending: false }),
      supabase
        .from("contact_tags")
        .select("id, tag_id, tags(*)")
        .eq("contact_id", contact.id),
    ]);

    if (dealsRes.data) setDeals(dealsRes.data);
    if (notesRes.data) setNotes(notesRes.data);
    if (tagsRes.data) {
      const mapped = tagsRes.data
        .filter((ct: Record<string, unknown>) => ct.tags)
        .map((ct: Record<string, unknown>) => ({
          ...(ct.tags as Tag),
          contact_tag_id: ct.id as string,
        }));
      setTags(mapped);
    }
  }, [contact]);

  // Load on contact change. setContactData/setTags run inside async
  // Supabase callbacks, not synchronously in the effect body.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchContactData();
  }, [fetchContactData]);

  // Tags put on or taken off at the top of the conversation, or from the
  // Contexto's suggestion (090).
  useEffect(() => {
    const id = contact?.id;
    if (!id) return;
    const onChange = (e: Event) => {
      if ((e as CustomEvent<{ contactId?: string }>).detail?.contactId === id) void fetchContactData();
    };
    window.addEventListener(CONTACT_TAGS_EVENT, onChange);
    // A note saved from the conversation's box (C2).
    window.addEventListener(NOTES_CHANGED_EVENT, onChange);
    return () => {
      window.removeEventListener(CONTACT_TAGS_EVENT, onChange);
      window.removeEventListener(NOTES_CHANGED_EVENT, onChange);
    };
  }, [contact?.id, fetchContactData]);

  const handleCopyPhone = useCallback(async () => {
    if (!contact?.phone) return;
    await navigator.clipboard.writeText(contact.phone);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    // Dep is the whole `contact` object (not `contact?.phone`) so the
    // React Compiler's inference agrees with the manual dep list —
    // fixes the `preserve-manual-memoization` lint error.
  }, [contact]);

  const handleAddNote = useCallback(async () => {
    if (!contact || !newNote.trim()) return;
    if (!accountId) return;
    setAddingNote(true);

    const supabase = createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const user = session?.user;

    const { data, error } = await supabase
      .from("contact_notes")
      .insert({
        contact_id: contact.id,
        account_id: accountId,
        user_id: user?.id,
        note_text: newNote.trim(),
      })
      .select()
      .single();

    if (!error && data) {
      setNotes((prev) => [data, ...prev]);
      setNewNote("");
      announceNotesChanged(contact.id);
    }
    setAddingNote(false);
  }, [contact, newNote, accountId]);

  if (!contact) {
    return (
      <div className="flex h-full w-70 items-center justify-center border-l border-border bg-card">
        <p className="text-sm text-muted-foreground">{tThread("selectConversation")}</p>
      </div>
    );
  }

  const canEditContact = canCreateDeals;
  const displayName = contact.name || contact.phone;
  const initials = displayName.charAt(0).toUpperCase();

  return (
    <div className="flex h-full w-70 flex-col border-l border-border bg-card">
      <ScrollArea className="flex-1">
        <div className="p-4">
          {/* Contact Info */}
          <div className="flex flex-col items-center text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted text-lg font-semibold text-foreground">
              {contact.avatar_url ? (
                <img
                  src={contact.avatar_url}
                  alt={displayName}
                  className="h-16 w-16 rounded-full object-cover"
                />
              ) : (
                initials
              )}
            </div>
            <h3 className="mt-3 flex items-center gap-1 text-sm font-semibold text-foreground">
              {displayName}
              {canEditContact ? (
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label="Editar contato"
                  title="Editar nome, telefone, e-mail, empresa, campos e etiquetas"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </h3>
            {contact.company && (
              <p className="text-xs text-muted-foreground">{contact.company}</p>
            )}
          </div>

          {/* Phone */}
          <div className="mt-4 space-y-2">
            <button
              onClick={handleCopyPhone}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted"
            >
              <Phone className="h-4 w-4 text-muted-foreground" />
              <span className="flex-1 text-left">{contact.phone}</span>
              {copied ? (
                <Check className="h-3 w-3 text-primary" />
              ) : (
                <Copy className="h-3 w-3 text-muted-foreground" />
              )}
            </button>

            {contact.email && (
              <div className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground">
                <Mail className="h-4 w-4 text-muted-foreground" />
                <span className="truncate">{contact.email}</span>
              </div>
            )}
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Agenda (067): their appointments, and booking from the
              conversation. Renders nothing — rule included — in a CRM
              that has no agenda. */}
          <ContactAppointments
            contact={{ id: contact.id, name: contact.name ?? null, phone: contact.phone ?? null }}
            divider
          />

          {/* Tasks (C1): this contact's to-dos; one added here is tied
              to the open conversation. */}
          <div className="mb-4 border-b border-border pb-4">
            <div className="mb-2 flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <ListChecks className="h-3 w-3" />
              Tarefas
            </div>
            <ContactTasks
              key={contact.id}
              contactId={contact.id}
              contact={{ name: contact.name ?? null, phone: contact.phone ?? null }}
              conversationId={conversationId}
            />
          </div>

          {/* Tags: put on (search or create) and taken off here too, like
              the chips at the top of the conversation. */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <TagIcon className="h-3 w-3" />
              {tSidebar("tags")}
              {canEditContact ? (
                <span className="ml-auto">
                  <TagPicker
                    contactId={contact.id}
                    onContact={new Set(tags.map((tag) => tag.id))}
                    label={tSidebar("addTag")}
                    align="end"
                  />
                </span>
              ) : null}
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {tags.length === 0 ? (
                <p className="px-1 text-xs text-muted-foreground">{tSidebar("noTags")}</p>
              ) : (
                tags.map((tag) => (
                  <span
                    key={tag.contact_tag_id}
                    className="inline-flex items-center gap-0.5 rounded-full py-0.5 pl-2 pr-2 text-[10px] font-medium data-[editable=true]:pr-1"
                    data-editable={canEditContact}
                    style={{
                      backgroundColor: `${tag.color}20`,
                      color: tag.color,
                    }}
                  >
                    {tag.name}
                    {canEditContact ? (
                      <button
                        type="button"
                        onClick={() => void removeContactTag(contact.id, tag.contact_tag_id)}
                        className="rounded-full p-0.5 opacity-60 hover:opacity-100"
                        aria-label={tSidebar("removeTag", { name: tag.name })}
                        title={tSidebar("removeTagTitle")}
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    ) : null}
                  </span>
                ))
              )}
            </div>
          </div>

          {/* Custom fields: what a lead answered and what the team typed. */}
          <ContactFieldsSummary contactId={contact.id} className="mt-4 border-t border-border pt-4" />

          {/* Sequences (A2.6): start one here, "Parar" while it runs. */}
          <SequencePanel contactId={contact.id} canAct={canCreateDeals} className="mt-4 border-t border-border pt-4" />

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Active Deals */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <DollarSign className="h-3 w-3" />
              {tSidebar("deals")}
              {canCreateDeals && contact && (
                <NewDealButton
                  contact={contact}
                  conversationId={conversationId}
                  openDeals={deals.filter((d) => (d.status ?? "open") === "open")}
                  onCreated={fetchContactData}
                />
              )}
            </div>
            <div className="mt-2 space-y-2">
              {deals.length === 0 ? (
                <p className="px-1 text-xs text-muted-foreground">{tSidebar("noDeals")}</p>
              ) : (
                deals.map((deal) => (
                  <div
                    key={deal.id}
                    className="rounded-lg bg-muted px-3 py-2"
                  >
                    <p className="text-sm font-medium text-foreground">
                      {deal.title}
                    </p>
                    <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
                      <span>
                        {deal.currency ?? "$"}
                        {deal.value.toLocaleString()}
                      </span>
                      {deal.stage && (
                        <span
                          className="rounded-full px-1.5 py-0.5 text-[10px]"
                          style={{
                            backgroundColor: `${deal.stage.color}20`,
                            color: deal.stage.color,
                          }}
                        >
                          {deal.stage.name}
                        </span>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Notes */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <StickyNote className="h-3 w-3" />
              {tSidebar("notes")}
            </div>
            <div className="mt-2">
              <div className="flex gap-2">
                <textarea
                  value={newNote}
                  onChange={(e) => setNewNote(e.target.value)}
                  placeholder={tSidebar("addNotePlaceholder")}
                  rows={2}
                  className="flex-1 resize-none rounded-lg border border-border bg-muted px-3 py-2 text-xs text-foreground placeholder-muted-foreground outline-none focus:border-primary/50"
                />
                <Button
                  size="sm"
                  className="h-auto bg-primary px-2 hover:bg-primary/90"
                  onClick={handleAddNote}
                  disabled={!newNote.trim() || addingNote}
                >
                  <Plus className="h-3 w-3" />
                </Button>
              </div>

              <div className="mt-2 space-y-2">
                {notes.map((note) => (
                  <div
                    key={note.id}
                    className="rounded-lg bg-muted px-3 py-2"
                  >
                    <p className="whitespace-pre-wrap text-xs text-muted-foreground">
                      {note.note_text}
                    </p>
                    <p className="mt-1 text-[10px] text-muted-foreground">
                      {format(new Date(note.created_at), "d MMM yyyy, HH:mm", { locale: ptBR })}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </ScrollArea>
      <ContactDetailView
        open={editing}
        onOpenChange={(next) => {
          setEditing(next);
          // Tags toggled in the sheet: the chips at the top catch up.
          if (!next) {
            window.dispatchEvent(new CustomEvent(CONTACT_TAGS_EVENT, { detail: { contactId: contact.id } }));
          }
        }}
        contactId={editing ? contact.id : null}
        onUpdated={() => {
          void fetchContactData();
          onContactUpdated?.(contact.id);
          window.dispatchEvent(new CustomEvent(CONTACT_TAGS_EVENT, { detail: { contactId: contact.id } }));
        }}
      />
    </div>
  );
}
