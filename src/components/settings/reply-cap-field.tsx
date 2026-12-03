'use client';

import { OptionSelect } from '@/components/agenda/option-select';
import { Input } from '@/components/ui/input';

const NONE = 'sem-limite';
const SOME = 'ate';

/**
 * "Sem limite" or "Até N respostas por conversa" (1–20). The anti-loop
 * rule (090) applies either way, so "Sem limite" is safe to offer.
 */
export function ReplyCapField({
  id,
  value,
  onChange,
  disabled,
}: {
  id?: string;
  value: number | null;
  onChange: (value: number | null) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center gap-2">
      <OptionSelect
        value={value === null ? NONE : SOME}
        onChange={(next) => onChange(next === NONE ? null : (value ?? 10))}
        options={[
          { value: NONE, label: 'Sem limite' },
          { value: SOME, label: 'Até…' },
        ]}
        ariaLabel="Limite de respostas por conversa"
        disabled={disabled}
        className="w-36"
      />
      {value !== null ? (
        <Input
          id={id}
          type="number"
          min={1}
          max={20}
          value={value}
          onChange={(e) => onChange(Math.min(20, Math.max(1, Number(e.target.value) || 1)))}
          disabled={disabled}
          className="w-20"
          aria-label="Número máximo de respostas"
        />
      ) : null}
    </div>
  );
}
