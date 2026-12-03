'use client';

import { OptionSelect } from '@/components/agenda/option-select';
import { Switch } from '@/components/ui/switch';
import { REPLY_DELAY_OPTIONS } from '@/lib/ai/reply-parts';

export interface ReplyStyle {
  splitReplies: boolean;
  replyDelaySeconds: number;
  showTyping: boolean;
}

/** What a new agent starts with: more natural than the old defaults. */
export const NEW_AGENT_REPLY_STYLE: ReplyStyle = {
  splitReplies: true,
  replyDelaySeconds: 5,
  showTyping: true,
};

/**
 * "Jeito de responder" (090): split long replies, wait before replying
 * (the same time the inbox gives to cancel), and "digitando…" on the
 * customer's WhatsApp. Shared by Configurações › IA and the agent form.
 */
export function ReplyStyleFields({
  value,
  onChange,
  disabled,
}: {
  value: ReplyStyle;
  onChange: (next: ReplyStyle) => void;
  disabled?: boolean;
}) {
  const set = (patch: Partial<ReplyStyle>) => onChange({ ...value, ...patch });
  const delayOptions = REPLY_DELAY_OPTIONS.map((s) => ({
    value: String(s),
    label: s === 0 ? 'Na hora' : `${s} segundos`,
  }));
  // A value saved outside the list (the API accepts 0–30) still shows.
  if (!delayOptions.some((o) => o.value === String(value.replyDelaySeconds))) {
    delayOptions.push({ value: String(value.replyDelaySeconds), label: `${value.replyDelaySeconds} segundos` });
  }

  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      <p className="text-sm font-medium text-foreground">Jeito de responder</p>

      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-foreground">Dividir respostas longas</p>
          <p className="text-xs text-muted-foreground">
            Manda em até 4 mensagens curtas, uma depois da outra, como uma pessoa no WhatsApp.
          </p>
        </div>
        <Switch
          checked={value.splitReplies}
          onCheckedChange={(checked) => set({ splitReplies: checked })}
          disabled={disabled}
          aria-label="Dividir respostas longas"
        />
      </div>

      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-foreground">Esperar antes de responder</p>
          <p className="text-xs text-muted-foreground">
            A resposta aparece na conversa com Cancelar e Assumir durante esse tempo. Se o cliente mandar
            outra mensagem enquanto isso, a IA responde tudo de uma vez.
          </p>
        </div>
        <OptionSelect
          value={String(value.replyDelaySeconds)}
          onChange={(next) => set({ replyDelaySeconds: Number(next) })}
          options={delayOptions}
          ariaLabel="Esperar antes de responder"
          disabled={disabled}
          className="w-36 shrink-0"
        />
      </div>

      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-foreground">Mostrar “digitando…”</p>
          <p className="text-xs text-muted-foreground">
            Aparece no WhatsApp do cliente enquanto a resposta não sai. Na API oficial, a mensagem do
            cliente também fica marcada como lida.
          </p>
        </div>
        <Switch
          checked={value.showTyping}
          onCheckedChange={(checked) => set({ showTyping: checked })}
          disabled={disabled}
          aria-label="Mostrar digitando"
        />
      </div>
    </div>
  );
}
