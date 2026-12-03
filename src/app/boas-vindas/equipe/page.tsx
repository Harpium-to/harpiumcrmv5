// ============================================================
// /boas-vindas/equipe — each person's welcome (docs/plano-primeiros-
// passos.md, Fase 4).
//
// Full screen, like the company's questions next door: three short
// screens for whoever comes in as an attendant or a viewer, and then
// the Caixa de entrada. They are brought here on the first visit
// (hooks/use-setup.tsx) and can come back from Ajuda.
//
// What each person sees is decided by /api/setup/person; signed-out
// visitors are turned away by the proxy (/boas-vindas covers it).
// ============================================================

import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'

import { PersonWelcome } from '@/components/setup/person-welcome'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Welcome')
  return { title: t('pageTitle') }
}

export default function BoasVindasEquipePage() {
  return <PersonWelcome />
}
