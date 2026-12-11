"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";
import { fitSections } from "@/lib/fit-sections";
import { PillNav, type PillItem } from "@/components/ui/pill-nav";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** Old `?tab=` values that now live inside another section. */
const TAB_ALIASES: Record<string, string> = { playground: "setup" };

/** `.pill-track` padding (0.3rem) and gap (0.25rem), in px. */
const TRACK_PADDING = 4.8;
const TRACK_GAP = 4;

/**
 * The top bar's pill track for the current screen's sections.
 *
 * The bar shares its width with the brand, the chips and the account,
 * so a screen with many sections (Agentes has seven) does not fit on a
 * laptop. Nothing scrolls sideways: the sections that fit stay in the
 * bar, the rest go into a "Mais" menu at its end, and the selected
 * section is always one of the visible ones (`fitSections`).
 *
 * Widths come from an invisible copy of every pill, measured again
 * whenever the bar or the copy changes size (window, account name
 * loading, fonts).
 *
 * Reads `?tab=` behind the Suspense boundary Next requires for
 * `useSearchParams`, so the rest of the bar never suspends.
 */
export function SectionTrack({
  items,
  fallbackValue,
  className,
}: {
  items: PillItem[];
  fallbackValue: string;
  className?: string;
}) {
  const params = useSearchParams();
  const raw = params.get("tab");
  const tab = raw ? (TAB_ALIASES[raw] ?? raw) : null;
  const value = tab && items.some((i) => i.value === tab) ? tab : fallbackValue;
  const activeIndex = items.findIndex((i) => i.value === value);

  const wrapRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLSpanElement>(null);
  // Until measured, everything shows (the server render and first paint).
  const [fit, setFit] = useState<{ visible: number[]; overflow: number[] } | null>(null);

  const measure = useCallback(() => {
    const wrap = wrapRef.current;
    const copy = measureRef.current;
    const more = moreRef.current;
    if (!wrap || !copy || !more) return;
    const pills = Array.from(copy.querySelectorAll<HTMLElement>(".pill"));
    if (pills.length !== items.length) return;
    const next = fitSections({
      widths: pills.map((p) => p.getBoundingClientRect().width),
      available: wrap.clientWidth - TRACK_PADDING * 2,
      moreWidth: more.getBoundingClientRect().width,
      gap: TRACK_GAP,
      activeIndex,
    });
    setFit((prev) =>
      prev &&
      prev.visible.join() === next.visible.join() &&
      prev.overflow.join() === next.overflow.join()
        ? prev
        : next,
    );
  }, [items.length, activeIndex]);

  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    if (wrapRef.current) observer.observe(wrapRef.current);
    if (measureRef.current) observer.observe(measureRef.current);
    return () => observer.disconnect();
  }, [measure]);

  const visibleItems = useMemo(
    () => (fit ? fit.visible.map((i) => items[i]!) : items),
    [fit, items],
  );
  const overflowItems = useMemo(
    () => (fit ? fit.overflow.map((i) => items[i]!) : []),
    [fit, items],
  );

  return (
    <div
      ref={wrapRef}
      className={cn("relative flex min-w-0 flex-1 justify-center", className)}
    >
      {/* What every pill would measure, out of sight and out of reach. */}
      <div
        aria-hidden
        inert
        className="pointer-events-none invisible absolute top-0 left-0 flex"
      >
        <PillNav ref={measureRef} items={items} value={value} />
        <span ref={moreRef} className="pill">
          Mais <ChevronDown className="size-4" />
        </span>
      </div>

      <PillNav
        items={visibleItems}
        value={value}
        className="max-w-full overflow-hidden"
        trailing={
          overflowItems.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger className="pill" title="Mais seções">
                Mais <ChevronDown className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" sideOffset={8} className="w-auto min-w-48">
                {overflowItems.map((item) => (
                  <DropdownMenuItem
                    key={item.value}
                    render={item.href ? <Link href={item.href} /> : undefined}
                  >
                    {item.icon ? <item.icon className="size-4" /> : null}
                    {item.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null
        }
      />
    </div>
  );
}
