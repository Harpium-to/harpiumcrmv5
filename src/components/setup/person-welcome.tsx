"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Camera, GitBranch, Inbox, Loader2, Magnet, Puzzle } from "lucide-react";
import { toast } from "sonner";

import {
  cleanPersonName,
  PERSON_WELCOME_PLACES,
  PERSON_WELCOME_STEPS,
  personWelcomeExit,
  type PersonWelcomeData,
  type PersonWelcomePlace,
} from "@/lib/setup/person";
import { avatarProblem, saveNameAndPhoto } from "@/lib/storage/avatars";
import { createClient } from "@/lib/supabase/client";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

import { SetupProgress } from "./setup-steps";
import { WelcomeMain, WelcomeShell } from "./welcome-shell";

// ============================================================
// /boas-vindas/equipe — each person's welcome (plan, Fase 4).
//
// For whoever comes in as an attendant or a viewer, once: three short
// screens — your name and photo, "Receber conversas", and where each
// thing is — and then straight to the Caixa de entrada. The plan's test
// for this phase: a new attendant knows where to answer a conversation
// without asking anybody.
//
// "Pular" is always at the top. Finishing or skipping both write down
// that it was seen, so it never opens by itself again; Ajuda brings it
// back on purpose.
// ============================================================

type Phase =
  | { kind: "loading" }
  | { kind: "error"; message: string; retry: boolean }
  | { kind: "ready"; person: PersonWelcomeData };

const PLACE_ICON: Record<PersonWelcomePlace, typeof Inbox> = {
  inbox: Inbox,
  leads: Magnet,
  funnel: GitBranch,
};

/** Fetches what the screens start from. Module-level: no state is set here. */
async function fetchPerson(): Promise<
  { status: number; person?: PersonWelcomeData; available?: boolean; error?: string } | null
> {
  try {
    const res = await fetch("/api/setup/person", { cache: "no-store" });
    const json = (await res.json().catch(() => null)) as {
      available?: boolean;
      person?: PersonWelcomeData;
      error?: string;
    } | null;
    return { status: res.status, ...json };
  } catch {
    return null;
  }
}

export function PersonWelcome() {
  const t = useTranslations("Welcome.person");
  const tw = useTranslations("Welcome");
  const router = useRouter();

  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState<"next" | "leave" | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  // Screen 1: what is being typed and picked, saved on "Continuar".
  const [name, setName] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // Screen 2: the switch is saved the moment it is flipped.
  const [receives, setReceives] = useState<boolean | null>(null);
  const [switching, setSwitching] = useState(false);

  const load = useCallback(() => {
    setPhase({ kind: "loading" });
    void fetchPerson().then((res) => {
      if (!res) {
        setPhase({ kind: "error", message: tw("loadError"), retry: true });
        return;
      }
      if (res.status === 401) {
        router.replace("/login");
        return;
      }
      if (res.status >= 400) {
        setPhase({ kind: "error", message: res.error ?? tw("loadError"), retry: false });
        return;
      }
      if (!res.available || !res.person) {
        // No welcome for this person here (085 not applied, or the agency).
        router.replace("/dashboard");
        return;
      }
      setName(res.person.name);
      setReceives(res.person.receives);
      setIndex(0);
      setPhase({ kind: "ready", person: res.person });
    });
  }, [router, tw]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  // Each screen is a new page: back to the top, and announced.
  useEffect(() => {
    window.scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, [index, phase.kind]);

  /** Seen: finished, or skipped. Then out, to where the work is. */
  const leave = useCallback(
    async (person: PersonWelcomeData) => {
      setBusy("leave");
      try {
        const res = await fetch("/api/setup/person", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "seen" }),
        });
        if (!res.ok) {
          const json = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(json?.error ?? tw("saveError"));
        }
        router.replace(personWelcomeExit(person.role));
      } catch (err) {
        // Stay: leaving without this saved would only bring them back.
        toast.error(err instanceof Error && err.message ? err.message : tw("saveError"));
        setBusy(null);
      }
    },
    [router, tw],
  );

  if (phase.kind === "loading") {
    return (
      <WelcomeShell>
        <div className="flex flex-1 items-center justify-center" role="status">
          <Loader2 className="size-6 animate-spin text-muted-foreground" aria-hidden />
          <span className="sr-only">{tw("loading")}</span>
        </div>
      </WelcomeShell>
    );
  }

  if (phase.kind === "error") {
    return (
      <WelcomeShell>
        <WelcomeMain>
          <p className="text-base leading-relaxed text-foreground">{phase.message}</p>
          <div className="mt-6 flex flex-wrap gap-3">
            {phase.retry ? <Button onClick={load}>{tw("retry")}</Button> : null}
            <Link
              href="/dashboard"
              className={buttonVariants({ variant: phase.retry ? "outline" : "default" })}
            >
              {tw("goPanel")}
            </Link>
          </div>
        </WelcomeMain>
      </WelcomeShell>
    );
  }

  const person = phase.person;
  const step = PERSON_WELCOME_STEPS[index];
  const total = PERSON_WELCOME_STEPS.length;
  const last = index === total - 1;
  const viewer = person.receives === null;

  const pickPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const why = avatarProblem(file);
    if (why) {
      setProblem(why === "type" ? "you.photoType" : "you.photoSize");
      return;
    }
    if (preview) URL.revokeObjectURL(preview);
    setPhoto(file);
    setPreview(URL.createObjectURL(file));
    setProblem(null);
  };

  const flip = async (on: boolean) => {
    if (person.readOnly) return;
    setReceives(on);
    setSwitching(true);
    const { error } = await createClient().rpc("set_receives_conversations", {
      p_user_id: person.userId,
      p_on: on,
    });
    setSwitching(false);
    if (error) {
      setReceives(!on);
      toast.error(error.message || tw("saveError"));
    }
  };

  /** "Continuar": the first screen saves the name and photo first. */
  const next = async () => {
    if (step === "you") {
      const clean = cleanPersonName(name);
      if (!clean) {
        setProblem("you.nameRequired");
        return;
      }
      if (clean !== person.name || photo) {
        setBusy("next");
        try {
          const avatarUrl = await saveNameAndPhoto(createClient(), {
            userId: person.userId,
            name: clean,
            photo,
            currentAvatarUrl: person.avatarUrl,
          });
          setPhase({ kind: "ready", person: { ...person, name: clean, avatarUrl } });
          setPhoto(null);
        } catch (err) {
          toast.error(err instanceof Error && err.message ? err.message : tw("saveError"));
          setBusy(null);
          return;
        }
        setBusy(null);
      }
    }
    setProblem(null);
    if (last) void leave(person);
    else setIndex(index + 1);
  };

  const picture = preview ?? person.avatarUrl;
  const initial = (name || person.name || "?").trim().charAt(0).toUpperCase() || "?";

  return (
    <WelcomeShell
      action={
        <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void leave(person)}>
          {person.status === "open" ? t("skip") : tw("close")}
        </Button>
      }
    >
      <div className="mx-auto w-full max-w-xl px-5">
        <SetupProgress done={index} total={total} />
      </div>
      <WelcomeMain>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (busy === null) void next();
          }}
        >
          <p className="text-sm font-medium text-muted-foreground tabular-nums">
            {t("progress", { step: index + 1, total })}
          </p>
          <h1
            ref={heading}
            tabIndex={-1}
            className="mt-1 text-2xl font-semibold tracking-tight text-foreground outline-none sm:text-3xl"
          >
            {step === "you" ? t("you.title", { crm: person.crm }) : t(`${step}.title`)}
          </h1>
          <p className="mt-2 text-base leading-relaxed text-muted-foreground">
            {step === "receive" && viewer ? t("receive.leadViewer") : t(`${step}.lead`)}
          </p>

          <div className="mt-6">
            {step === "you" ? (
              <PersonYouStep
                name={name}
                picture={picture}
                initial={initial}
                disabled={busy !== null}
                onName={(value) => {
                  setName(value);
                  setProblem(null);
                }}
                onPick={pickPhoto}
              />
            ) : null}
            {step === "receive" ? (
              <PersonReceiveStep
                viewer={viewer}
                receives={receives}
                switching={switching}
                readOnly={person.readOnly}
                onFlip={(on) => void flip(on)}
              />
            ) : null}
            {step === "places" ? <PersonPlacesStep viewer={viewer} /> : null}
          </div>

          {problem ? (
            <p role="alert" className="mt-4 text-sm font-medium text-destructive">
              {t(problem)}
            </p>
          ) : null}

          <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
            <Button
              type="button"
              variant="ghost"
              disabled={index === 0 || busy !== null}
              onClick={() => {
                setProblem(null);
                setIndex(index - 1);
              }}
              className={index === 0 ? "invisible" : undefined}
            >
              {tw("back")}
            </Button>
            <Button type="submit" size="lg" disabled={busy !== null || switching}>
              {busy === "next" || busy === "leave" ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : null}
              {last ? t(viewer ? "finishViewer" : "finish") : tw("next")}
            </Button>
          </div>
        </form>
      </WelcomeMain>
    </WelcomeShell>
  );
}

// ------------------------------------------------------------
// The three screens. Plain components (no fetching), so the screen
// tests can render each one as a person would see it.
// ------------------------------------------------------------

/** 1 — Your name and photo. */
export function PersonYouStep({
  name,
  picture,
  initial,
  disabled,
  onName,
  onPick,
}: {
  name: string;
  picture: string | null;
  initial: string;
  disabled: boolean;
  onName: (value: string) => void;
  onPick: (e: React.ChangeEvent<HTMLInputElement>) => void;
}) {
  const t = useTranslations("Welcome.person");
  const fileInput = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-4">
        <Avatar className="size-16">
          {picture ? <AvatarImage src={picture} alt="" /> : null}
          <AvatarFallback className="text-lg">{initial}</AvatarFallback>
        </Avatar>
        <div>
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={onPick}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => fileInput.current?.click()}
          >
            <Camera className="size-4" aria-hidden />
            {picture ? t("you.changePhoto") : t("you.addPhoto")}
          </Button>
          <p className="mt-1.5 text-xs text-muted-foreground">{t("you.photoHint")}</p>
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="person-name">{t("you.nameLabel")}</Label>
        <Input
          id="person-name"
          value={name}
          maxLength={80}
          autoComplete="name"
          onChange={(e) => onName(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">{t("you.nameHint")}</p>
      </div>
    </div>
  );
}

/** 2 — "Receber conversas"; for a viewer, what their access means. */
export function PersonReceiveStep({
  viewer,
  receives,
  switching,
  readOnly,
  onFlip,
}: {
  viewer: boolean;
  receives: boolean | null;
  switching: boolean;
  readOnly: boolean;
  onFlip: (on: boolean) => void;
}) {
  const t = useTranslations("Welcome.person");
  if (viewer) {
    return (
      <ul className="space-y-2 text-sm text-foreground">
        <li className="rounded-xl bg-foreground/[0.04] px-4 py-3">{t("receive.viewerSees")}</li>
        <li className="rounded-xl bg-foreground/[0.04] px-4 py-3">{t("receive.viewerAsk")}</li>
      </ul>
    );
  }
  return (
    <div className="space-y-3">
      <label
        htmlFor="person-receives"
        className="flex cursor-pointer items-center justify-between gap-4 rounded-2xl border border-border bg-card px-4 py-4"
      >
        <span>
          <span className="block font-medium text-foreground">{t("receive.switch")}</span>
          <span className="mt-0.5 block text-sm text-muted-foreground">
            {receives ? t("receive.on") : t("receive.off")}
          </span>
        </span>
        <Switch
          id="person-receives"
          aria-label={t("receive.switch")}
          checked={receives === true}
          disabled={switching || readOnly}
          onCheckedChange={(on) => onFlip(on)}
        />
      </label>
      <p className="text-sm text-muted-foreground">
        {readOnly ? t("receive.readOnly") : t("receive.pause")}
      </p>
    </div>
  );
}

/** 3 — Where each thing is, and the Chrome extension for who answers. */
export function PersonPlacesStep({ viewer }: { viewer: boolean }) {
  const t = useTranslations("Welcome.person");
  return (
    <div className="space-y-3">
      <ul className="space-y-2">
        {PERSON_WELCOME_PLACES.map((place) => {
          const Icon = PLACE_ICON[place];
          return (
            <li
              key={place}
              className="flex items-start gap-3 rounded-2xl border border-border bg-card px-4 py-3"
            >
              <Icon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
              <span className="min-w-0">
                <span className="block font-medium text-foreground">{t(`places.${place}.name`)}</span>
                <span className="mt-0.5 block text-sm text-muted-foreground">
                  {viewer && place !== "leads" ? t(`places.${place}.bodyViewer`) : t(`places.${place}.body`)}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      <p className="text-sm text-muted-foreground">{t("places.menu")}</p>
      {viewer ? null : (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-primary/10 px-4 py-3 text-sm text-foreground">
          <Puzzle className="size-5 shrink-0 text-primary" aria-hidden />
          <span className="min-w-0 flex-1">{t("places.extension")}</span>
          <Link
            href="/settings?tab=extensao"
            target="_blank"
            rel="noopener"
            className="font-medium text-primary hover:underline"
          >
            {t("places.extensionAction")}
          </Link>
        </div>
      )}
    </div>
  );
}
