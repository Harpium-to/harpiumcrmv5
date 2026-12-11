"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense } from "react";
import { useTranslations } from "next-intl";
import { Focus, LifeBuoy, LogOut, Menu, Puzzle, Settings as SettingsIcon, User, Wrench } from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { useBrand } from "@/hooks/use-brand";
import { activeNavItem, defaultSectionFor, sectionsFor, simpleSections } from "@/lib/nav";
import { useModoSimples } from "@/hooks/use-modo-simples";
import { AgentPulseChip } from "@/components/agents/agent-pulse-chip";
import { SetupChip } from "@/components/setup/setup-chip";
import { ModeToggle } from "@/components/layout/mode-toggle";
import { PageHelp } from "@/components/help/page-help";
import { NotificationsBell } from "@/components/layout/notifications-bell";
import { BuscaGlobal } from "@/components/layout/busca-global";
import { NovoMenu } from "@/components/layout/novo-menu";
import { SectionTrack } from "@/components/layout/section-track";
import { CrmMenuItems } from "@/components/layout/crm-menu-items";
import { ReceivingMenuItem } from "@/components/layout/receiving-menu-item";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface TopBarProps {
  /** Opens the mobile nav drawer the rail renders. */
  onOpenNav?: () => void;
}

/** A hairline between the bar's kinds of thing (see TopBar). */
const DIVIDER = "hidden h-6 w-px shrink-0 bg-foreground/10 sm:block";

/**
 * The floating top bar: brand on the left, the current screen's
 * sections in the middle, live status and the account on the right.
 *
 * It is a pill that floats over the workspace rather than a bar that
 * divides it — paired with the icon rail, that is what keeps the warm
 * backdrop reading as one continuous plane instead of three boxed-off
 * regions. Nothing here scrolls away: it is `sticky`, so the sections
 * and the agent pulse stay reachable from the bottom of a long list.
 *
 * Three kinds of thing share the bar, and each looks like its kind:
 *   - this screen: a badge in its part's hue (the rail's groups,
 *     `data-grupo`) and its sections in the same hue;
 *   - what works anywhere: the search field and "Novo", then the
 *     agents and the tools as chips;
 *   - status: bell, help, theme — plain icons, after a divider.
 */
export function TopBar({ onOpenNav }: TopBarProps) {
  const t = useTranslations("Sidebar");
  const tb = useTranslations("TopBar");
  const pathname = usePathname();
  const { profile, account, accountRole, signOut } = useAuth();
  const brand = useBrand();

  const current = activeNavItem(pathname);
  const [simple, setSimple] = useModoSimples();
  const allSections = current ? sectionsFor(current.href, accountRole) : undefined;
  // Modo simples: Agentes keeps the live floor and the team, floor first.
  const sections =
    current && simple ? simpleSections(current.href, allSections) : allSections;

  const initial =
    profile?.full_name?.charAt(0)?.toUpperCase() ??
    profile?.email?.charAt(0)?.toUpperCase() ??
    "U";

  return (
    <div className="sticky top-0 z-20 px-3 pt-3 pb-1 sm:px-4 sm:pt-4">
      <div className="surface surface-blur flex items-center gap-2 rounded-full p-2 sm:gap-3">
        {/* ---- Left: nav toggle (mobile) + brand ---- */}
        <button
          type="button"
          onClick={onOpenNav}
          aria-label={tb("openMenu")}
          className="flex size-10 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground lg:hidden"
        >
          <Menu className="size-5" />
        </button>

        <Link
          href="/dashboard"
          className="flex min-w-0 shrink-0 items-center gap-2.5 rounded-full pr-2 pl-1 transition-opacity hover:opacity-80"
        >
          <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary text-primary-foreground">
            {brand.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={brand.logoUrl}
                alt=""
                className="size-full object-cover"
              />
            ) : (
              <span className="text-sm font-semibold">
                {(brand.name || t("title")).charAt(0).toUpperCase()}
              </span>
            )}
          </span>
          <span className="hidden max-w-[10rem] truncate text-sm font-medium text-foreground xl:block">
            {brand.name || t("title")}
          </span>
        </Link>

        {/* ---- Centre: this screen — its badge, then its sections or its name ---- */}
        <div
          data-grupo={current?.group}
          className="flex min-w-0 flex-1 items-center justify-center gap-2"
        >
          {current ? (
            <span
              title={t(current.labelKey)}
              className="grupo-suave grupo-texto grupo-borda flex size-9 shrink-0 items-center justify-center rounded-full"
            >
              <current.icon className="size-4" aria-hidden />
            </span>
          ) : null}
          {sections && current ? (
            <Suspense
              fallback={
                <p className="truncate text-sm text-muted-foreground">
                  {t(current.labelKey)}
                </p>
              }
            >
              <SectionTrack
                className="trilha-grupo"
                items={sections.map((s) => ({
                  value: s.value,
                  label: tb(s.labelKey),
                  icon: s.icon,
                  href: `${current.href}?tab=${s.value}`,
                }))}
                fallbackValue={
                  simple && current.href === "/agents"
                    ? sections[0]!.value
                    : (defaultSectionFor(current.href, accountRole) ?? sections[0]!.value)
                }
              />
            </Suspense>
          ) : (
            <p className="truncate text-sm font-medium text-foreground">
              {current ? t(current.labelKey) : t("dashboard")}
            </p>
          )}
        </div>

        {/* ---- Right: live status + account ---- */}
        {/* Tighter on a phone: with the bell here too, the screen's
            name needs the room. */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <span aria-hidden className={DIVIDER} />
          {/* First steps, while the CRM is still being set up (083).
              On a phone the Painel's card does this job. */}
          {simple ? null : <SetupChip className="hidden sm:inline-flex" />}
          {/* Busca global (⌘K) and "Novo" (C4). */}
          <BuscaGlobal className="hidden sm:inline-flex" />
          {simple ? null : (
            <Suspense fallback={null}>
              <NovoMenu className="hidden sm:inline-flex" />
            </Suspense>
          )}
          <AgentPulseChip className="hidden sm:inline-flex" />
          {/* Modo simples: only the inbox and the agents (see
              useModoSimples). Lit while on; a click switches. */}
          <button
            type="button"
            onClick={() => setSimple(!simple)}
            aria-pressed={simple}
            title={simple ? "Sair do modo simples (mostrar tudo)" : "Modo simples: só Caixa de entrada e Agentes"}
            data-active={simple}
            className="chip hidden h-10 px-3 text-sm sm:inline-flex"
          >
            <Focus className="size-4" />
            <span className={simple ? "inline" : "hidden 2xl:inline"}>
              {simple ? "Modo simples" : "Simples"}
            </span>
          </button>
          {/* Ferramentas: the extra tools of the CRM (quiz e formulários
              first). Beside the agents chip; on a phone it is in the
              menu drawer instead. */}
          {simple ? null : (
          <Link
            href="/ferramentas"
            aria-label={t("tools")}
            data-active={pathname === "/ferramentas" || pathname.startsWith("/ferramentas/")}
            title={t("tools")}
            className="chip hidden h-10 px-3 text-sm sm:inline-flex"
          >
            <Wrench className="size-4" />
            {/* Names from 1536px: below that the screen's sections need
                the room (Agentes has seven), and the icons have titles. */}
            <span className="hidden 2xl:inline">{t("tools")}</span>
          </Link>
          )}
          <span aria-hidden className={DIVIDER} />
          <NotificationsBell />
          <PageHelp />
          <ModeToggle />

          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={tb("openAccountMenu")}
              className="flex items-center gap-2.5 rounded-full py-1 pr-1 pl-1 transition-colors hover:bg-foreground/8 focus:outline-none data-popup-open:bg-foreground/8 sm:pl-3"
            >
              <span className="hidden min-w-0 text-right sm:block">
                <span className="block truncate text-sm font-medium text-foreground">
                  {account?.name ?? profile?.full_name ?? tb("defaultUser")}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {profile?.email ?? ""}
                </span>
              </span>
              <Avatar className="size-9">
                {profile?.avatar_url ? (
                  <AvatarImage
                    src={profile.avatar_url}
                    alt={profile.full_name ?? tb("defaultAvatar")}
                  />
                ) : null}
                <AvatarFallback className="bg-primary text-sm font-medium text-primary-foreground">
                  {initial}
                </AvatarFallback>
              </Avatar>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              sideOffset={10}
              className="min-w-56 bg-popover text-popover-foreground ring-border"
            >
              <div className="px-2 py-1.5">
                <p className="truncate text-sm font-medium text-foreground">
                  {profile?.full_name ?? tb("defaultUser")}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {profile?.email ?? ""}
                </p>
              </div>
              <DropdownMenuSeparator className="bg-border" />
              <CrmMenuItems />
              <ReceivingMenuItem />
              <DropdownMenuItem
                render={
                  <Link
                    href="/settings?tab=profile"
                    className="text-popover-foreground focus:bg-accent focus:text-accent-foreground"
                  />
                }
              >
                <User className="size-4" />
                {tb("menuProfile")}
              </DropdownMenuItem>
              <DropdownMenuItem
                render={
                  <Link
                    href="/settings?tab=extensao"
                    className="text-popover-foreground focus:bg-accent focus:text-accent-foreground"
                  />
                }
              >
                <Puzzle className="size-4" />
                {tb("menuExtension")}
              </DropdownMenuItem>
              <DropdownMenuItem
                render={
                  <Link
                    href="/settings?tab=whatsapp"
                    className="text-popover-foreground focus:bg-accent focus:text-accent-foreground"
                  />
                }
              >
                <SettingsIcon className="size-4" />
                {tb("menuSettings")}
              </DropdownMenuItem>
              {/* Ajuda left the menu rail; besides the "?" beside the
                  bell, it is here, where people look for "how do I". */}
              <DropdownMenuItem
                render={
                  <Link
                    href="/ajuda"
                    className="text-popover-foreground focus:bg-accent focus:text-accent-foreground"
                  />
                }
              >
                <LifeBuoy className="size-4" />
                {tb("menuHelp")}
              </DropdownMenuItem>
              <DropdownMenuSeparator className="bg-border" />
              <DropdownMenuItem
                onClick={signOut}
                className="text-popover-foreground focus:bg-accent focus:text-accent-foreground"
              >
                <LogOut className="size-4" />
                {tb("menuSignOut")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  );
}
