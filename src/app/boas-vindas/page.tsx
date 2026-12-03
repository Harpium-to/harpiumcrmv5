// ============================================================
// /boas-vindas — the welcome questions (docs/plano-primeiros-passos.md,
// Fase 2).
//
// Full screen, outside the dashboard shell on purpose: no menu, no top
// bar, nothing else to look at until the five questions are answered
// or left for later. The owner of a new CRM is brought here on the
// first entry (hooks/use-setup.tsx); anyone who may answer can come
// back from the first-steps list or from Ajuda.
//
// Who may see what is decided by /api/setup/welcome; signed-out
// visitors are turned away by the proxy.
// ============================================================

import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'

import { WelcomeWizard } from '@/components/setup/welcome-wizard'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Welcome')
  return { title: t('pageTitle') }
}

export default function BoasVindasPage() {
  return <WelcomeWizard />
}
