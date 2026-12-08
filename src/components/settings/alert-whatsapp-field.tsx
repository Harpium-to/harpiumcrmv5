"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Clock, Loader2, MessageCircle, Send, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/use-auth";
import type { AlertTemplateState } from "@/lib/atendimento/aviso-modelo";
import {
  formatAlertPhone,
  normalizeAlertPhone,
  type AlertNumber,
} from "@/lib/atendimento/telefone-aviso";

// ============================================================
// "WhatsApp para avisos" (098): the number the CRM's own WhatsApp
// sends this person's notices to, with "Enviar teste". Only a tested
// number gets notices. Used in Configurações › Avisos (yourself) and,
// for an admin, in Membros da equipe (anyone in the team).
// ============================================================

export interface AlertWhatsappState {
  available: boolean;
  provider?: "meta" | "uazapi" | "evolution" | null;
  template?: AlertTemplateState;
  numbers?: AlertNumber[];
}

/** GET /api/account/alert-whatsapp, or null when it failed. */
export async function fetchAlertWhatsapp(): Promise<AlertWhatsappState | null> {
  try {
    const res = await fetch("/api/account/alert-whatsapp", { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as AlertWhatsappState;
  } catch {
    return null;
  }
}

export function AlertWhatsappField({
  userId,
  onChanged,
}: {
  /** Whose number; the signed-in person when absent. */
  userId?: string;
  onChanged?: () => void;
}) {
  const t = useTranslations("AlertWhatsapp");
  const { user } = useAuth();
  const target = userId ?? user?.id ?? null;
  const self = !userId || userId === user?.id;

  const [state, setState] = useState<AlertWhatsappState | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const saved = useMemo(
    () => state?.numbers?.find((n) => n.user_id === target) ?? null,
    [state, target],
  );

  const load = useCallback(async () => {
    const next = await fetchAlertWhatsapp();
    setState(next);
    setLoaded(true);
    return next;
  }, []);

  useEffect(() => {
    void load().then((next) => {
      const mine = next?.numbers?.find((n) => n.user_id === target);
      setDraft(formatAlertPhone(mine?.phone));
    });
  }, [load, target]);

  const typed = normalizeAlertPhone(draft);
  const dirty = (typed ?? "") !== (saved?.phone ?? "") && !(draft.trim() === "" && !saved);
  const invalid = draft.trim() !== "" && !typed;

  async function save(phone: string | null) {
    setSaving(true);
    try {
      const res = await fetch("/api/account/alert-whatsapp", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: userId ?? null, phone }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; warning?: string | null };
      if (!res.ok) {
        toast.error(json.error || t("saveFailed"));
        return;
      }
      if (json.warning) toast.warning(json.warning);
      else toast.success(phone ? t("saved") : t("removed"));
      const next = await load();
      setDraft(formatAlertPhone(next?.numbers?.find((n) => n.user_id === target)?.phone));
      onChanged?.();
    } catch {
      toast.error(t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function sendTest() {
    setTesting(true);
    try {
      const res = await fetch("/api/account/alert-whatsapp/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: userId ?? null }),
      });
      const json = (await res.json().catch(() => ({}))) as { sent?: boolean; error?: string };
      if (res.ok && json.sent) toast.success(t("testSent"));
      else toast.error(json.error || t("testFailed"));
      await load();
      onChanged?.();
    } catch {
      toast.error(t("testFailed"));
    } finally {
      setTesting(false);
    }
  }

  if (!loaded) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-border p-3 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        {t("loading")}
      </div>
    );
  }

  if (!state?.available) {
    return (
      <div className="rounded-md border border-border p-3 text-xs text-muted-foreground">
        {state ? t("unavailable") : t("loadFailed")}
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      <div className="flex items-start gap-2">
        <MessageCircle className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div>
          <p className="text-sm font-medium text-foreground">{t("title")}</p>
          <p className="text-xs text-muted-foreground">{self ? t("hintSelf") : t("hintOther")}</p>
        </div>
      </div>

      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!invalid && dirty) void save(typed);
        }}
      >
        <Input
          type="tel"
          inputMode="tel"
          autoComplete={self ? "tel" : "off"}
          aria-label={t("title")}
          aria-invalid={invalid || undefined}
          placeholder={t("placeholder")}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="sm:max-w-xs"
        />
        <div className="flex gap-2">
          <Button type="submit" disabled={saving || invalid || !dirty}>
            {saving ? <Loader2 className="size-4 animate-spin" /> : null}
            {t("save")}
          </Button>
          {saved ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("remove")}
              disabled={saving}
              onClick={() => void save(null)}
            >
              <X className="size-4" />
            </Button>
          ) : null}
        </div>
      </form>
      {invalid ? <p className="text-xs text-destructive">{t("invalid")}</p> : null}

      {saved ? (
        <div className="flex flex-wrap items-center gap-3">
          {saved.verified_at ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="size-3.5" />
              {t("tested", { date: new Date(saved.verified_at).toLocaleDateString("pt-BR") })}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400">
              <Clock className="size-3.5" />
              {t("untested")}
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={testing || dirty || !state.provider}
            onClick={() => void sendTest()}
          >
            {testing ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
            {t("test")}
          </Button>
        </div>
      ) : null}

      <ChannelNote provider={state.provider ?? null} template={state.template} />
    </div>
  );
}

function ChannelNote({
  provider,
  template,
}: {
  provider: AlertWhatsappState["provider"] | null;
  template?: AlertTemplateState;
}) {
  const t = useTranslations("AlertWhatsapp");
  if (!provider) return <p className="text-xs text-muted-foreground">{t("notConnected")}</p>;
  if (provider !== "meta" || !template) {
    return <p className="text-xs text-muted-foreground">{t("viaText")}</p>;
  }
  const status = template.status;
  const line =
    status === "APPROVED"
      ? t("templateApproved")
      : status === "missing" || status === "DRAFT"
        ? t("templateMissing")
        : status === "REJECTED"
          ? t("templateRejected", {
              reason: "rejectionReason" in template && template.rejectionReason ? template.rejectionReason : "—",
            })
          : status === "PAUSED" || status === "DISABLED"
            ? t("templatePaused")
            : t("templatePending");
  // Only worth saying while it still sends (or is about to).
  const marketing =
    (status === "APPROVED" || status === "PENDING") &&
    "category" in template &&
    template.category === "Marketing";
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">{line}</p>
      {marketing ? <p className="text-xs text-amber-600 dark:text-amber-400">{t("templateMarketing")}</p> : null}
    </div>
  );
}
