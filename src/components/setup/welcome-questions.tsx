"use client";

import { useTranslations } from "next-intl";
import { Check, TriangleAlert } from "lucide-react";

import { CRM_NICHES } from "@/lib/agencia/crm";
import { isOvernight } from "@/lib/setup/hours";
import { needsAiWarning, WELCOME_ORIGINS, WELCOME_WANTS } from "@/lib/setup/welcome";
import { toggle, type WelcomeForm, type WelcomeStepId } from "@/lib/setup/welcome-form";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

// ============================================================
// The five welcome questions, one at a time (plan, Fase 2).
//
// Drawing only: the state lives in the wizard, the rules in
// lib/setup/welcome-form.ts. Every question starts from a sensible
// answer, so someone in a hurry presses "Continuar" five times.
// ============================================================

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/** The zones offered to every CRM: Brazil's four clocks, by a city people know. */
const OFFERED_ZONES = [
  "America/Sao_Paulo",
  "America/Manaus",
  "America/Cuiaba",
  "America/Rio_Branco",
  "America/Noronha",
] as const;

/**
 * Brazil's zones as people write them. A device reports its own
 * ("America/Araguaina" in Tocantins), which is the right clock and is
 * kept; this only spells it properly. Any other zone shows as its city.
 */
const ZONE_NAME: Record<string, string> = {
  "America/Sao_Paulo": "Brasília",
  "America/Manaus": "Manaus",
  "America/Cuiaba": "Cuiabá",
  "America/Rio_Branco": "Rio Branco",
  "America/Noronha": "Fernando de Noronha",
  "America/Araguaina": "Araguaína",
  "America/Bahia": "Bahia",
  "America/Belem": "Belém",
  "America/Boa_Vista": "Boa Vista",
  "America/Campo_Grande": "Campo Grande",
  "America/Eirunepe": "Eirunepé",
  "America/Fortaleza": "Fortaleza",
  "America/Maceio": "Maceió",
  "America/Porto_Velho": "Porto Velho",
  "America/Recife": "Recife",
  "America/Santarem": "Santarém",
};

/** "Brasília (GMT-3)". */
export function zoneLabel(zone: string): string {
  const name = ZONE_NAME[zone] ?? zone.split("/").pop()!.replace(/_/g, " ");
  try {
    const offset = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" })
      .formatToParts(new Date())
      .find((p) => p.type === "timeZoneName")?.value;
    return offset ? `${name} (${offset})` : name;
  } catch {
    return name;
  }
}

/** The zones on offer, plus the one this form already holds. */
export function zoneOptions(current: string): string[] {
  const offered: string[] = [...OFFERED_ZONES];
  return offered.includes(current) ? offered : [current, ...offered];
}

const fieldClass =
  "h-10 w-full rounded-lg border border-input bg-transparent px-3 text-base text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30";

function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-sm font-medium text-foreground">
        {label}
      </label>
      {children}
      {hint ? <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** One choice of a question: a whole row to tap, not a tiny box. */
function Choice({
  kind,
  selected,
  title,
  hint,
  onSelect,
}: {
  kind: "radio" | "checkbox";
  selected: boolean;
  title: string;
  hint: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role={kind}
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        "flex w-full items-start gap-3 rounded-2xl px-4 py-3.5 text-left outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
        selected ? "bg-primary/10 ring-1 ring-primary" : "surface hover:bg-foreground/8",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "mt-0.5 flex size-5 shrink-0 items-center justify-center",
          kind === "radio" ? "rounded-full" : "rounded-md",
          selected ? "surface-on" : "border border-muted-foreground/50",
        )}
      >
        {selected ? <Check className="size-3.5" strokeWidth={3} /> : null}
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{title}</span>
        <span className="block text-sm leading-relaxed text-muted-foreground">{hint}</span>
      </span>
    </button>
  );
}

export interface WelcomeQuestionProps {
  step: WelcomeStepId;
  form: WelcomeForm;
  /** The CRM's currency, shown and not asked. */
  currency: string;
  onChange: (patch: Partial<WelcomeForm>) => void;
}

export function WelcomeQuestion({ step, form, currency, onChange }: WelcomeQuestionProps) {
  const t = useTranslations("Welcome");

  switch (step) {
    case "company":
      return (
        <div className="space-y-5">
          <Field label={t("company.name")} htmlFor="welcome-name">
            <Input
              id="welcome-name"
              value={form.name}
              maxLength={80}
              autoComplete="organization"
              onChange={(e) => onChange({ name: e.target.value })}
              className="h-10"
            />
          </Field>
          <Field label={t("company.niche")} hint={t("company.nicheHint")} htmlFor="welcome-niche">
            <select
              id="welcome-niche"
              value={form.niche}
              onChange={(e) => onChange({ niche: e.target.value })}
              className={fieldClass}
            >
              {form.niche === "" ? <option value="">{t("company.nicheNone")}</option> : null}
              {CRM_NICHES.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("company.timezone")} hint={t("company.timezoneHint")} htmlFor="welcome-zone">
            <select
              id="welcome-zone"
              value={form.timezone}
              onChange={(e) => onChange({ timezone: e.target.value })}
              className={fieldClass}
            >
              {zoneOptions(form.timezone).map((zone) => (
                <option key={zone} value={zone}>
                  {zoneLabel(zone)}
                </option>
              ))}
            </select>
          </Field>
          <p className="text-sm text-muted-foreground">
            <span className="font-medium text-foreground">
              {t("company.currency")}: {currency === "BRL" ? "Real (R$)" : currency}
            </span>
            {" · "}
            {t("company.currencyHint")}
          </p>
        </div>
      );

    case "hours":
      return (
        <div className="space-y-5">
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-foreground">{t("hours.days")}</legend>
            <div className="flex flex-wrap gap-2">
              {WEEKDAYS.map((day) => {
                const on = form.days.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    aria-label={t(`hours.dayLong.${day}`)}
                    onClick={() => onChange({ days: toggle(form.days, day).sort((a, b) => a - b) })}
                    className={cn(
                      "h-10 min-w-12 rounded-full px-3 text-sm font-medium outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
                      on ? "surface-on" : "surface text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t(`hours.day.${day}`)}
                  </button>
                );
              })}
            </div>
          </fieldset>
          <div className="grid grid-cols-2 gap-4">
            <Field label={t("hours.opens")} htmlFor="welcome-opens">
              <input
                id="welcome-opens"
                type="time"
                value={form.opens}
                onChange={(e) => onChange({ opens: e.target.value })}
                className={fieldClass}
              />
            </Field>
            <Field label={t("hours.closes")} htmlFor="welcome-closes">
              <input
                id="welcome-closes"
                type="time"
                value={form.closes}
                onChange={(e) => onChange({ closes: e.target.value })}
                className={fieldClass}
              />
            </Field>
          </div>
          {form.opens && form.closes && isOvernight(form) ? (
            <p className="text-sm text-muted-foreground">{t("hours.overnight")}</p>
          ) : null}
        </div>
      );

    case "team":
      return (
        <div className="space-y-3" role="radiogroup" aria-label={t("team.title")}>
          <Choice
            kind="radio"
            selected={form.team === "solo"}
            title={t("team.solo")}
            hint={t("team.soloHint")}
            onSelect={() => onChange({ team: "solo" })}
          />
          <Choice
            kind="radio"
            selected={form.team === "team"}
            title={t("team.team")}
            hint={t("team.teamHint")}
            onSelect={() => onChange({ team: "team" })}
          />
          {form.team === "team" ? (
            <div className="pt-2">
              <Field label={t("team.size")} htmlFor="welcome-team-size">
                <Input
                  id="welcome-team-size"
                  type="number"
                  inputMode="numeric"
                  min={2}
                  max={500}
                  value={Number.isFinite(form.teamSize) ? form.teamSize : ""}
                  onChange={(e) => onChange({ teamSize: e.target.valueAsNumber })}
                  className="h-10 w-28"
                />
              </Field>
            </div>
          ) : null}
        </div>
      );

    case "origins":
      return (
        <div className="space-y-3">
          {WELCOME_ORIGINS.map((id) => (
            <Choice
              key={id}
              kind="checkbox"
              selected={form.origins.includes(id)}
              title={t(`origins.${id}`)}
              hint={t(`origins.${id}Hint`)}
              onSelect={() => onChange({ origins: toggle(form.origins, id) })}
            />
          ))}
        </div>
      );

    case "wants":
      return (
        <div className="space-y-3">
          {WELCOME_WANTS.map((id) => (
            <Choice
              key={id}
              kind="checkbox"
              selected={form.wants.includes(id)}
              title={t(`wants.${id}`)}
              hint={t(`wants.${id}Hint`)}
              onSelect={() => onChange({ wants: toggle(form.wants, id) })}
            />
          ))}
          {needsAiWarning(form.wants) ? <AiWarning>{t("wants.aiWarning")}</AiWarning> : null}
        </div>
      );
  }
}

/** The AI and a "qualquer mensagem" automation were both asked for. */
export function AiWarning({ children }: { children: React.ReactNode }) {
  return (
    <p
      role="note"
      className="flex items-start gap-2.5 rounded-xl bg-amber-500/10 px-3.5 py-3 text-sm leading-relaxed text-foreground"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-500" aria-hidden />
      <span>{children}</span>
    </p>
  );
}
