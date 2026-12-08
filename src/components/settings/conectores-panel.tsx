'use client';

import { useCallback, useEffect, useState } from 'react';
import { Database, Play, ShieldCheck } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { SettingsPanelHead } from './settings-panel-head';

interface Campo {
  nome: string;
  descricao: string;
  obrigatorio?: boolean;
}

interface Conector {
  id: string;
  slug: string;
  nome: string;
  descricao: string;
  dominio: string;
  campos: Campo[];
  passos: unknown;
  ativo: boolean;
  consentimento_em: string | null;
  consentimento_nome: string | null;
  temLogin: boolean;
}

interface Acesso {
  id: string;
  conector_nome: string;
  origem: 'agente' | 'teste';
  ok: boolean;
  erro: string | null;
  duracao_ms: number | null;
  created_at: string;
}

interface Estado {
  disponivel: boolean;
  instalado: boolean;
  podeMontar: boolean;
  podeAutorizar: boolean;
  textoAutorizacao: string;
  conectores: Conector[];
  acessos: Acesso[];
}

interface Rascunho {
  id: string | null;
  nome: string;
  slug: string;
  descricao: string;
  dominio: string;
  campos: string;
  passos: string;
  usuario: string;
  senha: string;
  limparLogin: boolean;
  temLogin: boolean;
}

/** What a new connector starts from: a login, a search, a read. */
const EXEMPLO_CAMPOS = [{ nome: 'paciente', descricao: 'nome do paciente' }];
const EXEMPLO_PASSOS = [
  { acao: 'abrir', url: 'https://app.sistema.com.br/login' },
  {
    acao: 'se_existir',
    seletor: '#usuario',
    passos: [
      { acao: 'preencher', seletor: '#usuario', valor: '{{usuario}}' },
      { acao: 'preencher', seletor: '#senha', valor: '{{senha}}' },
      { acao: 'clicar', seletor: 'button[type=submit]' },
    ],
  },
  { acao: 'abrir', url: 'https://app.sistema.com.br/agenda?busca={{paciente}}' },
  { acao: 'esperar', seletor: 'table' },
  { acao: 'ler_tabela', seletor: 'table', nome: 'agendamentos' },
];

const json = (v: unknown) => JSON.stringify(v, null, 2);

function novoRascunho(c?: Conector): Rascunho {
  return {
    id: c?.id ?? null,
    nome: c?.nome ?? '',
    slug: c?.slug ?? '',
    descricao: c?.descricao ?? '',
    dominio: c?.dominio ?? '',
    campos: json(c ? c.campos : EXEMPLO_CAMPOS),
    passos: json(c ? c.passos : EXEMPLO_PASSOS),
    usuario: '',
    senha: '',
    limparLogin: false,
    temLogin: c?.temLogin ?? false,
  };
}

async function chamar(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    cache: 'no-store',
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${res.status}`);
  return body;
}

/**
 * Configurações › Sistemas (docs/plano-agente-autonomo.md, Fase 5): the
 * read-only lookups the agents make in the company's own system. The
 * agency builds them, the owner authorises them (LGPD), an admin turns
 * them on, and every access is listed.
 */
export function ConectoresPanel() {
  const t = useTranslations('Conectores');
  const format = useFormatter();
  const [estado, setEstado] = useState<Estado | null>(null);
  const [rascunho, setRascunho] = useState<Rascunho | null>(null);
  const [aberto, setAberto] = useState<{ id: string; modo: 'autorizar' | 'testar' } | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const carregar = useCallback(async () => {
    try {
      setEstado((await chamar('/api/conectores')) as unknown as Estado);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('error'));
    }
  }, [t]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const agir = async (fn: () => Promise<unknown>, ok?: string) => {
    setOcupado(true);
    try {
      await fn();
      if (ok) toast.success(ok);
      await carregar();
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('error'));
      return false;
    } finally {
      setOcupado(false);
    }
  };

  if (!estado) {
    return <SettingsPanelHead title={t('title')} description={t('desc')} />;
  }

  const salvar = async () => {
    if (!rascunho) return;
    const { id, nome, slug, descricao, dominio, campos, passos, usuario, senha, limparLogin } = rascunho;
    const corpo = { nome, slug, descricao, dominio, campos, passos, usuario, senha, limparLogin };
    const done = await agir(
      () =>
        chamar(id ? `/api/conectores/${id}` : '/api/conectores', {
          method: id ? 'PATCH' : 'POST',
          body: JSON.stringify(corpo),
        }),
      t('saved'),
    );
    if (done) setRascunho(null);
  };

  return (
    <div className="space-y-8">
      <SettingsPanelHead
        title={t('title')}
        description={t('desc')}
        action={
          estado.podeMontar && !rascunho && estado.instalado ? (
            <Button size="sm" onClick={() => setRascunho(novoRascunho())}>
              {t('new')}
            </Button>
          ) : null
        }
      />

      {!estado.instalado ? (
        <p className="rounded-xl bg-foreground/5 p-4 text-sm text-muted-foreground">{t('notInstalled')}</p>
      ) : null}
      {estado.instalado && !estado.disponivel ? (
        <p className="rounded-xl bg-foreground/5 p-4 text-sm text-muted-foreground">{t('notConfigured')}</p>
      ) : null}

      {rascunho ? (
        <Editor
          rascunho={rascunho}
          onChange={setRascunho}
          onCancel={() => setRascunho(null)}
          onSave={salvar}
          ocupado={ocupado}
        />
      ) : null}

      {estado.instalado ? (
        <section className="space-y-3">
          {estado.conectores.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('empty')}</p>
          ) : (
            <ul className="space-y-3">
              {estado.conectores.map((c) => (
                <li key={c.id} className="space-y-3 rounded-2xl bg-foreground/5 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 font-medium text-foreground">
                        <Database className="size-4 text-muted-foreground" />
                        {c.nome}
                        <span className="font-mono text-xs text-muted-foreground">{c.slug}</span>
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{c.dominio}</p>
                      {c.descricao ? <p className="mt-1 text-sm text-muted-foreground">{c.descricao}</p> : null}
                      <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
                        <span className="chip" data-active={!!c.consentimento_em}>
                          {c.consentimento_em ? t('authorized') : t('notAuthorized')}
                        </span>
                        <span className="chip">{c.temLogin ? t('withLogin') : t('noLogin')}</span>
                      </div>
                      {c.consentimento_em ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {t('authorizedBy', {
                            nome: c.consentimento_nome ?? '',
                            data: format.dateTime(new Date(c.consentimento_em), { dateStyle: 'short' }),
                          })}
                        </p>
                      ) : null}
                    </div>
                    <label className="flex items-center gap-2 text-sm">
                      <Switch
                        checked={c.ativo}
                        disabled={ocupado || (!c.ativo && !c.consentimento_em)}
                        onCheckedChange={(v) =>
                          void agir(
                            () => chamar(`/api/conectores/${c.id}`, { method: 'PATCH', body: JSON.stringify({ ativo: v }) }),
                            v ? t('on') : t('off'),
                          )
                        }
                      />
                      {c.ativo ? t('on') : t('off')}
                    </label>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {!c.consentimento_em ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setAberto(aberto?.id === c.id && aberto.modo === 'autorizar' ? null : { id: c.id, modo: 'autorizar' })}
                      >
                        <ShieldCheck />
                        {t('authorize')}
                      </Button>
                    ) : null}
                    {c.consentimento_em && (estado.podeMontar || estado.podeAutorizar) ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!estado.disponivel}
                        onClick={() => setAberto(aberto?.id === c.id && aberto.modo === 'testar' ? null : { id: c.id, modo: 'testar' })}
                      >
                        <Play />
                        {t('test')}
                      </Button>
                    ) : null}
                    {estado.podeMontar ? (
                      <Button size="sm" variant="ghost" onClick={() => setRascunho(novoRascunho(c))}>
                        {t('edit')}
                      </Button>
                    ) : null}
                    {c.consentimento_em && estado.podeAutorizar ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={ocupado}
                        onClick={() => {
                          if (!window.confirm(t('revokeConfirm'))) return;
                          void agir(() => chamar(`/api/conectores/${c.id}`, { method: 'PATCH', body: JSON.stringify({ revogar: true }) }));
                        }}
                      >
                        {t('revoke')}
                      </Button>
                    ) : null}
                    {estado.podeMontar || estado.podeAutorizar ? (
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={ocupado}
                        onClick={() => {
                          if (!window.confirm(t('deleteConfirm', { nome: c.nome }))) return;
                          void agir(() => chamar(`/api/conectores/${c.id}`, { method: 'DELETE' }));
                        }}
                      >
                        {t('delete')}
                      </Button>
                    ) : null}
                  </div>

                  {aberto?.id === c.id && aberto.modo === 'autorizar' ? (
                    <Autorizar
                      texto={estado.textoAutorizacao}
                      podeAutorizar={estado.podeAutorizar}
                      ocupado={ocupado}
                      onConfirm={async (nome) => {
                        const done = await agir(
                          () => chamar(`/api/conectores/${c.id}`, { method: 'PATCH', body: JSON.stringify({ autorizar: { nome } }) }),
                          t('authorized'),
                        );
                        if (done) setAberto(null);
                      }}
                    />
                  ) : null}
                  {aberto?.id === c.id && aberto.modo === 'testar' ? (
                    <Testar conector={c} onDone={() => void carregar()} />
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-muted-foreground">{t('agentHint')}</p>
        </section>
      ) : null}

      {estado.instalado ? (
        <section className="space-y-3">
          <h3 className="text-sm font-semibold text-foreground">{t('log')}</h3>
          {estado.acessos.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('logEmpty')}</p>
          ) : (
            <ul className="divide-y divide-border/60 text-sm">
              {estado.acessos.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <span className="w-28 shrink-0 text-xs text-muted-foreground">
                    {format.dateTime(new Date(a.created_at), { dateStyle: 'short', timeStyle: 'short' })}
                  </span>
                  <span className="font-medium text-foreground">{a.conector_nome}</span>
                  <span className="text-xs text-muted-foreground">
                    {a.origem === 'teste' ? t('logTest') : t('logAgent')}
                  </span>
                  <span className={a.ok ? 'text-xs text-emerald-600 dark:text-emerald-400' : 'text-xs text-destructive'}>
                    {a.ok ? t('logOk') : a.erro || t('logError')}
                  </span>
                  {a.duracao_ms !== null ? (
                    <span className="text-xs text-muted-foreground">
                      {format.number(a.duracao_ms / 1000, { maximumFractionDigits: 1 })} s
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}

function Editor({
  rascunho,
  onChange,
  onCancel,
  onSave,
  ocupado,
}: {
  rascunho: Rascunho;
  onChange: (r: Rascunho) => void;
  onCancel: () => void;
  onSave: () => void;
  ocupado: boolean;
}) {
  const t = useTranslations('Conectores');
  const set = (patch: Partial<Rascunho>) => onChange({ ...rascunho, ...patch });
  return (
    <section className="motion-enter space-y-4 rounded-2xl bg-foreground/5 p-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="con-nome">{t('fName')}</Label>
          <Input id="con-nome" value={rascunho.nome} onChange={(e) => set({ nome: e.target.value })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="con-slug">{t('fSlug')}</Label>
          <Input
            id="con-slug"
            value={rascunho.slug}
            placeholder="agenda_clinica"
            onChange={(e) => set({ slug: e.target.value })}
          />
          <p className="text-xs text-muted-foreground">{t('fSlugHint')}</p>
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="con-desc">{t('fDesc')}</Label>
        <Input id="con-desc" value={rascunho.descricao} onChange={(e) => set({ descricao: e.target.value })} />
        <p className="text-xs text-muted-foreground">{t('fDescHint')}</p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="con-dominio">{t('fDomain')}</Label>
        <Input
          id="con-dominio"
          value={rascunho.dominio}
          placeholder="app.sistema.com.br"
          onChange={(e) => set({ dominio: e.target.value })}
        />
        <p className="text-xs text-muted-foreground">
          {t('fDomainHint')} {rascunho.id ? t('domainChangeNote') : null}
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="con-campos">{t('fFields')}</Label>
        <Textarea
          id="con-campos"
          rows={4}
          className="font-mono text-xs"
          value={rascunho.campos}
          onChange={(e) => set({ campos: e.target.value })}
        />
        <p className="text-xs text-muted-foreground">{t('fFieldsHint')}</p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="con-passos">{t('fSteps')}</Label>
        <Textarea
          id="con-passos"
          rows={12}
          className="font-mono text-xs"
          value={rascunho.passos}
          onChange={(e) => set({ passos: e.target.value })}
        />
        <p className="text-xs text-muted-foreground">{t('fStepsHint')}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="con-usuario">{t('fUser')}</Label>
          <Input
            id="con-usuario"
            autoComplete="off"
            value={rascunho.usuario}
            onChange={(e) => set({ usuario: e.target.value })}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="con-senha">{t('fPassword')}</Label>
          <Input
            id="con-senha"
            type="password"
            autoComplete="new-password"
            value={rascunho.senha}
            onChange={(e) => set({ senha: e.target.value })}
          />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{t('fPasswordHint')}</p>
      {rascunho.temLogin ? (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={rascunho.limparLogin} onCheckedChange={(v) => set({ limparLogin: v === true })} />
          {t('fClearLogin')}
        </label>
      ) : null}
      <div className="flex gap-2">
        <Button size="sm" disabled={ocupado} onClick={onSave}>
          {t('save')}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
    </section>
  );
}

function Autorizar({
  texto,
  podeAutorizar,
  ocupado,
  onConfirm,
}: {
  texto: string;
  podeAutorizar: boolean;
  ocupado: boolean;
  onConfirm: (nome: string) => void;
}) {
  const t = useTranslations('Conectores');
  const [nome, setNome] = useState('');
  return (
    <div className="motion-enter space-y-3 rounded-xl border border-border/60 p-3">
      <p className="text-sm font-medium text-foreground">{t('authorizeTitle')}</p>
      <p className="text-sm text-muted-foreground">{texto}</p>
      {podeAutorizar ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-56 flex-1 space-y-1.5">
            <Label htmlFor="con-autoriza">{t('authorizeName')}</Label>
            <Input id="con-autoriza" value={nome} onChange={(e) => setNome(e.target.value)} />
          </div>
          <Button size="sm" disabled={ocupado || nome.trim().length < 3} onClick={() => onConfirm(nome.trim())}>
            {t('authorizeConfirm')}
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t('ownerOnly')}</p>
      )}
    </div>
  );
}

function Testar({ conector, onDone }: { conector: Conector; onDone: () => void }) {
  const t = useTranslations('Conectores');
  const format = useFormatter();
  const [valores, setValores] = useState<Record<string, string>>({});
  const [rodando, setRodando] = useState(false);
  const [saida, setSaida] = useState<{ ok: boolean; texto: string | null; erro: string | null; duracao_ms: number } | null>(
    null,
  );

  const rodar = async () => {
    setRodando(true);
    setSaida(null);
    try {
      const r = await chamar(`/api/conectores/${conector.id}/testar`, {
        method: 'POST',
        body: JSON.stringify({ entrada: valores }),
      });
      setSaida(r as unknown as { ok: boolean; texto: string | null; erro: string | null; duracao_ms: number });
      onDone();
    } catch (err) {
      setSaida({ ok: false, texto: null, erro: err instanceof Error ? err.message : t('error'), duracao_ms: 0 });
    } finally {
      setRodando(false);
    }
  };

  return (
    <div className="motion-enter space-y-3 rounded-xl border border-border/60 p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {(Array.isArray(conector.campos) ? conector.campos : []).map((c) => (
          <div key={c.nome} className="space-y-1.5">
            <Label htmlFor={`con-t-${c.nome}`}>{c.descricao || c.nome}</Label>
            <Input
              id={`con-t-${c.nome}`}
              value={valores[c.nome] ?? ''}
              onChange={(e) => setValores((v) => ({ ...v, [c.nome]: e.target.value }))}
            />
          </div>
        ))}
      </div>
      <Button size="sm" disabled={rodando} onClick={() => void rodar()}>
        <Play />
        {rodando ? t('testRunning') : t('testRun')}
      </Button>
      {saida ? (
        <div className="space-y-1">
          <p className={saida.ok ? 'text-xs text-emerald-600 dark:text-emerald-400' : 'text-xs text-destructive'}>
            {saida.ok
              ? t('testOk', { s: format.number(saida.duracao_ms / 1000, { maximumFractionDigits: 1 }) })
              : `${t('testFail')}: ${saida.erro ?? ''}`}
          </p>
          {saida.texto ? (
            <pre className="max-h-72 overflow-auto rounded-lg bg-foreground/5 p-3 text-xs whitespace-pre-wrap">
              {saida.texto}
            </pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
