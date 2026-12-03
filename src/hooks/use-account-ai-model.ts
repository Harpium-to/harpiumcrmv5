'use client';

import { useEffect, useState } from 'react';

import type { AiProvider } from '@/lib/ai/types';

export interface AccountAiModel {
  provider: AiProvider;
  model: string;
}

/**
 * The CRM's provider and model (Configurações › IA), for forms that
 * pick a model of the same provider — the agent's own model. null
 * while loading, or when the CRM has no AI set up.
 */
export function useAccountAiModel(): AccountAiModel | null {
  const [value, setValue] = useState<AccountAiModel | null>(null);
  useEffect(() => {
    let cancelled = false;
    void fetch('/api/ai/config')
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { configured?: boolean; provider?: string; model?: string } | null) => {
        if (cancelled || !body?.configured) return;
        if (body.provider !== 'openai' && body.provider !== 'anthropic') return;
        setValue({ provider: body.provider, model: body.model ?? '' });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return value;
}
