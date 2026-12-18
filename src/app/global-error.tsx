"use client";

// ============================================================
// The last net: an error the screens' own error page can't catch
// (the root layout, the shell's providers). Without this file Next
// showed "This page couldn't load" in English. A piece of an older
// version (a tab open across a deploy) reloads once by itself;
// anything else goes to the server log and the person gets a way out.
// It replaces the root layout, so no theme, fonts or translations
// here: plain pt-BR and inline styles.
// ============================================================

import { useEffect, useState } from "react";

import { claimReload, isChunkError, reportError } from "@/lib/erros/navegador";

export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  // Decided once, when the page breaks: a piece of an older version
  // reloads (at most once a minute), anything else is reported.
  const [reloading] = useState(() => {
    if (typeof window === "undefined" || !isChunkError(error)) return false;
    try {
      return claimReload(window.sessionStorage, Date.now());
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (reloading) {
      window.location.reload();
      return;
    }
    console.error("[global] a página parou:", error);
    reportError(error, "global");
  }, [error, reloading]);

  const dark =
    typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  const fg = dark ? "#f4f1ea" : "#1c1a17";
  const muted = dark ? "#a8a29e" : "#6b6560";

  return (
    <html lang="pt-BR">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
          background: dark ? "#14120f" : "#faf8f4",
          color: fg,
          padding: 16,
        }}
      >
        <title>Recarregando o CRM</title>
        <div role="alert" style={{ maxWidth: 420, textAlign: "center" }}>
          <h1 style={{ fontSize: 20, fontWeight: 600, margin: 0 }}>
            {reloading ? "Atualizando o CRM…" : "O CRM não carregou desta vez"}
          </h1>
          <p style={{ fontSize: 14, lineHeight: 1.5, color: muted, marginTop: 8 }}>
            {reloading
              ? "Saiu uma versão nova. Só um instante."
              : "Já registramos o que aconteceu. Tente de novo; se continuar, recarregue a página."}
          </p>
          {reloading ? null : (
            <div style={{ display: "flex", gap: 12, justifyContent: "center", marginTop: 20, flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={() => retry()}
                style={{
                  border: 0,
                  borderRadius: 10,
                  padding: "10px 16px",
                  fontSize: 14,
                  fontWeight: 500,
                  cursor: "pointer",
                  background: fg,
                  color: dark ? "#14120f" : "#faf8f4",
                }}
              >
                Tentar de novo
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                style={{
                  borderRadius: 10,
                  padding: "10px 16px",
                  fontSize: 14,
                  fontWeight: 500,
                  cursor: "pointer",
                  background: "transparent",
                  color: fg,
                  border: `1px solid ${muted}`,
                }}
              >
                Recarregar a página
              </button>
            </div>
          )}
          {error.digest ? (
            <p style={{ fontSize: 12, color: muted, marginTop: 20 }}>Código do erro: {error.digest}</p>
          ) : null}
        </div>
      </body>
    </html>
  );
}
