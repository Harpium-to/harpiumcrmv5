"use client";

import { BellRing } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { OptionSelect } from "@/components/agenda/option-select";
import { useAvisos } from "@/hooks/use-avisos";
import type { AlertScope } from "@/lib/avisos/regras";
import { AlertWhatsappField } from "./alert-whatsapp-field";
import { SettingsPanelHead } from "./settings-panel-head";

/**
 * Avisos (C3): this person's sound and on-screen notice, in this
 * browser. Saved in localStorage like the appearance, because the
 * browser's permission is per browser anyway.
 */
export function AvisosPanel() {
  const t = useTranslations("Avisos");
  const { prefs, setPrefs, permission, enableDesktop, test } = useAvisos();

  const desktopOn = prefs.desktop && permission === "granted";

  const toggleDesktop = async (on: boolean) => {
    if (!on) {
      setPrefs({ desktop: false });
      return;
    }
    const result = await enableDesktop();
    if (result !== "granted") toast.error(t("desktopBlockedToast"));
  };

  return (
    <section className="max-w-3xl space-y-6 animate-in fade-in-50 duration-200">
      <SettingsPanelHead title={t("title")} description={t("description")} />

      <div className="space-y-3">
        <Row title={t("desktopTitle")} hint={t("desktopHint")}>
          <Switch
            aria-label={t("desktopTitle")}
            checked={desktopOn}
            disabled={permission === "unsupported" || permission === "denied"}
            onCheckedChange={(v) => void toggleDesktop(v)}
          />
        </Row>
        {permission === "denied" ? (
          <p className="px-1 text-xs text-destructive">{t("desktopDenied")}</p>
        ) : permission === "unsupported" ? (
          <p className="px-1 text-xs text-muted-foreground">{t("desktopUnsupported")}</p>
        ) : null}

        <Row title={t("soundTitle")} hint={t("soundHint")}>
          <Switch
            aria-label={t("soundTitle")}
            checked={prefs.sound}
            onCheckedChange={(v) => setPrefs({ sound: v })}
          />
        </Row>

        <div className="flex flex-col gap-3 rounded-md border border-border p-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-medium text-foreground">{t("scopeTitle")}</p>
            <p className="text-xs text-muted-foreground">{t("alwaysNote")}</p>
          </div>
          <div className="w-full sm:w-64">
            <OptionSelect
              ariaLabel={t("scopeTitle")}
              value={prefs.scope}
              onChange={(v) => setPrefs({ scope: v as AlertScope })}
              options={[
                { value: "mine", label: t("scopeMine") },
                { value: "mine_and_free", label: t("scopeMineAndFree") },
                { value: "all", label: t("scopeAll") },
              ]}
            />
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" onClick={test} disabled={!prefs.sound && !desktopOn}>
          <BellRing className="size-4" />
          {t("test")}
        </Button>
        <p className="text-xs text-muted-foreground">{t("tabsNote")}</p>
      </div>

      {/* Not tied to this browser: the CRM's own WhatsApp sends here (098). */}
      <AlertWhatsappField />
    </section>
  );
}

function Row({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
      <div>
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      {children}
    </div>
  );
}
