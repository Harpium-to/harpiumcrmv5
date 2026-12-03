"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import {
  CheckCircle2,
  ChevronRight,
  Copy,
  Loader2,
  MessageCircle,
  PartyPopper,
  Smartphone,
} from "lucide-react";
import { toast } from "sonner";

import { useAuth } from "@/hooks/use-auth";
import { useSetup } from "@/hooks/use-setup";
import { formatPhone } from "@/lib/quiz/engine";
import type { SetupFunnel, SetupStep } from "@/lib/setup/steps";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConnectLinkPanel } from "@/components/whatsapp/connect-link-panel";
import { UazapiQrPanel } from "@/components/settings/uazapi-qr-panel";
import { WhatsAppOfficialConnect } from "@/components/settings/whatsapp-connect";
import { PathChooser, type PathState } from "@/components/settings/whatsapp-path";

// ============================================================
// A step of the first-steps list, done in place (plan, Fase 3).
//
// The four things a new CRM cannot work without, without leaving the
// list: pairing WhatsApp, accepting the funnel, inviting the team and
// seeing the first message arrive. Each one is the screen that already
// does the job, cut down to the one thing the step asks for; the full
// screen stays a link away.
//
// A step is never ticked from here: the list reads the CRM again
// (`refresh`) and the CRM says. "Continuar" (`advance`) goes on to the
// next step that can be done here too.
// ============================================================

export function SetupStepPanel({ step }: { step: SetupStep }) {
  const { setup, saving, act, refresh, advance, setOpenStep } = useSetup();
  const done = step.status === "done";

  switch (step.id) {
    case "whatsapp":
      return <WhatsAppStep done={done} onChanged={refresh} onContinue={advance} />;
    case "funil":
      return (
        <FunnelStep
          funnel={setup?.funnel ?? null}
          done={done}
          busy={saving === "funil"}
          onAccept={() => act({ type: "confirm", step: "funil" })}
          onContinue={advance}
        />
      );
    case "equipe":
      return <TeamStep done={done} onChanged={refresh} onContinue={advance} />;
    case "teste":
      return (
        <TestStep
          done={done}
          onOpened={() => {
            setOpenStep(null);
            void refresh();
          }}
        />
      );
    default:
      return null;
  }
}

function Frame({ children }: { children: React.ReactNode }) {
  return <div className="space-y-4 rounded-2xl bg-foreground/[0.04] p-4 sm:p-5">{children}</div>;
}

/** The step is ticked: say so and offer the way on. */
function DoneRow({ label, onContinue }: { label: string; onContinue: () => void }) {
  const t = useTranslations("Setup");
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="flex items-center gap-2 text-sm font-medium text-foreground">
        <CheckCircle2 className="size-4 shrink-0 text-primary" aria-hidden />
        {label}
      </p>
      <Button size="sm" onClick={onContinue}>
        {t("continue")}
      </Button>
    </div>
  );
}

// ------------------------------------------------------------
// WhatsApp
// ------------------------------------------------------------

/**
 * Connecting WhatsApp: the choice between the two ways the first time,
 * then that way's connection — the QR code to scan, or Meta's popup
 * and, for a Facebook that someone else looks after, the connect link.
 */
export function WhatsAppStep({
  done,
  onChanged,
  onContinue,
}: {
  done: boolean;
  onChanged: () => void | Promise<void>;
  onContinue: () => void;
}) {
  const t = useTranslations("Setup.whatsappStep");
  const tPath = useTranslations("Settings.whatsappPath");
  const [state, setState] = useState<PathState | null>(null);
  const [failed, setFailed] = useState(false);
  const [choosing, setChoosing] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/whatsapp/path", { cache: "no-store" });
      if (!res.ok) throw new Error();
      setState((await res.json()) as PathState);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const changed = useCallback(async () => {
    await Promise.all([load(), onChanged()]);
  }, [load, onChanged]);

  const settingsLink = (
    <Link href="/settings?tab=whatsapp" className="font-medium text-primary hover:underline">
      {t("openSettings")}
    </Link>
  );

  if (failed) {
    return (
      <Frame>
        <p className="text-sm text-muted-foreground">
          {tPath("loadFailed")} {settingsLink}
        </p>
      </Frame>
    );
  }

  if (!state) {
    return (
      <Frame>
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 className="size-4 animate-spin" aria-hidden /> {t("loading")}
        </p>
      </Frame>
    );
  }

  // Before migration 061 there is one way only, the official one.
  const current = state.migrationReady ? state.effectivePath : "oficial";

  if (!current || choosing) {
    return (
      <Frame>
        <PathChooser
          state={state}
          onCancel={current ? () => setChoosing(false) : undefined}
          onChosen={async () => {
            setChoosing(false);
            await load();
          }}
        />
      </Frame>
    );
  }

  const n = state.naoOficial;
  return (
    <Frame>
      {done ? <DoneRow label={t("connected")} onContinue={onContinue} /> : null}

      {current === "oficial" ? (
        <WhatsAppOfficialConnect
          onChanged={changed}
          unavailable={
            <p className="text-sm text-muted-foreground">
              {t("manual")} {settingsLink}
            </p>
          }
        >
          {/* The link connects through the same popup, so it is only
              offered where the popup exists. */}
          {state.canChoose && !done ? (
            <details className="group rounded-xl border border-border px-4 py-3">
              <summary className="cursor-pointer list-none text-sm font-medium text-foreground marker:hidden">
                <span className="flex items-center gap-2">
                  <ChevronRight
                    className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
                    aria-hidden
                  />
                  {t("linkTitle")}
                </span>
              </summary>
              <div className="mt-3 space-y-3">
                <p className="text-sm leading-relaxed text-muted-foreground">{t("linkDesc")}</p>
                <ConnectLinkPanel endpoint="/api/whatsapp/connect-link" />
              </div>
            </details>
          ) : null}
        </WhatsAppOfficialConnect>
      ) : (
        <>
          <UazapiQrPanel
            canManage={state.canChoose}
            canConnect={state.hostedUnofficial || n.configured || n.manualServer}
            onChange={changed}
          />
          {!done ? (
            <p className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
              <Smartphone className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {t("qrHint")}
            </p>
          ) : null}
        </>
      )}

      {state.migrationReady && state.canChoose && !done ? (
        <p className="text-xs text-muted-foreground">
          {tPath("current")}:{" "}
          {current === "oficial" ? tPath("currentOficial") : tPath("currentNaoOficial")}.{" "}
          <button
            type="button"
            onClick={() => setChoosing(true)}
            className="font-medium text-primary hover:underline"
          >
            {tPath("change")}
          </button>
        </p>
      ) : null}
    </Frame>
  );
}

// ------------------------------------------------------------
// Funnel
// ------------------------------------------------------------

/** The funnel as it is, to accept or to go and change. */
export function FunnelStep({
  funnel,
  done,
  busy,
  onAccept,
  onContinue,
}: {
  funnel: SetupFunnel | null;
  done: boolean;
  busy: boolean;
  onAccept: () => void;
  onContinue: () => void;
}) {
  const t = useTranslations("Setup.funnelStep");

  return (
    <Frame>
      {funnel && funnel.stages.length > 0 ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">{t("lead", { name: funnel.name })}</p>
          <ol className="flex flex-wrap items-center gap-x-1 gap-y-1.5">
            {funnel.stages.map((stage, i) => (
              <li key={`${stage}-${i}`} className="flex items-center gap-1">
                {i > 0 ? (
                  <ChevronRight className="size-3.5 text-muted-foreground/60" aria-hidden />
                ) : null}
                <span className="rounded-full bg-foreground/8 px-2.5 py-1 text-xs font-medium text-foreground">
                  {stage}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t("noStages")}</p>
      )}

      {done ? (
        <DoneRow label={t("accepted")} onContinue={onContinue} />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy} onClick={onAccept}>
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            {t("accept")}
          </Button>
          <Link href="/pipelines" className={buttonVariants({ size: "sm", variant: "outline" })}>
            {t("adjust")}
          </Link>
        </div>
      )}
    </Frame>
  );
}

// ------------------------------------------------------------
// Team
// ------------------------------------------------------------

type InviteRole = "admin" | "agent" | "viewer";

const INVITE_ROLES: readonly InviteRole[] = ["agent", "admin", "viewer"];
/** The invite is good for a week, the app's default. */
const INVITE_DAYS = 7;
/** The server's cap (src/app/api/account/invitations/route.ts). */
const MAX_LABEL = 80;

const selectClass =
  "h-10 w-full rounded-lg border border-input bg-transparent px-3 text-base text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30";

/**
 * Inviting someone: choose what the person will be, get a link, send
 * it. The app invites by link (it has no e-mail service); the link is
 * shown once, so it stays on screen until the person says they are done.
 */
export function TeamStep({
  done,
  onChanged,
  onContinue,
}: {
  done: boolean;
  onChanged: () => void | Promise<void>;
  onContinue: () => void;
}) {
  const t = useTranslations("Setup.teamStep");
  const tInvite = useTranslations("Settings.invite");
  const tRoles = useTranslations("Settings.roles");
  const { account } = useAuth();
  const [role, setRole] = useState<InviteRole>("agent");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState<{ url: string; role: InviteRole; days: number } | null>(null);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/account/invitations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role,
          expiresInDays: INVITE_DAYS,
          label: label.trim().slice(0, MAX_LABEL) || undefined,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        url?: string;
        expiresInDays?: number;
        error?: string;
      } | null;
      if (!res.ok || !json?.url) throw new Error(json?.error ?? t("failed"));
      setInvite({ url: json.url, role, days: json.expiresInDays ?? INVITE_DAYS });
      // The step is ticked by the invite existing; the link stays here.
      void onChanged();
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t("failed"));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite.url);
      toast.success(tInvite("copied"));
    } catch {
      toast.error(tInvite("clipboardBlocked"));
    }
  }

  if (invite) {
    const message = tInvite("whatsappMessage", {
      accountName: account?.name ?? t("thisCrm"),
      expiresInDays: invite.days,
      url: invite.url,
    });
    return (
      <Frame>
        <p className="text-sm leading-relaxed text-foreground">
          {t("created", { role: tRoles(invite.role), days: invite.days })}
        </p>
        <div className="flex gap-2">
          <Input
            readOnly
            value={invite.url}
            aria-label={tInvite("inviteLink")}
            onFocus={(e) => e.currentTarget.select()}
            className="h-10 font-mono text-xs"
          />
          <Button type="button" onClick={copy} className="h-10 shrink-0">
            <Copy className="size-4" aria-hidden />
            {tInvite("copy")}
          </Button>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">{t("once")}</p>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={`https://wa.me/?text=${encodeURIComponent(message)}`}
            target="_blank"
            rel="noreferrer noopener"
            className={buttonVariants({ size: "sm", variant: "outline" })}
          >
            <MessageCircle className="size-4" aria-hidden />
            {tInvite("sendViaWhatsApp")}
          </a>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setInvite(null);
              setLabel("");
            }}
          >
            {t("another")}
          </Button>
          <Button type="button" size="sm" className="ml-auto" onClick={onContinue}>
            {t("finish")}
          </Button>
        </div>
      </Frame>
    );
  }

  return (
    <Frame>
      {done ? <DoneRow label={t("invited")} onContinue={onContinue} /> : null}
      <form onSubmit={create} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="setup-invite-role" className="block text-sm font-medium text-foreground">
              {t("role")}
            </label>
            <select
              id="setup-invite-role"
              value={role}
              onChange={(e) => setRole(e.target.value as InviteRole)}
              className={selectClass}
            >
              {INVITE_ROLES.map((r) => (
                <option key={r} value={r}>
                  {tRoles(r)}
                </option>
              ))}
            </select>
            <p className="text-xs leading-relaxed text-muted-foreground">{t(`roleHint.${role}`)}</p>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="setup-invite-label" className="block text-sm font-medium text-foreground">
              {t("who")} <span className="font-normal text-muted-foreground">{tInvite("optional")}</span>
            </label>
            <Input
              id="setup-invite-label"
              value={label}
              maxLength={MAX_LABEL}
              placeholder={t("whoPlaceholder")}
              onChange={(e) => setLabel(e.target.value)}
              className="h-10"
            />
            <p className="text-xs leading-relaxed text-muted-foreground">{t("whoHint")}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            {busy ? t("creating") : t("create")}
          </Button>
          <span className="text-xs text-muted-foreground">{t("byLink")}</span>
        </div>
      </form>
    </Frame>
  );
}

// ------------------------------------------------------------
// The first message
// ------------------------------------------------------------

interface TestWatch {
  arrived: boolean;
  conversationId: string | null;
  number: string | null;
}

/** How often the step asks whether the message arrived. */
const TEST_POLL_MS = 4_000;
/** After this long it stops asking by itself; a button starts it again. */
const TEST_WAIT_MS = 5 * 60 * 1000;

/** What the step is told while it waits. Null when it could not ask. */
async function fetchTestWatch(): Promise<TestWatch | null> {
  try {
    const res = await fetch("/api/setup/test", { cache: "no-store" });
    return res.ok ? ((await res.json()) as TestWatch) : null;
  } catch {
    // Offline for a moment: the next tick asks again.
    return null;
  }
}

/** "5563999990000" → "(63) 99999-0000"; a foreign number keeps its digits. */
export function testNumberLabel(number: string): string {
  const shown = formatPhone(number);
  return shown === number && /^\d+$/.test(number) ? `+${number}` : shown;
}

/**
 * The first message: ask for one from another phone and wait for it.
 * When it arrives, say so and open the conversation — the moment the
 * person sees the CRM working.
 */
export function TestStep({ done, onOpened }: { done: boolean; onOpened: () => void }) {
  const t = useTranslations("Setup.testStep");
  const [watch, setWatch] = useState<TestWatch | null>(null);
  const [officialNumber, setOfficialNumber] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(true);
  const startedAt = useRef(0);
  const askedOfficial = useRef(false);

  const arrived = done || watch?.arrived === true;

  // Asked when the step opens, and then every few seconds while it waits.
  useEffect(() => {
    if (arrived || !waiting) return;
    let alive = true;
    const ask = () =>
      void fetchTestWatch().then((next) => {
        if (alive && next) setWatch(next);
      });
    ask();
    startedAt.current = Date.now();
    const timer = window.setInterval(() => {
      if (Date.now() - startedAt.current > TEST_WAIT_MS) {
        setWaiting(false);
        return;
      }
      // A tab nobody is looking at does not need to keep asking.
      if (document.visibilityState === "visible") ask();
    }, TEST_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [arrived, waiting]);

  // Paired by QR code the CRM knows its number; the official one is
  // with Meta, asked once.
  useEffect(() => {
    if (!watch || watch.number || askedOfficial.current) return;
    askedOfficial.current = true;
    fetch("/api/whatsapp/config", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { phone_info?: { display_phone_number?: string } } | null) => {
        const shown = data?.phone_info?.display_phone_number;
        if (typeof shown === "string" && shown.trim()) setOfficialNumber(shown.trim());
      })
      .catch(() => {});
  }, [watch]);

  if (arrived) {
    const href = watch?.conversationId ? `/inbox?c=${watch.conversationId}` : "/inbox";
    return (
      <Frame>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center" aria-live="polite">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <PartyPopper className="size-5" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-base font-semibold text-foreground">{t("arrivedTitle")}</p>
            <p className="text-sm leading-relaxed text-muted-foreground">{t("arrivedBody")}</p>
          </div>
          <Link href={href} onClick={onOpened} className={buttonVariants({ size: "sm" })}>
            {watch?.conversationId ? t("openConversation") : t("openInbox")}
          </Link>
        </div>
      </Frame>
    );
  }

  const number = watch?.number ? testNumberLabel(watch.number) : officialNumber;

  return (
    <Frame>
      <ol className="space-y-2 text-sm leading-relaxed text-foreground">
        <li className="flex gap-2.5">
          <StepDot n={1} />
          <span>{t("grab")}</span>
        </li>
        <li className="flex gap-2.5">
          <StepDot n={2} />
          <span>
            {number
              ? t.rich("sendTo", {
                  number,
                  b: (chunks) => <strong className="font-semibold whitespace-nowrap">{chunks}</strong>,
                })
              : t("sendToYours")}
          </span>
        </li>
      </ol>

      <div aria-live="polite">
        {waiting ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden /> {t("waiting")}
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-muted-foreground">{t("notYet")}</p>
            <Button size="sm" variant="outline" onClick={() => setWaiting(true)}>
              {t("keepWaiting")}
            </Button>
          </div>
        )}
      </div>

      <p className="text-xs leading-relaxed text-muted-foreground">{t("ownPhone")}</p>
    </Frame>
  );
}

function StepDot({ n }: { n: number }) {
  return (
    <span
      aria-hidden
      className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground/10 text-xs font-medium tabular-nums text-foreground"
    >
      {n}
    </span>
  );
}
