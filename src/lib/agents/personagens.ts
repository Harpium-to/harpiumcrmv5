/**
 * The agents' own 3D characters, so an agent without an uploaded photo
 * still has a face instead of an icon. Original Harpium characters: the
 * pictures live in `public/agentes/`.
 *
 * Adding one is a picture in that folder and a line here. An agent with
 * no photo gets the character of its department; a department without
 * one keeps its job icon.
 */
export interface Personagem {
  id: string
  nome: string
  url: string
  /** The departments (`agents.department`) it stands for by default. */
  departments: string[]
}

export const PERSONAGENS: Personagem[] = [
  { id: 'bia', nome: 'Bia', url: '/agentes/bia.png', departments: ['vendas'] },
  { id: 'leo', nome: 'Léo', url: '/agentes/leo.png', departments: ['prospeccao'] },
]

/** The character an agent without a photo wears, or null to keep the icon. */
export function personagemPadrao(agent: { department?: string | null }): Personagem | null {
  if (!agent.department) return null
  return PERSONAGENS.find((p) => p.departments.includes(agent.department as string)) ?? null
}

/** Whether this picture is one of the characters (not an uploaded photo). */
export function ehPersonagem(url: string | null | undefined): boolean {
  return !!url && PERSONAGENS.some((p) => p.url === url)
}
