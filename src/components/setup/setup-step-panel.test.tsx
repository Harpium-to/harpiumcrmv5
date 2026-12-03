import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

import messages from '../../../messages/pt.json';

import { SetupContext, type SetupContextValue } from '@/hooks/use-setup';
import {
  computeSetup,
  EMPTY_SETUP_STATE,
  type SetupSignals,
  type SetupStepId,
} from '@/lib/setup/steps';

vi.mock('@/hooks/use-auth', () => ({
  useAuth: () => ({ account: { id: 'acct-1', name: 'Clínica Sol' }, accountId: 'acct-1' }),
}));

import {
  FunnelStep,
  SetupStepPanel,
  TeamStep,
  testNumberLabel,
  TestStep,
  WhatsAppStep,
} from './setup-step-panel';

// A step of the list, open in place (Fase 3): what a person reads the
// moment it opens. What happens next (the QR code, the link, "Chegou!")
// needs a browser and is checked there; which step can open, and for
// whom, is in src/lib/setup/steps.test.ts.

const render = (node: React.ReactNode, value?: SetupContextValue) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="pt" messages={messages}>
      {value ? <SetupContext.Provider value={value}>{node}</SetupContext.Provider> : node}
    </NextIntlClientProvider>,
  );

const noop = () => {};

const FUNNEL = { name: 'Pacientes', stages: ['Novo contato', 'Agendamento', 'Consulta realizada'] };

const CONNECTED: SetupSignals = {
  whatsappConnected: true,
  instagramConnected: false,
  pipelines: 1,
  singlePipeline: {
    name: 'Funil de vendas',
    stages: ['Novo lead', 'Qualificado', 'Proposta enviada', 'Negociação', 'Ganho'],
  },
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

describe('the funnel, reviewed in the step', () => {
  it('shows the stages in order, with accept and adjust', () => {
    const html = render(
      <FunnelStep funnel={FUNNEL} done={false} busy={false} onAccept={noop} onContinue={noop} />,
    );
    expect(html).toContain('As etapas do funil “Pacientes”');
    const order = FUNNEL.stages.map((stage) => html.indexOf(stage));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('Está bom assim');
    expect(html).toContain('href="/pipelines"');
    expect(html).toContain('Ajustar as etapas');
    expect(html).not.toContain('Continuar');
  });

  it('once accepted it says so and offers the way on', () => {
    const html = render(
      <FunnelStep funnel={FUNNEL} done busy={false} onAccept={noop} onContinue={noop} />,
    );
    expect(html).toContain('Funil conferido');
    expect(html).toContain('Continuar');
    expect(html).not.toContain('Está bom assim');
  });

  it('cannot be accepted twice while it saves', () => {
    const html = render(
      <FunnelStep funnel={FUNNEL} done={false} busy onAccept={noop} onContinue={noop} />,
    );
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*Está bom assim/);
  });
});

describe('inviting, in the step', () => {
  it('asks what the person will be, an attendant by default, and for nothing else it needs', () => {
    const html = render(<TeamStep done={false} onChanged={noop} onContinue={noop} />);
    expect(html).toContain('O que a pessoa vai ser');
    expect(html).toMatch(/<option value="agent" selected="">Atendente<\/option>/);
    expect(html).toContain('>Administrador<');
    expect(html).toContain('>Visualizador<');
    expect(html).toContain('Atende as conversas e cuida dos clientes');
    expect(html).toContain('Para quem é');
    expect(html).toContain('(opcional)');
    expect(html).toContain('Gerar link de convite');
    // The app invites by link: it says so before the person looks for an e-mail field.
    expect(html).toContain('O convite é um link');
    expect(html).not.toContain('type="email"');
  });

  it('with someone already invited, it says so and still lets another one in', () => {
    const html = render(<TeamStep done onChanged={noop} onContinue={noop} />);
    expect(html).toContain('Convite criado');
    expect(html).toContain('Continuar');
    expect(html).toContain('Gerar link de convite');
  });
});

describe('the first message, waited for in the step', () => {
  it('asks for a message from another phone and waits', () => {
    const html = render(<TestStep done={false} onOpened={noop} />);
    expect(html).toContain('Pegue outro celular');
    expect(html).toContain('para o número que você conectou');
    expect(html).toContain('Esperando a mensagem chegar…');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('Chegou!');
  });

  it('says "Chegou!" and opens the Inbox once the CRM has the message', () => {
    const html = render(<TestStep done onOpened={noop} />);
    expect(html).toContain('Chegou!');
    expect(html).toContain('href="/inbox"');
    expect(html).toContain('Abrir a Caixa de entrada');
    expect(html).not.toContain('Esperando');
  });

  it('writes the number the way people read it', () => {
    expect(testNumberLabel('5563999990000')).toBe('(63) 99999-0000');
    expect(testNumberLabel('556332221100')).toBe('(63) 3222-1100');
    // A number from elsewhere keeps its digits, with the plus.
    expect(testNumberLabel('351912345678')).toBe('+351912345678');
  });
});

describe('WhatsApp, connected in the step', () => {
  it('opens checking how this CRM connects, before offering anything', () => {
    const html = render(<WhatsAppStep done={false} onChanged={noop} onContinue={noop} />);
    expect(html).toContain('Vendo como está o WhatsApp deste CRM…');
    expect(html).not.toContain('Continuar');
  });
});

describe('the panel of a step', () => {
  const setup = computeSetup(CONNECTED, EMPTY_SETUP_STATE, { role: 'owner', viaAgency: false });
  const value: SetupContextValue = {
    setup,
    celebrating: false,
    dismissCelebration: noop,
    saving: null,
    act: async () => {},
    openStep: null,
    setOpenStep: noop,
    refresh: async () => {},
    advance: async () => {},
  };
  const panel = (id: SetupStepId, over: Partial<SetupContextValue> = {}) =>
    render(<SetupStepPanel step={setup.steps.find((s) => s.id === id)!} />, { ...value, ...over });

  it('the funnel step reviews the funnel the list brought', () => {
    const html = panel('funil');
    expect(html).toContain('As etapas do funil “Funil de vendas”');
    expect(html).toContain('Negociação');
  });

  it('the funnel step waits while its own answer is saved, not another step’s', () => {
    expect(panel('funil', { saving: 'funil' })).toMatch(/disabled=""[^>]*>.*Está bom assim/);
    expect(panel('funil', { saving: 'equipe' })).not.toMatch(/disabled=""[^>]*>.*Está bom assim/);
  });

  it('each of the four steps has something to show', () => {
    for (const id of ['whatsapp', 'funil', 'equipe', 'teste'] as const) {
      expect(panel(id)).not.toBe('');
    }
  });

  it('a step that is not done in the list has no panel', () => {
    expect(panel('respostas')).toBe('');
  });
});
