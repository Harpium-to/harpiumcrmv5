"use client";

import { useState } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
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
  "2xl": "size-24 text-2xl",
} as const;

export function ContactAvatar({
  name,
  url,
  size = "md",
  className,
  ampliavel = false,
}: {
  /** Name or phone: what the fallback letter comes from. */
  name: string | null | undefined;
  url: string | null | undefined;
  size?: keyof typeof SIZES;
  className?: string;
  /** A click opens the picture large, to see who the person is. */
  ampliavel?: boolean;
}) {
  const [aberta, setAberta] = useState(false);
  const label = (name ?? "").trim();
  const letter = label ? label.charAt(0).toUpperCase() : "?";
  const avatar = (
    <Avatar className={cn("shrink-0 bg-muted", SIZES[size], className)}>
      {url ? <AvatarImage src={url} alt={label} loading="lazy" /> : null}
      <AvatarFallback className="bg-muted font-medium text-foreground">{letter}</AvatarFallback>
    </Avatar>
  );
  if (!ampliavel || !url) return avatar;
  return (
    <>
      <button
        type="button"
        onClick={() => setAberta(true)}
        title="Ver a foto maior"
        aria-label={label ? `Ver a foto de ${label} maior` : "Ver a foto maior"}
        className="cursor-zoom-in rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        {avatar}
      </button>
      <Dialog open={aberta} onOpenChange={setAberta}>
        <DialogContent className="w-auto max-w-[min(90vw,28rem)] p-3">
          <DialogTitle className="sr-only">{label || "Foto do contato"}</DialogTitle>
          {/* eslint-disable-next-line @next/next/no-img-element -- WhatsApp's own picture link, any host */}
          <img
            src={url}
            alt={label}
            className="aspect-square w-[min(80vw,26rem)] rounded-xl object-cover"
          />
          {label ? <p className="pt-1 text-center text-sm font-medium text-foreground">{label}</p> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
