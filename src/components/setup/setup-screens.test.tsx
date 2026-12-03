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
import { SetupChip } from './setup-chip';
import { SetupHelp } from './setup-help';
import { nextStepId, SetupSteps } from './setup-steps';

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
    openStep: null,
    setOpenStep: () => {},
    refresh: async () => {},
    advance: async () => {},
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
    // Connecting and inviting are done right here (Fase 3): a button
    // that opens the step, not a link to another screen.
    expect(html).not.toContain('href="/settings?tab=whatsapp"');
    expect(html).not.toContain('href="/settings?tab=members"');
    expect(html.match(/aria-controls="passo-/g)).toHaveLength(2);
    // No funnel to review yet, no WhatsApp to test: those still link.
    expect(html).toContain('href="/pipelines"');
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

  it('the funnel is reviewed in the step itself once there is one to accept', () => {
    const empty = render(context(NEW), <SetupCard />);
    expect(empty).toContain('Abrir o funil');
    expect(empty).not.toContain('Já está bom assim');
    const seeded = render(context(SEEDED_FUNNEL), <SetupCard />);
    expect(seeded).toContain('>Conferir<');
    expect(seeded).not.toContain('href="/pipelines"');
    // Accepting moved into the open step: no second way beside the title.
    expect(seeded).not.toContain('Já está bom assim');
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

describe('doing a step without leaving the list (Fase 3)', () => {
  const list = (signals: SetupSignals, viewer: SetupViewer = OWNER) =>
    computeSetup(signals, EMPTY_SETUP_STATE, viewer);
  const steps = (
    setup: ReturnType<typeof computeSetup>,
    props: Partial<React.ComponentProps<typeof SetupSteps>> = {},
  ) =>
    render(
      context(null),
      <SetupSteps
        steps={setup.steps.filter((s) => s.group === 'essencial')}
        canManage={setup.canManage}
        saving={null}
        onAct={() => {}}
        {...props}
      />,
    );

  it('an open step shows its panel under the row, and the button closes it', () => {
    const html = steps(list(NEW), {
      openId: 'whatsapp',
      onOpen: () => {},
      panel: (step) => <p>painel de {step.id}</p>,
    });
    expect(html).toContain('painel de whatsapp');
    expect(html).not.toContain('painel de equipe');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-controls="passo-whatsapp"');
    expect(html).toContain('id="passo-whatsapp"');
    expect(html).toContain('>Fechar<');
  });

  it('a step the CRM ticked while it was open keeps its panel', () => {
    const html = steps(list(SEEDED_FUNNEL), {
      openId: 'whatsapp',
      onOpen: () => {},
      panel: (step) => <p>painel de {step.id}</p>,
    });
    expect(html).toContain('painel de whatsapp');
    expect(html).toContain('Feito');
  });

  it('a step that cannot be done here is never opened, even if asked', () => {
    // A new CRM has no funnel to review: that step is a link.
    const html = steps(list(NEW), {
      openId: 'funil',
      onOpen: () => {},
      panel: (step) => <p>painel de {step.id}</p>,
    });
    expect(html).not.toContain('painel de funil');
    expect(html).toContain('href="/pipelines"');
  });

  it('with WhatsApp connected the test is done here too', () => {
    const html = steps(list(SEEDED_FUNNEL), { onOpen: () => {}, panel: () => null });
    expect(html).toContain('>Fazer o teste<');
    expect(html).not.toContain('href="/inbox"');
  });

  it('a list with no room for a step sends it to the Painel', () => {
    // The chip's popover: same steps, no panel.
    const html = steps(list(NEW), { onOpen: () => {}, dense: true });
    expect(html.match(/href="\/dashboard#primeiros-passos"/g)).toHaveLength(2);
    expect(html).not.toContain('aria-controls="passo-');
  });

  it('without a way to open steps the list is the one from before', () => {
    const html = steps(list(NEW));
    expect(html).toContain('href="/settings?tab=whatsapp"');
    expect(html).toContain('href="/settings?tab=members"');
  });

  it('an attendant only ever gets the test, and only to watch it', () => {
    const setup = list(SEEDED_FUNNEL, AGENT);
    expect(setup.steps.filter((s) => s.inline).map((s) => s.id)).toEqual(['teste']);
  });

  it('the card stays while a step is open, even with the essentials done', () => {
    const done: SetupSignals = { ...SEEDED_FUNNEL, dealsMoved: true, members: 2, customerMessage: true };
    const finished = { ...EMPTY_SETUP_STATE, essentialsDoneAt: '2026-12-03T12:00:00.000Z' };
    expect(render(context(done, OWNER, finished), <SetupCard />)).toBe('');
    // "Chegou!" is on screen: neither the party nor an empty Painel takes it away.
    const held = render(
      context(done, OWNER, finished, { openStep: 'teste', celebrating: true }),
      <SetupCard />,
    );
    expect(held).toContain('Fazer um teste');
    expect(held).not.toContain('Seu CRM está pronto');
  });

  it('the chip in the top bar offers the same steps', () => {
    // Closed, the popover renders nothing but its trigger.
    expect(render(context(NEW), <SetupChip />)).toContain('0/4');
  });

  it('Ajuda opens steps in place as well', () => {
    const html = render(context(NEW), <SetupHelp fallback={null} />);
    expect(html).toContain('aria-controls="passo-whatsapp"');
    expect(html).not.toContain('href="/settings?tab=whatsapp"');
  });
});

describe("Ajuda › each person's welcome (Fase 4)", () => {
  const FALLBACK = <p>passos escritos</p>;

  it('an attendant can see theirs again', () => {
    for (const person of ['seen', 'exempt', 'open'] as const) {
      const html = render(context(NEW, { ...AGENT, person }), <SetupHelp fallback={FALLBACK} />);
      expect(html).toContain('Ver as boas-vindas');
      expect(html).toContain('href="/boas-vindas/equipe"');
    }
  });

  it('not before migration 085, and not for who manages the CRM', () => {
    expect(render(context(NEW, AGENT), <SetupHelp fallback={FALLBACK} />)).not.toContain(
      'Ver as boas-vindas',
    );
    expect(
      render(context(NEW, { ...OWNER, person: 'seen' }), <SetupHelp fallback={FALLBACK} />),
    ).not.toContain('Ver as boas-vindas');
  });
});

describe('"Pedir ajuda da agência" (Fase 5)', () => {
  const steps = (viewer: SetupViewer) => {
    const setup = computeSetup(NEW, EMPTY_SETUP_STATE, viewer);
    return render(
      context(null),
      <SetupSteps
        steps={setup.steps.filter((s) => s.group === 'essencial')}
        canManage={setup.canManage}
        saving={null}
        onAct={() => {}}
        help={setup.help}
      />,
    );
  };

  it('the owner can ask on each pending step; a step already asked about says so', () => {
    const html = steps({ ...OWNER, help: { available: true, asked: ['whatsapp'] } });
    expect(html).toContain('Pedido enviado à agência');
    // whatsapp is asked; equipe, funil and empresa are not.
    expect(html.match(/Pedir ajuda da agência/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it('before migration 086, for an attendant and for the agency there is no button', () => {
    expect(steps(OWNER)).not.toContain('Pedir ajuda da agência');
    expect(steps({ ...AGENT, help: { available: true, asked: [] } })).not.toContain(
      'Pedir ajuda da agência',
    );
    expect(
      steps({ role: 'admin', viaAgency: true, help: { available: true, asked: [] } }),
    ).not.toContain('Pedir ajuda da agência');
  });

  it('in a suspended CRM nobody is offered to ask', () => {
    expect(
      steps({ ...OWNER, readOnly: true, help: { available: true, asked: [] } }),
    ).not.toContain('Pedir ajuda da agência');
  });
});
