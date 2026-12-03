'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Check, Rocket } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'

// ============================================================
// The agency's two clicks on the first steps (Fase 5): a client's
// request for help is resolved, and a CRM that finished its essentials
// while "Em implantação" becomes "Ativo". Both refresh the panel.
// ============================================================

async function send(url: string, method: 'POST' | 'PATCH', body: unknown): Promise<void> {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const json = (await res.json().catch(() => null)) as { error?: string } | null
    throw new Error(json?.error || 'Não deu certo. Tente de novo.')
  }
}

export function ResolveHelpButton({
  accountId,
  requestId,
}: {
  accountId: string
  requestId: string
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)

  async function resolve() {
    setBusy(true)
    try {
      await send(`/api/agencia/crms/${accountId}/pedido-ajuda`, 'POST', { requestId })
      toast.success('Pedido marcado como resolvido.')
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Não deu certo. Tente de novo.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Button size="sm" variant="outline" disabled={busy} onClick={resolve}>
      <Check className="size-4" /> Resolvido
    </Button>
  )
}

export function ActivateCrmButton({ accountId }: { accountId: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)

  async function activate() {
    setBusy(true)
    try {
      await send(`/api/agencia/crms/${accountId}`, 'PATCH', { status: 'active' })
      toast.success('CRM agora está Ativo.')
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Não deu certo. Tente de novo.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Button size="sm" disabled={busy} onClick={activate}>
      <Rocket className="size-4" /> Mudar para Ativo
    </Button>
  )
}
