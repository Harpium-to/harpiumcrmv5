'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Loader2, Plus, Send, X } from 'lucide-react';
import { toast } from 'sonner';

import { OptionSelect } from '@/components/agenda/option-select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useAccountTags } from '@/hooks/use-account-tags';
import { useAuth } from '@/hooks/use-auth';
import { useMembers, useTeams } from '@/hooks/use-atendimento';
import {
  DEFAULT_WAIT_ALERT_RULE,
  WAIT_MAX_MINUTES,
  WAIT_MIN_MINUTES,
  type WaitAlertLevel,
  type WaitAlertRule,
  type WaitRecipientKind,
  type WaitScopeAssigned,
} from '@/lib/atendimento/regra-espera';
import { formatAlertPhone, normalizeAlertPhone } from '@/lib/atendimento/telefone-aviso';
import { cn } from '@/lib/utils';

import { fetchAlertWhatsapp, type AlertWhatsappState } from './alert-whatsapp-field';

// ============================================================
// Configurações › Atendimento › "Avisar quando o cliente ficar sem
// resposta" (099). The rule in inbox_settings.wait_alert; the
// scheduler warns (src/lib/atendimento/aviso-sem-resposta.ts).
// See docs/plano-alerta-sem-resposta.md §4.1.
// ============================================================

const KIND_LABEL: Record<WaitRecipientKind, string> = {
  responsavel: 'quem atende a conversa',
  gestores: 'os gestores do CRM (dono e admins)',
  gestor_agencia: 'o gestor da agência por este CRM',
  pessoas: 'pessoas escolhidas da equipe',
  numero: 'um número digitado',
};

const ASSIGNED_LABEL: Record<WaitScopeAssigned, string> = {
  todas: 'Todas as conversas',
  com_responsavel: 'Só as que têm responsável',
  sem_responsavel: 'Só as sem responsável',
};

/** The draft keeps what the person typed in a number field. */
type Draft = WaitAlertRule & { phoneText: Record<number, string> };

function toDraft(rule: WaitAlertRule): Draft {
  const phoneText: Record<number, string> = {};
  rule.levels.forEach((lv, i) => {
    if (lv.to.kind === 'numero') phoneText[i] = formatAlertPhone(lv.to.phone);
  });
  return {
    ...structuredClone(rule),
    scope: { assigned: 'todas', team_ids: [], skip_tag_ids: [], ...rule.scope },
    business_hours_only: rule.business_hours_only !== false,
    show_excerpt: rule.show_excerpt !== false,
    phoneText,
  };
}

/** What goes to the API: the typed numbers as digits. */
function fromDraft(d: Draft): WaitAlertRule {
  const { phoneText, ...rule } = d;
  return {
    ...rule,
    levels: rule.levels.map((lv, i) =>
      lv.to.kind === 'numero'
        ? { minutes: lv.minutes, to: { kind: 'numero', phone: normalizeAlertPhone(phoneText[i] ?? '') ?? '' } }
        : lv.to.kind === 'pessoas'
          ? { minutes: lv.minutes, to: { kind: 'pessoas', user_ids: lv.to.user_ids ?? [] } }
          : { minutes: lv.minutes, to: { kind: lv.to.kind } },
    ),
  };
}

export function WaitAlertSettings() {
  const { user, canManageMembers } = useAuth();
  const { members } = useMembers();
  const { teams } = useTeams();
  const { tags } = useAccountTags();

  const [loaded, setLoaded] = useState(false);
  const [available, setAvailable] = useState(true);
  const [saved, setSaved] = useState<WaitAlertRule | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [alerts, setAlerts] = useState<AlertWhatsappState | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/inbox-settings/wait-alert', { cache: 'no-store' });
      const json = (await res.json().catch(() => ({}))) as { available?: boolean; rule?: WaitAlertRule | null };
      setAvailable(res.ok && json.available !== false);
      setSaved(json.rule ?? null);
      setDraft(json.rule ? toDraft(json.rule) : null);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
    void fetchAlertWhatsapp().then(setAlerts);
  }, [load]);

  const editable = canManageMembers;
  const dirty = useMemo(
    () => !!draft && JSON.stringify(fromDraft(draft)) !== JSON.stringify(saved ? fromDraft(toDraft(saved)) : null),
    [draft, saved],
  );

  const people = useMemo(() => members.filter((m) => m.role !== 'viewer'), [members]);
  const tested = useMemo(
    () => new Set((alerts?.numbers ?? []).filter((n) => n.verified_at).map((n) => n.user_id)),
    [alerts],
  );
  const myNumber = alerts?.numbers?.find((n) => n.user_id === user?.id) ?? null;

  async function save(next: WaitAlertRule, quiet = false) {
    setSaving(true);
    try {
      const res = await fetch('/api/inbox-settings/wait-alert', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rule: next }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        warning?: string | null;
        rule?: WaitAlertRule;
        template?: { status?: string } | null;
      };
      if (!res.ok || !json.rule) {
        toast.error(json.error || 'Falha ao salvar o aviso');
        return;
      }
      setSaved(json.rule);
      setDraft(toDraft(json.rule));
      if (json.warning) toast.warning(json.warning);
      else if (json.template && json.template.status && json.template.status !== 'APPROVED') {
        toast.success('Aviso salvo. A Meta está aprovando o modelo; até lá, os avisos ficam só no sino.');
      } else if (!quiet) toast.success(json.rule.enabled ? 'Aviso salvo' : 'Aviso desligado');
      void fetchAlertWhatsapp().then(setAlerts);
    } catch {
      toast.error('Falha ao salvar o aviso');
    } finally {
      setSaving(false);
    }
  }

  function toggle(on: boolean) {
    // What is saved (edits not saved yet stay out of it); the suggestion the first time.
    void save({ ...(saved ?? DEFAULT_WAIT_ALERT_RULE), enabled: on });
  }

  async function sendSample() {
    setTesting(true);
    try {
      const res = await fetch('/api/account/alert-whatsapp/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sample: true }),
      });
      const json = (await res.json().catch(() => ({}))) as { sent?: boolean; error?: string };
      if (res.ok && json.sent) toast.success('Aviso de teste enviado para o seu WhatsApp');
      else toast.error(json.error || 'Não consegui enviar o aviso de teste');
      void fetchAlertWhatsapp().then(setAlerts);
    } catch {
      toast.error('Não consegui enviar o aviso de teste');
    } finally {
      setTesting(false);
    }
  }

  const setLevel = (i: number, patch: Partial<WaitAlertLevel>) =>
    setDraft((d) => (d ? { ...d, levels: d.levels.map((lv, j) => (j === i ? { ...lv, ...patch } : lv)) } : d));

  const header = (
    <div className="flex items-start justify-between gap-3">
      <div>
        <h3 className="text-sm font-semibold text-foreground">Avisar quando o cliente ficar sem resposta</h3>
        <p className="text-xs text-muted-foreground">
          O WhatsApp do próprio CRM manda uma mensagem para quem precisa responder, e o aviso aparece no sino. Só
          recebe no WhatsApp quem tem o número testado em{' '}
          <Link href="/settings?tab=avisos" className="underline underline-offset-2">
            Configurações › Avisos
          </Link>
          .
        </p>
      </div>
      {loaded && available ? (
        <Switch
          checked={!!saved?.enabled}
          disabled={!editable || saving}
          aria-label="Avisar quando o cliente ficar sem resposta"
          onCheckedChange={toggle}
        />
      ) : null}
    </div>
  );

  if (!loaded) {
    return (
      <section className="space-y-3">
        {header}
        <p className="text-sm text-muted-foreground">Carregando…</p>
      </section>
    );
  }
  if (!available) {
    return (
      <section className="space-y-3">
        {header}
        <p className="rounded-md border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
          Este aviso ainda não foi ativado neste servidor.
        </p>
      </section>
    );
  }

  return (
    <section className="space-y-3">
      {header}

      {saved?.enabled && draft ? (
        <div className="space-y-3 rounded-md border border-border p-3">
          {saved.since ? (
            <p className="text-xs text-muted-foreground">
              Ligado em {new Date(saved.since).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}:
              quem já esperava antes disso não gera aviso.
            </p>
          ) : null}
          {draft.levels.map((lv, i) => (
            <div key={i} className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-sm text-foreground">
                <span className="font-medium">{i === 0 ? 'Depois de' : 'Se continuar sem resposta, depois de'}</span>
                <Input
                  type="number"
                  min={WAIT_MIN_MINUTES}
                  max={WAIT_MAX_MINUTES}
                  value={lv.minutes}
                  disabled={!editable}
                  aria-label={`Minutos do nível ${i + 1}`}
                  className="h-8 w-20"
                  onChange={(e) => setLevel(i, { minutes: Math.floor(Number(e.target.value) || 0) })}
                />
                <span>min, avisar</span>
                <div className="min-w-56 flex-1 sm:max-w-xs">
                  <OptionSelect
                    ariaLabel={`Quem recebe o nível ${i + 1}`}
                    value={lv.to.kind}
                    disabled={!editable}
                    onChange={(v) => setLevel(i, { to: { kind: v as WaitRecipientKind, user_ids: [] } })}
                    options={(Object.keys(KIND_LABEL) as WaitRecipientKind[]).map((k) => ({
                      value: k,
                      label: KIND_LABEL[k],
                    }))}
                  />
                </div>
                {i === 1 && editable ? (
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Tirar o segundo aviso"
                    onClick={() => setDraft((d) => (d ? { ...d, levels: d.levels.slice(0, 1) } : d))}
                  >
                    <X className="size-4" />
                  </Button>
                ) : null}
              </div>

              {lv.to.kind === 'responsavel' ? (
                <p className="text-xs text-muted-foreground">Se a conversa não tem responsável, avisa os gestores.</p>
              ) : null}

              {lv.to.kind === 'pessoas' ? (
                <div className="flex flex-wrap gap-1.5" role="group" aria-label={`Pessoas do nível ${i + 1}`}>
                  {people.map((m) => {
                    const on = (lv.to.user_ids ?? []).includes(m.user_id);
                    return (
                      <button
                        key={m.user_id}
                        type="button"
                        aria-pressed={on}
                        disabled={!editable}
                        onClick={() =>
                          setLevel(i, {
                            to: {
                              kind: 'pessoas',
                              user_ids: on
                                ? (lv.to.user_ids ?? []).filter((id) => id !== m.user_id)
                                : [...(lv.to.user_ids ?? []), m.user_id],
                            },
                          })
                        }
                        className={cn(
                          'rounded-full border px-2.5 py-1 text-xs transition-colors',
                          on
                            ? 'border-primary bg-primary/10 text-foreground'
                            : 'border-border text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {m.full_name || m.email || 'Sem nome'}
                        {tested.has(m.user_id) ? ' · WhatsApp' : ''}
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {lv.to.kind === 'numero' ? (
                <div className="space-y-1">
                  <Input
                    type="tel"
                    inputMode="tel"
                    autoComplete="off"
                    placeholder="(11) 99999-1234"
                    aria-label={`Número do nível ${i + 1}`}
                    disabled={!editable}
                    value={draft.phoneText[i] ?? ''}
                    className="max-w-xs"
                    onChange={(e) =>
                      setDraft((d) => (d ? { ...d, phoneText: { ...d.phoneText, [i]: e.target.value } } : d))
                    }
                  />
                  <p className="text-xs text-muted-foreground">
                    O número ganha a etiqueta Equipe: a IA nunca responde para ele.
                  </p>
                </div>
              ) : null}

              {lv.to.kind === 'gestor_agencia' ? (
                <p className="text-xs text-muted-foreground">
                  Se este CRM não tem gestor da agência, avisa os gestores do CRM.
                </p>
              ) : null}
            </div>
          ))}

          {draft.levels.length === 1 && editable ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                setDraft((d) =>
                  d
                    ? {
                        ...d,
                        levels: [
                          ...d.levels,
                          {
                            minutes: Math.min(WAIT_MAX_MINUTES, Math.max(d.levels[0].minutes * 4, 60)),
                            to: { kind: 'gestores' },
                          },
                        ],
                      }
                    : d,
                )
              }
            >
              <Plus className="size-4" />
              Avisar de novo se continuar sem resposta
            </Button>
          ) : null}

          <div className="space-y-2 border-t border-border pt-3">
            <p className="text-sm font-medium text-foreground">Quais conversas</p>
            <div className="max-w-xs">
              <OptionSelect
                ariaLabel="Quais conversas"
                value={draft.scope?.assigned ?? 'todas'}
                disabled={!editable}
                onChange={(v) =>
                  setDraft((d) => (d ? { ...d, scope: { ...d.scope, assigned: v as WaitScopeAssigned } } : d))
                }
                options={(Object.keys(ASSIGNED_LABEL) as WaitScopeAssigned[]).map((k) => ({
                  value: k,
                  label: ASSIGNED_LABEL[k],
                }))}
              />
            </div>
            {teams.some((t) => t.active) ? (
              <ChipPicker
                label="Só destes setores (nenhum marcado: todos)"
                items={teams.filter((t) => t.active).map((t) => ({ id: t.id, name: t.name, color: t.color }))}
                selected={draft.scope?.team_ids ?? []}
                disabled={!editable}
                onChange={(ids) => setDraft((d) => (d ? { ...d, scope: { ...d.scope, team_ids: ids } } : d))}
              />
            ) : null}
            {tags.length > 0 ? (
              <ChipPicker
                label="Ignorar contatos com estas etiquetas"
                items={tags.map((t) => ({ id: t.id, name: t.name, color: t.color }))}
                selected={draft.scope?.skip_tag_ids ?? []}
                disabled={!editable}
                onChange={(ids) => setDraft((d) => (d ? { ...d, scope: { ...d.scope, skip_tag_ids: ids } } : d))}
              />
            ) : null}
            <p className="text-xs text-muted-foreground">
              Contatos com etiqueta “IA nunca responde” (fornecedor, equipe) nunca geram aviso.
            </p>
          </div>

          <div className="space-y-3 border-t border-border pt-3">
            <ToggleRow
              label="Contar só no horário de atendimento"
              hint="Quem escreveu às 23h não está atrasado às 8h01. Usa o horário da empresa (Primeiros passos); sem ele, segunda a sexta, das 8h às 18h."
              checked={draft.business_hours_only !== false}
              disabled={!editable}
              onChange={(v) => setDraft((d) => (d ? { ...d, business_hours_only: v } : d))}
            />
            <ToggleRow
              label="Mostrar o trecho da última mensagem do cliente"
              checked={draft.show_excerpt !== false}
              disabled={!editable}
              onChange={(v) => setDraft((d) => (d ? { ...d, show_excerpt: v } : d))}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            {editable ? (
              <Button type="button" disabled={!dirty || saving} onClick={() => void save(fromDraft(draft))}>
                {saving ? <Loader2 className="size-4 animate-spin" /> : null}
                Salvar
              </Button>
            ) : null}
            {dirty && editable ? (
              <Button type="button" variant="ghost" disabled={saving} onClick={() => setDraft(saved ? toDraft(saved) : null)}>
                Desfazer
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              disabled={testing || !myNumber || !alerts?.provider}
              onClick={() => void sendSample()}
            >
              {testing ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
              Enviar um aviso de teste
            </Button>
          </div>
          <TestHint alerts={alerts} hasNumber={!!myNumber} />
        </div>
      ) : null}

      {!editable ? (
        <p className="text-xs text-muted-foreground">Só o dono e os administradores mudam este aviso.</p>
      ) : null}
    </section>
  );
}

function TestHint({ alerts, hasNumber }: { alerts: AlertWhatsappState | null; hasNumber: boolean }) {
  if (!alerts?.available) return null;
  if (!alerts.provider) {
    return (
      <p className="text-xs text-muted-foreground">
        O WhatsApp do CRM não está conectado: por enquanto os avisos ficam só no sino.
      </p>
    );
  }
  if (!hasNumber) {
    return (
      <p className="text-xs text-muted-foreground">
        Para receber o teste, cadastre o seu WhatsApp em{' '}
        <Link href="/settings?tab=avisos" className="underline underline-offset-2">
          Configurações › Avisos
        </Link>
        .
      </p>
    );
  }
  if (alerts.provider === 'meta' && alerts.template && alerts.template.status !== 'APPROVED') {
    return (
      <p className="text-xs text-muted-foreground">
        Na API oficial, o aviso usa um modelo que a Meta precisa aprovar. Até lá, os avisos ficam só no sino.
      </p>
    );
  }
  return null;
}

function ToggleRow({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div>
        <p className="text-sm text-foreground">{label}</p>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </div>
      <Switch checked={checked} disabled={disabled} aria-label={label} onCheckedChange={onChange} />
    </div>
  );
}

function ChipPicker({
  label,
  items,
  selected,
  disabled,
  onChange,
}: {
  label: string;
  items: { id: string; name: string; color?: string | null }[];
  selected: string[];
  disabled?: boolean;
  onChange: (ids: string[]) => void;
}) {
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
        {items.map((it) => {
          const on = selected.includes(it.id);
          return (
            <button
              key={it.id}
              type="button"
              aria-pressed={on}
              disabled={disabled}
              onClick={() => onChange(on ? selected.filter((id) => id !== it.id) : [...selected, it.id])}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors',
                on
                  ? 'border-primary bg-primary/10 text-foreground'
                  : 'border-border text-muted-foreground hover:text-foreground',
              )}
            >
              {it.color ? <span className="size-2 rounded-full" style={{ backgroundColor: it.color }} /> : null}
              {it.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}
