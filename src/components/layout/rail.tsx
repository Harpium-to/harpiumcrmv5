"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { LayoutGrid, X } from "lucide-react";

import { cn } from "@/lib/utils";
import {
  NAV_GROUP_LABEL_KEYS,
  navItemsFor,
  visibleNavGroups,
  type NavItem,
} from "@/lib/nav";
import { useModoSimples } from "@/hooks/use-modo-simples";
import { useAuth } from "@/hooks/use-auth";
import { useCrmContext } from "@/hooks/use-crm-context";
import { usePendingApprovals } from "@/hooks/use-pending-approvals";
import { useTotalUnread } from "@/hooks/use-avisos";
import { useWaitingConversations } from "@/hooks/use-waiting-conversations";

interface RailProps {
  /** Mobile drawer state, owned by the shell and opened from the top bar. */
  open?: boolean;
  onClose?: () => void;
}

/**
 * Primary navigation.
 *
 * Desktop: a floating icon rail pinned to the left gutter. At rest it
 * is icons only — a 3.75rem column instead of a 15rem panel, which is
 * what buys the content area its full-bleed, poster-like top edge.
 * Pointing at it (or tabbing into it) widens it sideways to show every
 * label at once, over the content rather than pushing it, so nothing
 * on the page moves. The rail floats clear of the page edges (it is a
 * `.surface` pill, not a bordered column) so the warm backdrop reads
 * as one continuous plane behind the whole workspace.
 *
 * The expansion is CSS only (`group/rail` hover + keyboard focus), so
 * it can't get stuck open. It keys on `:focus-visible`, not `:focus`:
 * a mouse click leaves focus on the link, and the rail must still
 * close when the pointer leaves.
 *
 * Groups (see `NavGroup`): a hairline between them at rest, the
 * group's name in the same slot while the rail is open — the slot
 * keeps its height either way, so opening never makes the rail jump.
 * The slot is tall enough to read as a break (the name sits at its
 * bottom, over its own items), and each group carries its hue
 * (`data-grupo`, globals.css): the name, the hairline and, softly,
 * the icons. Attendants and viewers get the first two groups only
 * (`visibleNavGroups`).
 *
 * Height budget: 14 items at rest is about 735px, which fits a laptop
 * window (the rail caps itself at the viewport and scrolls past that,
 * with the scrollbar hidden — so an item past the fold is simply
 * invisible). Count before adding a 15th.
 *
 * Mobile: the same list as a labelled drawer — hover doesn't exist on
 * touch, so an icon-only rail there would be a guessing game.
 */

/** Applied to whatever should change while the desktop rail is open. */
const RAIL_OPEN_SHOW =
  "group-hover/rail:opacity-100 group-has-[:focus-visible]/rail:opacity-100";
const RAIL_OPEN_HIDE =
  "group-hover/rail:opacity-0 group-has-[:focus-visible]/rail:opacity-0";
export function Rail({ open = false, onClose }: RailProps) {
  const t = useTranslations("Sidebar");
  const pathname = usePathname();
  const { accountId, accountRole } = useAuth();
  // Whether the agency is the one inside this CRM: a read-only grant
  // makes it a viewer here, but it still gets the whole menu.
  const crm = useCrmContext(accountId);
  const groups = visibleNavGroups(accountRole, crm?.viaAgency ?? false);
  const [simple, setSimple] = useModoSimples();
  const totalUnread = useTotalUnread();
  const pendingApprovals = usePendingApprovals(
    accountId,
    groups.includes("build"),
  );
  // Conversations the AI handed off that nobody answered: louder than
  // unread (amber, red once late) and shown even on the inbox itself.
  const { items: waiting, lateCount } = useWaitingConversations();
  const waitingFor = (item: NavItem) =>
    item.href === "/inbox" ? waiting.length : 0;
  const waitingPill = cn(
      "rounded-full px-1.5 text-[11px] font-bold tabular-nums",
      lateCount > 0
        ? "animate-pulse bg-red-600 text-white"
        : "bg-amber-400 text-amber-950",
    );

  // Opened to go somewhere — once they pick, get out of the way.
  useEffect(() => {
    onClose?.();
    // Only pathname drives this; onClose identity shouldn't re-run it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  // Lock scroll + Escape-to-close while the drawer is up. No-ops on
  // desktop, where `open` stays false.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  function isActive(item: NavItem) {
    return item.href === "/dashboard"
      ? pathname === item.href
      : pathname === item.href || pathname.startsWith(`${item.href}/`);
  }

  /**
   * The count beside a route: unread conversations on the inbox, agent
   * actions waiting for an OK on the agents. Notificações carries its
   * count on the bell in the top bar.
   */
  function badgeFor(item: NavItem): number {
    if (item.href === "/inbox") return totalUnread;
    if (item.href === "/agents") return pendingApprovals;
    return 0;
  }

  /** What a screen reader hears for the route, counts included. */
  function ariaLabelFor(item: NavItem): string {
    const parts = [t(item.labelKey)];
    const waitingCount = waitingFor(item);
    if (waitingCount > 0) parts.push(t("waitingBadge", { count: waitingCount }));
    const badge = badgeFor(item);
    if (badge > 0 && item.href === "/inbox") {
      parts.push(t("unreadConversations", { count: badge }));
    }
    if (badge > 0 && item.href === "/agents") {
      parts.push(t("approvalsBadge", { count: badge }));
    }
    return parts.join(" · ");
  }

  return (
    <>
      {/* ---- Desktop rail ---- */}
      <nav
        aria-label="Primary"
        className="group/rail fixed top-1/2 left-3 z-30 hidden -translate-y-1/2 lg:block"
      >
        {/* The radius is half the resting width, so at rest this is the
            same pill `rounded-full` drew — and stays a rounded card,
            not a giant capsule, once it widens. */}
        <div
          className={cn(
            "surface surface-blur flex max-h-[calc(100vh-2rem)] w-[3.75rem] flex-col gap-1 overflow-x-hidden overflow-y-auto rounded-[1.875rem] px-2 py-3",
            "transition-[width] duration-200 ease-out [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
            "group-hover/rail:w-56 group-has-[:focus-visible]/rail:w-56",
          )}
        >
          {groups.map((group, groupIndex) => {
            // Top-bar items (Ferramentas, Notificações, Ajuda) have
            // their own buttons up there.
            const items = navItemsFor(group, simple, false);
            if (items.length === 0) return null;
            const groupLabel = t(NAV_GROUP_LABEL_KEYS[group]);
            return (
              <div
                key={group}
                role="group"
                aria-label={groupLabel}
                data-grupo={group}
                className="flex flex-col gap-1"
              >
                {groupIndex > 0 ? (
                  // One slot, two looks: the hairline at rest, the
                  // group's name once the rail is open.
                  <div aria-hidden className="relative mx-3 h-7 shrink-0">
                    <span
                      className={cn(
                        "absolute inset-x-1 top-1/2 h-px bg-current opacity-30 transition-opacity duration-150 grupo-texto",
                        "group-hover/rail:opacity-0 group-has-[:focus-visible]/rail:opacity-0",
                      )}
                    />
                    <span
                      className={cn(
                        "grupo-texto absolute inset-0 flex items-end pb-1 text-[10px] leading-none font-semibold tracking-wider whitespace-nowrap uppercase opacity-0 transition-opacity duration-150",
                        RAIL_OPEN_SHOW,
                      )}
                    >
                      {groupLabel}
                    </span>
                  </div>
                ) : null}
                {items.map((item) => {
                  const active = isActive(item);
                  const badge = badgeFor(item);
                  const waitingCount = waitingFor(item);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-label={ariaLabelFor(item)}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "group/item flex h-10 shrink-0 items-center rounded-full transition-colors",
                        active
                          ? "surface-on"
                          : "text-muted-foreground hover:bg-foreground/8 hover:text-foreground",
                      )}
                    >
                      {/* Fixed square: the icon must not drift while
                          the rail's width animates around it. */}
                      <span className="relative flex size-10 shrink-0 items-center justify-center">
                        <item.icon
                          className={cn(
                            "size-[1.15rem]",
                            !active && "grupo-icone group-hover/item:text-foreground",
                          )}
                        />
                        {waitingCount > 0 ? (
                          <span
                            aria-hidden
                            className={cn(
                              "absolute top-0.5 right-0.5 flex h-4 min-w-4 items-center justify-center ring-2 ring-background transition-opacity",
                              waitingPill,
                              "px-1 text-[10px]",
                              RAIL_OPEN_HIDE,
                            )}
                          >
                            {waitingCount > 9 ? "9+" : waitingCount}
                          </span>
                        ) : badge > 0 && !active ? (
                          <span
                            aria-hidden
                            className={cn(
                              "absolute top-1.5 right-1.5 size-2 rounded-full bg-primary ring-2 ring-background transition-opacity",
                              RAIL_OPEN_HIDE,
                            )}
                          />
                        ) : null}
                      </span>
                      <span
                        className={cn(
                          "flex min-w-0 flex-1 items-center gap-2 pr-3 text-sm whitespace-nowrap opacity-0 transition-opacity duration-150",
                          RAIL_OPEN_SHOW,
                        )}
                      >
                        <span className="flex-1 truncate">
                          {t(item.labelKey)}
                        </span>
                        {item.beta ? (
                          <span className="rounded-full bg-foreground/10 px-1.5 py-0.5 text-[9px] font-semibold tracking-wider uppercase">
                            {t("beta")}
                          </span>
                        ) : null}
                        {waitingCount > 0 ? (
                          <span
                            title={t("waitingBadge", { count: waitingCount })}
                            className={waitingPill}
                          >
                            {waitingCount > 99 ? "99+" : waitingCount}
                          </span>
                        ) : null}
                        {badge > 0 ? (
                          <span
                            title={
                              item.href === "/agents"
                                ? t("approvalsBadge", { count: badge })
                                : undefined
                            }
                            className={cn(
                              "rounded-full px-1.5 text-[11px] font-medium tabular-nums",
                              active
                                ? "bg-primary-foreground/15"
                                : "bg-primary text-primary-foreground",
                            )}
                          >
                            {badge > 99 ? "99+" : badge}
                          </span>
                        ) : null}
                      </span>
                    </Link>
                  );
                })}
              </div>
            );
          })}
          {simple ? (
            // Modo simples: the rest of the CRM is one click away.
            <>
              <div aria-hidden className="mx-3 my-2 h-px shrink-0 bg-current opacity-20" />
              <button
                type="button"
                onClick={() => setSimple(false)}
                aria-label="Mostrar tudo"
                title="Mostrar tudo"
                className="flex h-10 shrink-0 items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground"
              >
                <span className="flex size-10 shrink-0 items-center justify-center">
                  <LayoutGrid className="size-[1.15rem]" />
                </span>
                <span
                  className={cn(
                    "truncate pr-3 text-sm whitespace-nowrap opacity-0 transition-opacity duration-150",
                    RAIL_OPEN_SHOW,
                  )}
                >
                  Mostrar tudo
                </span>
              </button>
            </>
          ) : null}
        </div>
      </nav>

      {/* ---- Mobile drawer ---- */}
      <button
        type="button"
        aria-label={t("closeMenu")}
        onClick={onClose}
        className={cn(
          "fixed inset-0 z-40 bg-background/70 backdrop-blur-sm transition-opacity lg:hidden",
          open
            ? "pointer-events-auto opacity-100"
            : "pointer-events-none opacity-0",
        )}
      />
      <aside
        aria-label="Primary"
        aria-hidden={!open}
        className={cn(
          "fixed inset-y-3 left-3 z-50 flex w-64 flex-col rounded-3xl bg-card p-3 ring-1 ring-foreground/10",
          "transition-transform duration-200 ease-out will-change-transform lg:hidden",
          open ? "translate-x-0" : "-translate-x-[110%]",
        )}
      >
        <div className="flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            aria-label={t("closeMenu")}
            className="flex size-10 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-5" />
          </button>
        </div>
        <div className="mt-1 flex flex-1 flex-col gap-4 overflow-y-auto">
          {groups.map((group) => {
            // The phone has no room for the top bar's chips, so the
            // drawer lists every route, top-bar ones included.
            const items = navItemsFor(group, simple, true);
            if (items.length === 0) return null;
            const groupLabel = t(NAV_GROUP_LABEL_KEYS[group]);
            return (
              <section key={group} aria-label={groupLabel} data-grupo={group}>
                <p
                  aria-hidden
                  className="grupo-texto px-4 pt-1 pb-1 text-[10px] font-semibold tracking-wider uppercase"
                >
                  {groupLabel}
                </p>
                <ul className="flex flex-col gap-1">
                  {items.map((item) => {
                    const active = isActive(item);
                    const badge = badgeFor(item);
                    return (
                      <li key={item.href}>
                        <Link
                          href={item.href}
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            "flex items-center gap-3 rounded-full px-4 py-3 text-sm transition-colors",
                            active
                              ? "surface-on"
                              : "text-muted-foreground hover:bg-muted hover:text-foreground",
                          )}
                        >
                          <item.icon className={cn("size-[1.15rem]", !active && "grupo-icone")} />
                          <span className="flex-1">{t(item.labelKey)}</span>
                          {item.beta ? (
                            <span className="rounded-full bg-foreground/10 px-1.5 py-0.5 text-[9px] font-semibold tracking-wider uppercase">
                              {t("beta")}
                            </span>
                          ) : null}
                          {waitingFor(item) > 0 ? (
                            <span
                              title={t("waitingBadge", { count: waitingFor(item) })}
                              className={waitingPill}
                            >
                              {waitingFor(item) > 99 ? "99+" : waitingFor(item)}
                            </span>
                          ) : null}
                          {badge > 0 ? (
                            <span
                              title={
                                item.href === "/agents"
                                  ? t("approvalsBadge", { count: badge })
                                  : undefined
                              }
                              className={cn(
                                "rounded-full px-1.5 text-[11px] font-medium tabular-nums",
                                active
                                  ? "bg-primary-foreground/15"
                                  : "bg-primary text-primary-foreground",
                              )}
                            >
                              {badge > 99 ? "99+" : badge}
                            </span>
                          ) : null}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
          {simple ? (
            <button
              type="button"
              onClick={() => setSimple(false)}
              className="flex items-center gap-3 rounded-full px-4 py-3 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <LayoutGrid className="size-[1.15rem]" />
              Mostrar tudo
            </button>
          ) : null}
        </div>
      </aside>
    </>
  );
}
