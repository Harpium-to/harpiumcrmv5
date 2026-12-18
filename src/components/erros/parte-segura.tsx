"use client";

import { Component, type ReactNode } from "react";
import { usePathname } from "next/navigation";

import { claimReload, isChunkError, reportError } from "@/lib/erros/navegador";

/**
 * A piece of the screen that, if it breaks, disappears instead of
 * taking the whole page down to "This page couldn't load". Used around
 * the parts of the shell that sit outside the screens' own error page
 * (top bar, menu, waiting alert, Harpi…). It tries again on the next
 * screen, and a piece of an older version (after a deploy) reloads
 * the tab once.
 */
class Boundary extends Component<
  { name: string; resetKey: string; fallback: ReactNode; children: ReactNode },
  { failed: boolean; key: string }
> {
  state = { failed: false, key: this.props.resetKey };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  static getDerivedStateFromProps(
    props: { resetKey: string },
    state: { failed: boolean; key: string },
  ) {
    return props.resetKey !== state.key ? { failed: false, key: props.resetKey } : null;
  }

  componentDidCatch(error: unknown) {
    if (isChunkError(error) && claimReload(safeSession(), Date.now())) {
      window.location.reload();
      return;
    }
    console.error(`[${this.props.name}] parou de funcionar:`, error);
    reportError(error, this.props.name);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function safeSession(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function ParteSegura({
  name,
  fallback = null,
  children,
}: {
  name: string;
  fallback?: ReactNode;
  children: ReactNode;
}) {
  const pathname = usePathname() ?? "";
  return (
    <Boundary name={name} resetKey={pathname} fallback={fallback}>
      {children}
    </Boundary>
  );
}
