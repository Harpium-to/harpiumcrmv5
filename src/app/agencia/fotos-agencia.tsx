'use client'

import { useCallback, useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { FlaskConical, Loader2 } from 'lucide-react'

import { LeitorFotosPanel } from '@/components/fotos/leitor-panel'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'

interface TesteResultado {
  total: number
  comFoto: number
  semFoto: number
  erros: number
  referencia: number | null
  acertos: number | null
}

interface AgenciaFotos {
  connected: boolean
  ativo: boolean
  teste_em: string | null
  teste_resultado: TesteResultado | null
  limite_dia: number
}

/**
 * The agency's photo lookup number (Fase 2c, migration 102): link a
 * spare chip, run the 30-contact test, then turn it on as the last
 * resort for CRMs with no connection of their own. super_admin only.
 */
export function FotosAgencia() {
  const t = useTranslations('Fotos.agencia')
  const [info, setInfo] = useState<AgenciaFotos | null>(null)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/agencia/fotos', { cache: 'no-store' })
    if (res.ok) setInfo((await res.json()) as AgenciaFotos)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const runTest = async () => {
    setTesting(true)
    try {
      const res = await fetch('/api/agencia/fotos/teste', { method: 'POST' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? '')
      await load()
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : 'Falha no teste')
    } finally {
      setTesting(false)
    }
  }

  const toggle = async (ativo: boolean) => {
    setSaving(true)
    try {
      const res = await fetch('/api/agencia/fotos', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ativo }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? '')
      toast.success(ativo ? t('useOn') : t('useOff'))
      await load()
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : 'Falha ao salvar')
    } finally {
      setSaving(false)
    }
  }

  const r = info?.teste_resultado
  return (
    <div className="p-4">
      <LeitorFotosPanel
        endpoint="/api/agencia/fotos"
        canManage
        title={t('title')}
        description={t('description')}
        onChange={() => void load()}
        className="border-0 bg-transparent p-0"
      >
        {info?.connected && (
          <div className="motion-enter space-y-3 border-t border-border pt-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <p className="text-sm font-medium">{t('testTitle')}</p>
                <p className="text-xs text-muted-foreground">{t('testHint')}</p>
                <p className="mt-1 text-xs text-foreground">
                  {r
                    ? t('testResult', { comFoto: r.comFoto, total: r.total, semFoto: r.semFoto, erros: r.erros })
                    : t('testNever')}
                </p>
                {r && r.referencia !== null && r.acertos !== null && (
                  <p className="text-xs text-foreground">
                    {t('testReference', { referencia: r.referencia, acertos: r.acertos })}
                  </p>
                )}
                {info.teste_em && (
                  <p className="text-xs text-muted-foreground">
                    {t('testWhen', { when: new Date(info.teste_em).toLocaleString('pt-BR') })}
                  </p>
                )}
              </div>
              <Button variant="outline" size="sm" onClick={runTest} disabled={testing} className="shrink-0">
                {testing ? <Loader2 className="size-4 animate-spin" /> : <FlaskConical className="size-4" />}
                {testing ? t('testRunning') : t('testRun')}
              </Button>
            </div>
            <label className="flex items-start justify-between gap-4">
              <span>
                <span className="block text-sm font-medium">{t('use')}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {t('useHint', { limite: info.limite_dia })}
                </span>
              </span>
              <Switch checked={info.ativo} onCheckedChange={toggle} disabled={saving || !r} />
            </label>
          </div>
        )}
      </LeitorFotosPanel>
    </div>
  )
}
