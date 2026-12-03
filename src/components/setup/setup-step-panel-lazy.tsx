"use client";

import dynamic from "next/dynamic";
import { Loader2 } from "lucide-react";

/**
 * A step done in place brings the screens it borrows from (the QR code,
 * Meta's popup, the connect link). They are loaded when a step is
 * opened, not with every Painel: most visits never open one.
 */
export const LazySetupStepPanel = dynamic(
  () => import("./setup-step-panel").then((m) => m.SetupStepPanel),
  {
    ssr: false,
    loading: () => (
      <div className="flex items-center gap-2 rounded-2xl bg-foreground/[0.04] p-4 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden />
      </div>
    ),
  },
);
