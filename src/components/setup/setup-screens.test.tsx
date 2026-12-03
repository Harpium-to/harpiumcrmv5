import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

import messages from '../../../messages/pt.json';

import { SetupContext, type SetupContextValue } from '@/hooks/use-setup';
import {
  computeSetup,
  EMPTY_SETUP_STATE,
  type SetupSignals,
  type SetupState,
  type SetupViewer,
} from '@/lib/setup/steps';

import { EMPTY_WELCOME_ANSWERS, type WelcomeStatus } from '@/lib/setup/welcome';

import { SetupCard } from './setup-card';
import { SetupHelp } from './setup-help';
import { nextStepId } from './setup-steps';

// The three places the first-steps list shows, rendered from the real
// rules with sample CRMs. What a step is and when it is done is tested
// in src/lib/setup/steps.test.ts; this is about what a person reads.

const NEW: SetupSignals = {
  whatsappConnected: false,
  instagramConnected: false,
  pipelines: 0,
  singlePipeline: null,
  dealsMoved: false,
  members: 1,
  pendingInvites: 0,
  customerMessage: false,
  activeAutomations: 0,
  hasLeads: false,
  leadSourceOn: false,
  calendarReady: false,
  aiReady: false,
  quickReplies: 0,
  teams: 0,
};

const SEEDED_FUNNEL: SetupSignals = {
  ...NEW,
  whatsappConnected: true,
  pipelines: 1,
  singlePipeline: {
    name: 'Funil de vendas',
    stages: ['Novo lead', 'Qualificado', 'Proposta enviada', 'Negociação', 'Ganho'],
  },
};

const OWNER: SetupViewer = { role: 'owner', viaAgency: false };
const AGENT: SetupViewer = { role: 'agent', viaAgency: false };
const AGENCY_READ: SetupViewer = { role: 'viewer', viaAgency: true };

function context(
  signals: SetupSignals | null,
  viewer: SetupViewer = OWNER,
  state: SetupState = EMPTY_SETUP_STATE,
  extra: Partial<SetupContextValue> = {},
): SetupContextValue {
  return {
    setup: signals ? computeSetup(signals, state, viewer) : null,
    celebrating: false,
    dismissCelebration: () => {},
    saving: null,
    act: async () => {},
    ...extra,
  };
}

const render = (value: SetupContextValue, node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="pt" messages={messages}>
      <SetupContext.Provider value={value}>{node}</SetupContext.Provider>
    </NextIntlClientProvider>,
  );

describe('SetupCard (Painel)', () => {
  it('renders nothing without a list: before migration 083, or while it loads', () => {
    expect(render(context(null), <SetupCard />)).toBe('');
  });

  it('renders nothing for a CRM that is already set up', () => {
    const ready: SetupSignals = {
      ...SEEDED_FUNNEL,
      dealsMoved: true,
      members: 2,
      customerMessage: true,
    };
    expect(render(context(ready), <SetupCard />)).toBe('');
  });

  it('a new CRM reads 0 de 4, with the four essentials and a button each', () => {
    const html = render(context(NEW), <SetupCard />);
    expect(html).toContain('Primeiros passos');
    expect(html).toContain('0 de 4 prontos');
    expect(html).toContain('uns 12 min para terminar');
    for (const title of [
      'Conectar o WhatsApp',
      'Conferir o funil',
      'Convidar a equipe',
      'Fazer um teste',
    ]) {
      expect(html).toContain(title);
    }
    expect(html).toContain('href="/settings?tab=whatsapp"');
    expect(html).toContain('href="/pipelines"');
    expect(html).toContain('href="/settings?tab=members"');
    expect(html).toContain('href="/inbox"');
    // Every essential can be declined, and the list can be hidden.
    expect(html.match(/Deixar para depois/g)).toHaveLength(4);
    expect(html).toContain('Ocultar esta lista');
  });

  it('the test says it comes after WhatsApp until WhatsApp is connected', () => {
    expect(render(context(NEW), <SetupCard />)).toContain('Faça depois de: Conectar o WhatsApp');
    expect(render(context(SEEDED_FUNNEL), <SetupCard />)).not.toContain('Faça depois de');
  });

  it('a done step loses its button and its "leave for later"', () => {
    const html = render(context(SEEDED_FUNNEL), <SetupCard />);
    expect(html).toContain('1 de 4 prontos');
    expect(html).not.toContain('href="/settings?tab=whatsapp"');
    expect(html.match(/Deixar para depois/g)).toHaveLength(3);
  });

  it('offers "Já está bom assim" only when there is a funnel to accept', () => {
    expect(render(context(NEW), <SetupCard />)).not.toContain('Já está bom assim');
    expect(render(context(SEEDED_FUNNEL), <SetupCard />)).toContain('Já está bom assim');
  });

  it('what was left for later moves under its own heading and out of the count', () => {
    const html = render(
      context(NEW, OWNER, { ...EMPTY_SETUP_STATE, skipped: ['equipe'] }),
      <SetupCard />,
    );
    expect(html).toContain('0 de 3 prontos');
    expect(html).toContain('Deixei para depois');
    // Folded: the step itself is not on screen until the heading is opened.
    expect(html).not.toContain('Convidar a equipe');
  });

  it('the recommended steps are there, folded', () => {
    const html = render(context(NEW), <SetupCard />);
    expect(html).toContain('Depois, para aproveitar mais');
    expect(html).not.toContain('Colocar a IA para responder');
  });

  it('the agency on read-only consent sees the list and nothing to change', () => {
    const html = render(context(NEW, AGENCY_READ), <SetupCard />);
    expect(html).toContain('0 de 4 prontos');
    expect(html).not.toContain('Deixar para depois');
    expect(html).not.toContain('Ocultar esta lista');
    expect(html).toContain('Só o dono e os administradores alteram esta lista.');
  });

  it('an attendant gets no card', () => {
    expect(render(context(NEW, AGENT), <SetupCard />)).toBe('');
  });

  it('celebrates when told to, instead of the list', () => {
    const html = render(context(NEW, OWNER, EMPTY_SETUP_STATE, { celebrating: true }), <SetupCard />);
    expect(html).toContain('Seu CRM está pronto');
    expect(html).not.toContain('Conectar o WhatsApp');
  });
});

describe('SetupHelp (Ajuda › Primeiros passos)', () => {
  const FALLBACK = <p>passos escritos</p>;

  it('shows the written steps when there is no list', () => {
    expect(render(context(null), <SetupHelp fallback={FALLBACK} />)).toContain('passos escritos');
  });

  it('shows every step, the recommended ones open', () => {
    const html = render(context(NEW), <SetupHelp fallback={FALLBACK} />);
    expect(html).not.toContain('passos escritos');
    expect(html).toContain('Conectar o WhatsApp');
    expect(html).toContain('Colocar a IA para responder');
    expect(html).toContain('Cadastrar respostas rápidas');
  });

  it('a step left for later is still here, with the way back', () => {
    const html = render(
      context(NEW, OWNER, { ...EMPTY_SETUP_STATE, skipped: ['equipe'] }),
      <SetupHelp fallback={FALLBACK} />,
    );
    expect(html).toContain('Convidar a equipe');
    expect(html).toContain('Retomar');
  });

  it('a hidden list can be shown again from here', () => {
    const hidden = { ...EMPTY_SETUP_STATE, hiddenAt: '2026-12-03T12:00:00Z' };
    expect(render(context(NEW, OWNER, hidden), <SetupHelp fallback={FALLBACK} />)).toContain(
      'Mostrar no Painel de novo',
    );
    expect(render(context(NEW), <SetupHelp fallback={FALLBACK} />)).not.toContain(
      'Mostrar no Painel de novo',
    );
  });

  it('an attendant sees their own steps and no admin step', () => {
    const html = render(context(NEW, AGENT), <SetupHelp fallback={FALLBACK} />);
    expect(html).toContain('Fazer um teste');
    expect(html).toContain('Cadastrar respostas rápidas');
    expect(html).not.toContain('Convidar a equipe');
    expect(html).not.toContain('Conectar o WhatsApp</span>');
    expect(html).not.toContain('Deixar para depois');
  });

  it('says so once the essentials are done', () => {
    const done = { ...EMPTY_SETUP_STATE, essentialsDoneAt: '2026-12-03T12:00:00Z' };
    const html = render(context(SEEDED_FUNNEL, OWNER, done), <SetupHelp fallback={FALLBACK} />);
    expect(html).toContain('O essencial deste CRM está pronto.');
  });
});

describe('the welcome questions in the list (Fase 2)', () => {
  const FALLBACK = <p>passos escritos</p>;
  const withWelcome = (status: WelcomeStatus): SetupState => ({
    ...EMPTY_SETUP_STATE,
    welcome: { status, answers: EMPTY_WELCOME_ANSWERS },
  });

  it('a new CRM reads 0 de 5, and the questions are the step to do now', () => {
    const html = render(context(NEW, OWNER, withWelcome('later')), <SetupCard />);
    expect(html).toContain('0 de 5 prontos');
    expect(html).toContain('Conferir os dados da empresa');
    expect(html).toContain('href="/boas-vindas"');
    expect(html).toContain('Responder');
    expect(nextStepId(computeSetup(NEW, withWelcome('later'), OWNER).steps)).toBe('empresa');
  });

  it('once answered, Ajuda offers to answer again', () => {
    const html = render(context(NEW, OWNER, withWelcome('done')), <SetupHelp fallback={FALLBACK} />);
    expect(html).toContain('Refazer as perguntas');
    expect(html).toContain('href="/boas-vindas"');
  });

  it('a CRM from before the welcome has no such step, but can answer from Ajuda', () => {
    const state = withWelcome('exempt');
    expect(render(context(NEW, OWNER, state), <SetupCard />)).toContain('0 de 4 prontos');
    const html = render(context(NEW, OWNER, state), <SetupHelp fallback={FALLBACK} />);
    expect(html).not.toContain('Conferir os dados da empresa');
    expect(html).toContain('Responder as perguntas');
  });

  it('while the questions are a step, there is no second way in', () => {
    const html = render(context(NEW, OWNER, withWelcome('later')), <SetupHelp fallback={FALLBACK} />);
    expect(html).not.toContain('Refazer as perguntas');
    expect(html).not.toContain('Responder as perguntas');
  });

  it('an attendant is never offered the questions', () => {
    for (const status of ['open', 'done', 'exempt'] as const) {
      const html = render(context(NEW, AGENT, withWelcome(status)), <SetupHelp fallback={FALLBACK} />);
      expect(html).not.toContain('/boas-vindas');
    }
  });

  it('without migration 084 nothing about the welcome shows', () => {
    const html = render(context(NEW), <SetupHelp fallback={FALLBACK} />);
    expect(html).not.toContain('/boas-vindas');
  });
});

describe('the step to do now', () => {
  it('is the first one that can be acted on', () => {
    expect(nextStepId(computeSetup(NEW, EMPTY_SETUP_STATE, OWNER).steps)).toBe('whatsapp');
    expect(nextStepId(computeSetup(SEEDED_FUNNEL, EMPTY_SETUP_STATE, OWNER).steps)).toBe('funil');
  });

  it('is the waiting step only when nothing else is left', () => {
    // An attendant in a CRM without WhatsApp: the test is all there is.
    const agent = computeSetup(NEW, EMPTY_SETUP_STATE, AGENT);
    expect(nextStepId(agent.steps.filter((s) => s.group === 'essencial'))).toBe('teste');
  });

  it('is nothing when everything is done or declined', () => {
    expect(nextStepId([])).toBeNull();
  });
});
