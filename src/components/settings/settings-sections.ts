import {
  BellRing,
  Bot,
  CalendarDays,
  Coins,
  Database,
  FileText,
  Headset,
  KeyRound,
  LayoutGrid,
  Palette,
  PlugZap,
  Radar,
  Puzzle,
  Shield,
  ShieldCheck,
  Sparkles,
  Tags,
  User,
  UsersRound,
  Zap,
  type LucideIcon,
} from 'lucide-react';

import { hasMinRole, type AccountRole } from '@/lib/auth/roles';

/**
 * Settings information architecture for the redesigned page.
 *
 * The flat tab strip became a grouped left rail with a new Overview
 * landing. The URL query param stays `?tab=` (deep-linkable, and it
 * keeps the existing links in sidebar.tsx / header.tsx working) — we
 * just map the old values onto the new sections.
 */
export const SETTINGS_SECTIONS = [
  'overview',
  'profile',
  'security',
  'appearance',
  'avisos',
  'extensao',
  'whatsapp',
  'templates',
  'quick-replies',
  'fields',
  'deals',
  'members',
  'atendimento',
  'agenda',
  'radar',
  'sistemas',
  'agencia',
  'assistente',
  'ia',
  'api',
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export const DEFAULT_SECTION: SettingsSection = 'overview';

/** Rail grouping. `adminOnly` items are hidden for non-admins. */
export interface SectionMeta {
  id: SettingsSection;
  label: string;
  icon: LucideIcon;
  group: 'top' | 'account' | 'workspace';
  /** How the whole CRM works (C8): an agent or a viewer never sees it. */
  adminOnly?: boolean;
}

export const SECTION_META: Record<SettingsSection, SectionMeta> = {
  overview: { id: 'overview', label: 'Visão geral', icon: LayoutGrid, group: 'top' },
  profile: { id: 'profile', label: 'Seu perfil', icon: User, group: 'account' },
  security: { id: 'security', label: 'Login e segurança', icon: Shield, group: 'account' },
  appearance: { id: 'appearance', label: 'Aparência', icon: Palette, group: 'account' },
  avisos: { id: 'avisos', label: 'Avisos', icon: BellRing, group: 'account' },
  extensao: { id: 'extensao', label: 'Extensão do Chrome', icon: Puzzle, group: 'account' },
  whatsapp: { id: 'whatsapp', label: 'WhatsApp', icon: PlugZap, group: 'workspace', adminOnly: true },
  templates: { id: 'templates', label: 'Modelos', icon: FileText, group: 'workspace', adminOnly: true },
  'quick-replies': { id: 'quick-replies', label: 'Respostas rápidas', icon: Zap, group: 'workspace' },
  fields: { id: 'fields', label: 'Campos e etiquetas', icon: Tags, group: 'workspace' },
  deals: { id: 'deals', label: 'Negócios e moeda', icon: Coins, group: 'workspace', adminOnly: true },
  members: { id: 'members', label: 'Membros da equipe', icon: UsersRound, group: 'workspace', adminOnly: true },
  atendimento: { id: 'atendimento', label: 'Atendimento e setores', icon: Headset, group: 'workspace', adminOnly: true },
  agenda: { id: 'agenda', label: 'Agenda', icon: CalendarDays, group: 'workspace', adminOnly: true },
  radar: { id: 'radar', label: 'Radar', icon: Radar, group: 'workspace', adminOnly: true },
  sistemas: { id: 'sistemas', label: 'Sistemas', icon: Database, group: 'workspace', adminOnly: true },
  agencia: { id: 'agencia', label: 'Acesso da agência', icon: ShieldCheck, group: 'workspace', adminOnly: true },
  assistente: { id: 'assistente', label: 'Harpi (assistente)', icon: Bot, group: 'workspace' },
  ia: { id: 'ia', label: 'IA: chave e modelo', icon: Sparkles, group: 'workspace', adminOnly: true },
  api: { id: 'api', label: 'Chaves de API', icon: KeyRound, group: 'workspace', adminOnly: true },
};

export const RAIL_GROUPS: { label: string | null; group: SectionMeta['group'] }[] = [
  { label: null, group: 'top' },
  { label: 'Conta', group: 'account' },
  { label: 'Espaço de trabalho', group: 'workspace' },
];

function isSection(value: string | null): value is SettingsSection {
  return !!value && (SETTINGS_SECTIONS as readonly string[]).includes(value);
}

/** Whether this role sees the section (C8). Unknown role: only what is everyone's. */
export function canSeeSection(section: SettingsSection, role: AccountRole | null | undefined): boolean {
  if (!SECTION_META[section].adminOnly) return true;
  return !!role && hasMinRole(role, 'admin');
}

/** The sections this role sees, in rail order. */
export function visibleSections(role: AccountRole | null | undefined): SettingsSection[] {
  return SETTINGS_SECTIONS.filter((s) => canSeeSection(s, role));
}

/**
 * Resolve a raw `?tab=` value to a section. Legacy tabs from the old
 * flat layout collapse onto their new home (Tags + Custom fields → the
 * merged "Fields & tags" section). Anything unknown falls back to the
 * Overview landing.
 */
export function resolveSection(raw: string | null): SettingsSection {
  if (raw === 'tags' || raw === 'custom-fields') return 'fields';
  if (isSection(raw)) return raw;
  return DEFAULT_SECTION;
}
