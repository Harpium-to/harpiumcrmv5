import { AUTOMATION_GUIDE } from './guia'

// ============================================================
// A3 — "Descreva o que você quer" (docs/plano-crm-dia-a-dia.md).
//
// The model reads the request plus the CRM's map and answers with ONE
// JSON object in the guide's format. The code then checks every id
// against the CRM (buildDraft, shared with Harpi) and shows the result
// in words. Nothing is saved until the person presses "Criar".
// ============================================================

export interface ModelAnswer {
  nome?: string
  descricao?: string
  gatilho?: { tipo: string; config?: Record<string, unknown> }
  passos?: unknown[]
  perguntas?: string[]
}

export const PEDIDO_INSTRUCTIONS = `Você monta automações do Harpium CRM a partir do que a pessoa da equipe pede, em português do Brasil.

Responda SOMENTE com um objeto JSON, sem texto antes ou depois, neste formato:
{"nome": "…", "descricao": "uma frase", "gatilho": {"tipo": "…", "config": {…}}, "passos": [ … ], "perguntas": [ … ]}

Regras:
- Use só os gatilhos e passos do guia abaixo, no formato dele.
- Use os ids (uuid) exatamente como estão no MAPA. Nunca invente um id. Etiquetas podem ir pelo nome.
- Se faltar algo que só a pessoa sabe (qual etapa, qual etiqueta, qual modelo aprovado na API oficial, para quem avisar), NÃO adivinhe: escreva 1 a 3 perguntas curtas em "perguntas" e monte o resto do jeito mais provável.
- Sem nada faltando, "perguntas" é [].
- Textos para o cliente: curtos, naturais, sem exagero de emoji, com {{ contato.primeiro_nome }} quando fizer sentido.
- Follow-up ("se não responder…"): gatilho customer_silent, mensagens separadas por esperas.
- "nome" com no máximo 60 caracteres.

GUIA:
${AUTOMATION_GUIDE}`

/** The system prompt: instructions, the CRM's map and, to change one, the automation as it is. */
export function pedidoSystemPrompt(map: string, current: ModelAnswer | null): string {
  const parts = [PEDIDO_INSTRUCTIONS, '', 'MAPA DO CRM:', map]
  if (current) {
    parts.push(
      '',
      'AUTOMAÇÃO ATUAL (a pessoa quer mudar esta; devolva a versão completa nova, no mesmo formato):',
      JSON.stringify(current),
    )
  }
  return parts.join('\n')
}

/** The first JSON object in a model's text, or null. Tolerates ```json fences and prose around it. */
export function parseModelJson(text: string): ModelAnswer | null {
  const raw = String(text ?? '')
  const start = raw.indexOf('{')
  if (start < 0) return null
  // Walk to the matching brace, minding strings.
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        try {
          const parsed = JSON.parse(raw.slice(start, i + 1)) as unknown
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as ModelAnswer) : null
        } catch {
          return null
        }
      }
    }
  }
  return null
}

/** Questions as the screen shows them: strings, trimmed, at most 3. */
export function cleanQuestions(q: unknown): string[] {
  if (!Array.isArray(q)) return []
  return q
    .map((x) => String(x ?? '').trim())
    .filter(Boolean)
    .slice(0, 3)
    .map((x) => x.slice(0, 200))
}

/** A stored automation (tree with branches) in the model's format. */
export function toModelSteps(
  steps: { step_type: string; step_config?: Record<string, unknown>; branches?: { yes?: unknown[]; no?: unknown[] } }[],
): unknown[] {
  return steps.map((s) => {
    const out: Record<string, unknown> = { tipo: s.step_type, config: s.step_config ?? {} }
    if (s.step_type === 'condition') {
      out.sim = toModelSteps((s.branches?.yes ?? []) as typeof steps)
      out.nao = toModelSteps((s.branches?.no ?? []) as typeof steps)
    }
    return out
  })
}
