import { describeSetup, loadSetupFor } from '../primeiros-passos'
import type { ToolDef } from '../types'

// ============================================================
// "O que falta configurar?" — the CRM's first-steps list, in words
// (docs/plano-primeiros-passos.md, Fase 5).
// ============================================================

const primeirosPassos: ToolDef = {
  name: 'primeiros_passos',
  label: 'Viu os primeiros passos',
  risk: 'leitura',
  minRole: 'viewer',
  description:
    'A lista de primeiros passos deste CRM: o que já está configurado, o que falta (e por quê, em quanto tempo, em que tela) e o que ficou para depois — para responder "o que falta configurar?" e guiar a pessoa no próximo passo.',
  parameters: { type: 'object', properties: {} },
  async run(ctx) {
    return describeSetup(await loadSetupFor(ctx))
  },
}

export const SETUP_TOOLS: ToolDef[] = [primeirosPassos]
