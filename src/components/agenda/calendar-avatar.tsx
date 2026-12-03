"use client";

import { useState } from "react";

import { initials } from "@/lib/initials";
import { cn } from "@/lib/utils";

// ============================================================
// Whose agenda it is, at a glance (091): the professional's picture,
// or their initials on the agenda's colour when there is none (or the
// picture fails to load). Ringed in the agenda's colour so the face
// still says which colour their appointments are.
// ============================================================

const SIZES = {
  xs: "size-4 text-[7px]",
  sm: "size-5 text-[8px]",
  md: "size-7 text-[10px]",
  lg: "size-10 text-xs",
  xl: "size-16 text-base",
} as const;

export type CalendarAvatarSize = keyof typeof SIZES;

/** Black or white, whichever reads better on this "#rrggbb". */
export function textOn(hex: string): "#000000" | "#ffffff" {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return "#ffffff";
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.4 ? "#000000" : "#ffffff";
}

export function CalendarAvatar({
  calendar,
  size = "md",
  className,
}: {
  calendar: { name: string; color: string; avatar_url?: string | null };
  size?: CalendarAvatarSize;
  className?: string;
}) {
  // The URL that failed, so a new one is tried again.
  const [broken, setBroken] = useState<string | null>(null);
  const url = calendar.avatar_url?.trim() || null;
  const showPhoto = url !== null && broken !== url;

  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold leading-none ring-2",
        SIZES[size],
        className,
      )}
      style={{
        backgroundColor: calendar.color,
        color: textOn(calendar.color),
        // Tailwind's ring colour, set from the agenda's.
        ["--tw-ring-color" as string]: calendar.color,
      }}
    >
      {showPhoto ? (
        // eslint-disable-next-line @next/next/no-img-element -- a tiny public file from Supabase Storage
        <img
          src={url}
          alt=""
          className="size-full object-cover"
          loading="lazy"
          onError={() => setBroken(url)}
        />
      ) : (
        initials(calendar.name)
      )}
    </span>
  );
}
