"use client";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

// ============================================================
// A contact's WhatsApp picture, or their initial while it loads, when
// there is none, or when the stored link stops working
// (docs/plano-agente-autonomo.md, Fase 2a). One component for the
// conversation list, the conversation header, the contact panel and
// the contact page, so a picture shows in all of them or none.
// ============================================================

const SIZES = {
  sm: "size-9 text-sm",
  md: "size-10 text-sm",
  lg: "size-12 text-base",
  xl: "size-16 text-lg",
} as const;

export function ContactAvatar({
  name,
  url,
  size = "md",
  className,
}: {
  /** Name or phone: what the fallback letter comes from. */
  name: string | null | undefined;
  url: string | null | undefined;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const label = (name ?? "").trim();
  const letter = label ? label.charAt(0).toUpperCase() : "?";
  return (
    <Avatar className={cn("shrink-0 bg-muted", SIZES[size], className)}>
      {url ? <AvatarImage src={url} alt={label} loading="lazy" /> : null}
      <AvatarFallback className="bg-muted font-medium text-foreground">{letter}</AvatarFallback>
    </Avatar>
  );
}
