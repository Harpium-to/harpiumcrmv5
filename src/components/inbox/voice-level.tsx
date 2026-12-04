"use client";

import { useEffect, useRef } from "react";

import { cn } from "@/lib/utils";

// ============================================================
// The mic's level while recording: bars that move with the voice, so
// the agent sees the microphone is picking them up. Drawn on a canvas
// from an AnalyserNode (no re-render per frame); flat while paused.
// ============================================================

const BARS = 32;
/** A new bar every this many ms. */
const STEP_MS = 70;

/** Loudness of one analyser frame, 0..1 (RMS, lifted so speech reads). */
export function levelOf(samples: Uint8Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const v of samples) {
    const x = (v - 128) / 128;
    sum += x * x;
  }
  const rms = Math.sqrt(sum / samples.length);
  return Math.min(1, rms * 4);
}

export function VoiceLevel({
  analyser,
  paused,
  className,
}: {
  analyser: AnalyserNode | null;
  paused: boolean;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const levels = useRef<number[]>(Array(BARS).fill(0));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !analyser) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const samples = new Uint8Array(analyser.fftSize);
    const colour = getComputedStyle(canvas).color;
    let frame = 0;
    let last = 0;

    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      if (now - last < STEP_MS) return;
      last = now;
      let level = 0;
      if (!paused) {
        analyser.getByteTimeDomainData(samples);
        level = levelOf(samples);
      }
      levels.current = [...levels.current.slice(1), level];

      const dpr = window.devicePixelRatio || 1;
      const { width, height } = canvas.getBoundingClientRect();
      if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr);
      if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = colour;
      const gap = 2;
      const barW = Math.max(1.5, (width - gap * (BARS - 1)) / BARS);
      levels.current.forEach((l, i) => {
        const h = Math.max(2, l * height);
        const x = i * (barW + gap);
        ctx.globalAlpha = paused ? 0.35 : 0.5 + l / 2;
        ctx.beginPath();
        ctx.roundRect(x, (height - h) / 2, barW, h, barW / 2);
        ctx.fill();
      });
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [analyser, paused]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className={cn("h-6 w-full min-w-0 text-primary", className)}
    />
  );
}
