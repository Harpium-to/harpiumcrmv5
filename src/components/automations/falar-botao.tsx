"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { Loader2, Mic, Square, X } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"

// ============================================================
// Speak instead of typing (plano IA áudio, Fase 4). The browser records
// (Ogg/Opus, the same encoder as the inbox's voice notes), the CRM turns
// it into text with its OpenAI key, and the text goes to the box. The
// person reads it before anything is built. The recording stops by
// itself at two minutes and is never stored.
// ============================================================

/** The encoder worker, vendored from opus-recorder into /public. */
const OPUS_ENCODER_PATH = "/opus/encoderWorker.min.js"
/** Two minutes, then it stops by itself. */
export const MAX_FALA_SEGUNDOS = 120

type Estado = "parado" | "gravando" | "transcrevendo"

function tempo(s: number): string {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}

export function FalarBotao({
  disabled,
  onText,
}: {
  disabled?: boolean
  /** What was said, as text. */
  onText: (text: string) => void
}) {
  const t = useTranslations("Automations.describe")
  const [temChave, setTemChave] = useState<boolean | null>(null)
  const [estado, setEstado] = useState<Estado>("parado")
  const [segundos, setSegundos] = useState(0)
  const recorderRef = useRef<import("opus-recorder").default | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const descartarRef = useRef(false)
  const onTextRef = useRef(onText)
  useEffect(() => {
    onTextRef.current = onText
  })

  // Whether the CRM has an OpenAI key; only whether, never the key.
  useEffect(() => {
    let vivo = true
    void fetch("/api/ai/transcricao", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ has_key?: boolean }>) : null))
      .then((e) => {
        if (vivo) setTemChave(Boolean(e?.has_key))
      })
      .catch(() => {
        if (vivo) setTemChave(false)
      })
    return () => {
      vivo = false
    }
  }, [])

  const pararRelogio = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
  }, [])

  // Leaving the page mid-take releases the microphone.
  useEffect(() => {
    return () => {
      pararRelogio()
      descartarRef.current = true
      void recorderRef.current?.stop().catch(() => {})
    }
  }, [pararRelogio])

  const transcrever = useCallback(async (bytes: Uint8Array) => {
    const gravacao = new Blob([bytes as unknown as BlobPart], { type: "audio/ogg" })
    if (gravacao.size === 0) {
      setEstado("parado")
      return
    }
    try {
      const form = new FormData()
      form.set("audio", gravacao, "fala.ogg")
      const res = await fetch("/api/ai/transcrever-fala", { method: "POST", body: form })
      const json = (await res.json().catch(() => ({}))) as { text?: string; error?: string }
      if (!res.ok || !json.text) {
        toast.error(json.error ?? t("speakFailed"))
        return
      }
      onTextRef.current(json.text)
    } catch {
      toast.error(t("speakFailed"))
    } finally {
      setEstado("parado")
    }
  }, [t])

  const terminar = useCallback(
    (descartar: boolean) => {
      const recorder = recorderRef.current
      recorderRef.current = null
      descartarRef.current = descartar
      pararRelogio()
      setEstado(descartar ? "parado" : "transcrevendo")
      void recorder
        ?.stop()
        .then(() => recorder.close())
        .catch(() => {})
    },
    [pararRelogio],
  )

  const gravar = useCallback(async () => {
    if (estado !== "parado") return
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
      toast.error(t("micUnavailable"), { duration: 8000 })
      return
    }
    try {
      // The encoder (~400 KB) loads only when someone speaks.
      const { default: Recorder } = await import("opus-recorder")
      const recorder = new Recorder({
        encoderPath: OPUS_ENCODER_PATH,
        numberOfChannels: 1,
        encoderApplication: 2048, // voice
        encoderSampleRate: 48000,
        streamPages: false, // one callback with the whole file on stop
      })
      descartarRef.current = false
      recorder.ondataavailable = (bytes) => {
        if (descartarRef.current) return
        void transcrever(bytes)
      }
      recorderRef.current = recorder
      await recorder.start()
      let contados = 0
      setSegundos(0)
      setEstado("gravando")
      timerRef.current = setInterval(() => {
        contados += 1
        setSegundos(contados)
        if (contados >= MAX_FALA_SEGUNDOS) terminar(false)
      }, 1000)
    } catch (err) {
      void recorderRef.current?.stop().catch(() => {})
      recorderRef.current = null
      setEstado("parado")
      const bloqueado =
        err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError")
      toast.error(bloqueado ? t("micBlocked") : t("micUnavailable"), { duration: 8000 })
    }
  }, [estado, t, terminar, transcrever])

  if (estado === "gravando") {
    return (
      <div className="flex items-center gap-1.5 rounded-full bg-card px-2 py-1 text-xs ring-1 ring-border">
        <span className="size-2 animate-pulse rounded-full bg-red-500" aria-hidden />
        <span className="tabular-nums text-foreground" aria-live="polite">
          {tempo(segundos)}
          <span className="text-muted-foreground"> / {tempo(MAX_FALA_SEGUNDOS)}</span>
        </span>
        <Button size="sm" variant="outline" className="h-7 px-2" onClick={() => terminar(false)}>
          <Square className="h-3.5 w-3.5" />
          {t("speakStop")}
        </Button>
        <button
          type="button"
          aria-label={t("speakCancel")}
          title={t("speakCancel")}
          onClick={() => terminar(true)}
          className="rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    )
  }

  if (estado === "transcrevendo") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {t("speakTranscribing")}
      </span>
    )
  }

  const semChave = temChave === false
  return (
    // A disabled button shows no tooltip, so the hint sits on a wrapper.
    <span title={semChave ? t("speakNoKey") : t("speakHint")} className="inline-flex">
      <Button
        size="sm"
        variant="outline"
        className="bg-card"
        disabled={disabled || temChave !== true}
        onClick={() => void gravar()}
        aria-label={t("speak")}
      >
        <Mic className="h-4 w-4" />
        {t("speak")}
      </Button>
    </span>
  )
}
