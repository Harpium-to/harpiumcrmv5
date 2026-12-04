import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

import messages from '../../../messages/pt.json';

import { EMPTY_WELCOME_ANSWERS, type WelcomeData, type WelcomeResult } from '@/lib/setup/welcome';
import { formFromData, WELCOME_STEPS, type WelcomeForm } from '@/lib/setup/welcome-form';

import { WelcomeQuestion, zoneLabel, zoneOptions } from './welcome-questions';
import { WelcomeSummary } from './welcome-summary';

// What a person reads on the welcome screen. What each answer does is
// tested in src/lib/setup/welcome.test.ts and welcome-form.test.ts.

const DATA: WelcomeData = {
  status: 'open',
  company: { name: 'Clínica Sol', niche: 'medical_clinic', currency: 'BRL' },
  timezone: null,
  hours: null,
  answers: EMPTY_WELCOME_ANSWERS,
};

const render = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="pt" messages={messages}>
      {node}
    </NextIntlClientProvider>,
  );

const question = (step: (typeof WELCOME_STEPS)[number], over: Partial<WelcomeForm> = {}) =>
  render(
    <WelcomeQuestion
      step={step}
      form={{ ...formFromData(DATA, 'America/Sao_Paulo'), ...over }}
      currency="BRL"
      onChange={() => {}}
    />,
  );

const checked = (html: string) => (html.match(/aria-checked="true"/g) ?? []).length;

describe('the five questions', () => {
  it('"Confira sua empresa" comes filled in by the agency', () => {
    const html = question('company');
    expect(html).toContain('value="Clínica Sol"');
    expect(html).toMatch(/<option value="medical_clinic" selected="">Clínica médica<\/option>/);
    expect(html).toContain('Brasília (GMT-3)');
    expect(html).toContain('Real (R$)');
  });

  it('a CRM without a segment is asked to choose one', () => {
    expect(question('company', { niche: '' })).toContain('Escolha um segmento');
    expect(question('company')).not.toContain('Escolha um segmento');
  });

  it('"Quando vocês atendem?" suggests segunda a sexta, 8h às 18h', () => {
    const html = question('hours');
    expect(checked(html)).toBe(5);
    expect(html).toContain('value="08:00"');
    expect(html).toContain('value="18:00"');
    expect(html).not.toContain('atravessa a meia-noite');
  });

  it('says when the hours cross midnight', () => {
    expect(question('hours', { opens: '18:00', closes: '02:00' })).toContain('atravessa a meia-noite');
  });

  it('"Quem atende?" starts with nothing chosen, and asks how many only for a team', () => {
    const html = question('team');
    expect(checked(html)).toBe(0);
    expect(html).toContain('Só eu');
    expect(html).toContain('Eu e uma equipe');
    expect(html).not.toContain('Quantas pessoas atendem');
    expect(question('team', { team: 'team' })).toContain('Quantas pessoas atendem');
    expect(question('team', { team: 'solo' })).not.toContain('Quantas pessoas atendem');
  });

  it('"De onde chegam seus clientes?" offers the five origins, WhatsApp ticked', () => {
    const html = question('origins');
    for (const label of ['WhatsApp direto', 'Instagram', 'Formulário do site', 'Anúncios da Meta', 'Quiz']) {
      expect(html).toContain(label);
    }
    expect(checked(html)).toBe(1);
  });

  it('"O que o CRM pode fazer sozinho?" offers the five things', () => {
    const html = question('wants');
    for (const label of [
      'Mensagem de boas-vindas',
      'Aviso fora do horário',
      'Follow-up de quem parou de responder',
      'Agendar horários',
      'IA respondendo primeiro',
    ]) {
      expect(html).toContain(label);
    }
    expect(checked(html)).toBe(2);
  });

  it('warns about the AI only when it was ticked with a message automation', () => {
    const warning = 'a IA não responde enquanto';
    expect(question('wants')).not.toContain(warning);
    expect(question('wants', { wants: ['ia', 'welcome'] })).not.toContain(warning);
    expect(question('wants', { wants: ['ia', 'out_of_office'] })).toContain(warning);
    // The follow-up writes to customers who went quiet: the AI keeps going.
    expect(question('wants', { wants: ['ia', 'follow_up'] })).not.toContain(warning);
  });
});

describe('time zones', () => {
  it('calls Brazil’s zones by the name people use', () => {
    expect(zoneLabel('America/Sao_Paulo')).toBe('Brasília (GMT-3)');
    expect(zoneLabel('America/Manaus')).toBe('Manaus (GMT-4)');
    // What a device in Tocantins reports: kept, and spelled properly.
    expect(zoneLabel('America/Araguaina')).toBe('Araguaína (GMT-3)');
    expect(zoneLabel('Europe/Lisbon')).toMatch(/^Lisbon \(GMT/);
  });

  it('offers Brazil’s zones, plus the one the device is in', () => {
    expect(zoneOptions('America/Sao_Paulo')).toHaveLength(5);
    expect(zoneOptions('Europe/Lisbon')[0]).toBe('Europe/Lisbon');
    expect(zoneOptions('Europe/Lisbon')).toHaveLength(6);
  });
});

describe('"Montei seu CRM assim"', () => {
  const RESULT: WelcomeResult = {
    created: { pipelines: 1, tags: 5, customFields: 4, quickReplies: 6, automations: 2, calendars: 1 },
    overview: {
      pipelines: [{ name: 'Pacientes', stages: ['Novo contato', 'Agendamento', 'Consulta realizada'] }],
      quickReplies: ['Endereço', 'Horários', 'Convênios', 'Valores', 'Estacionamento', 'Retorno'],
      automations: [
        { name: 'Boas-vindas ao novo paciente', active: false },
        { name: 'Fora do horário', active: false },
      ],
      calendars: ['Agenda'],
      hours: { days: [1, 2, 3, 4, 5], opens: '08:00', closes: '18:00' },
      timezone: 'America/Sao_Paulo',
    },
    aiWarning: false,
    prepared: false,
    agencyLevel: 'metrics',
  };

  const summary = (over: Partial<WelcomeResult> = {}) =>
    render(<WelcomeSummary result={{ ...RESULT, ...over }} onStart={() => {}} />);

  it('shows the funnel, the messages, the quick replies, the agenda and the hours', () => {
    const html = summary();
    expect(html).toContain('Montei seu CRM assim');
    expect(html).toContain('Tudo pode ser alterado depois.');
    for (const stage of RESULT.overview.pipelines[0].stages) expect(html).toContain(stage);
    expect(html).toContain('Boas-vindas ao novo paciente');
    expect(html).toContain('Endereço, Horários, Convênios, Valores e mais 2');
    expect(html).toContain('Seg a Sex, das 08:00 às 18:00 · Brasília (GMT-3)');
    expect(html).toContain('Começar');
  });

  it('says the automations are off and where to turn them on', () => {
    const html = summary();
    expect((html.match(/Desligada/g) ?? []).length).toBe(2);
    expect(html).toContain('ligue em Automações quando quiser');
  });

  it('shows one that is already on as on', () => {
    const html = summary({
      overview: { ...RESULT.overview, automations: [{ name: 'Oi da agência', active: true }] },
    });
    expect(html).toContain('Ligada');
    expect(html).not.toContain('ligue em Automações quando quiser');
  });

  it('says what the agency sees, with the way to change it', () => {
    const html = summary();
    expect(html).toContain('A agência vê: Métricas');
    expect(html).toContain('href="/settings?tab=agencia"');
    expect(summary({ agencyLevel: null })).not.toContain('A agência vê');
  });

  it('says so when the agency had prepared the CRM', () => {
    expect(summary({ prepared: true })).toContain('A agência já tinha deixado seu CRM preparado');
  });

  it('repeats the AI warning when both were asked for', () => {
    expect(summary({ aiWarning: true })).toContain('a IA não responde enquanto');
    expect(summary()).not.toContain('a IA não responde enquanto');
  });

  it('names several funnels, and days that are not a run', () => {
    const html = summary({
      overview: {
        ...RESULT.overview,
        pipelines: [
          { name: 'Vendas', stages: ['Novo'] },
          { name: 'Pós-venda', stages: ['Entrega'] },
        ],
        hours: { days: [1, 3, 6], opens: '09:00', closes: '13:00' },
        timezone: null,
      },
    });
    expect(html).toContain('Pós-venda');
    expect(html).toContain('Seg, Qua, Sáb, das 09:00 às 13:00');
  });

  it('a CRM where nothing was built still gets an honest screen', () => {
    const html = summary({
      overview: { pipelines: [], quickReplies: [], automations: [], calendars: [], hours: null, timezone: null },
    });
    expect(html).toContain('Suas respostas foram salvas.');
  });
});
