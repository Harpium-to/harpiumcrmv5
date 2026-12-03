import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

import messages from '../../../messages/pt.json';

import { PersonPlacesStep, PersonReceiveStep, PersonYouStep } from './person-welcome';

// What a new attendant (or viewer) reads on each of the three screens.
// Who gets them, and when, is tested in src/lib/setup/person.test.ts and
// in the routes.

const render = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="pt" messages={messages}>
      {node}
    </NextIntlClientProvider>,
  );

const noop = () => {};

describe('1 — your name and photo', () => {
  it('starts from the name the person signed up with, and offers a photo', () => {
    const html = render(
      <PersonYouStep name="Bia Souza" picture={null} initial="B" disabled={false} onName={noop} onPick={noop} />,
    );
    expect(html).toContain('value="Bia Souza"');
    expect(html).toContain('Seu nome');
    expect(html).toContain('Pôr uma foto');
    expect(html).toContain('PNG, JPG, WEBP ou GIF, até 2 MB');
    expect(html).toContain('accept="image/png,image/jpeg,image/webp,image/gif"');
  });

  it('with a photo already, it offers to change it', () => {
    const html = render(
      <PersonYouStep
        name="Bia"
        picture="https://x.supabase.co/storage/v1/object/public/avatars/u/a.png"
        initial="B"
        disabled={false}
        onName={noop}
        onPick={noop}
      />,
    );
    expect(html).toContain('Trocar a foto');
  });
});

describe('2 — "Receber conversas"', () => {
  it('an attendant sees the switch, on, and how to pause it later', () => {
    const html = render(
      <PersonReceiveStep viewer={false} receives switching={false} readOnly={false} onFlip={noop} />,
    );
    expect(html).toContain('Quero receber conversas');
    expect(html).toContain('as conversas novas também chegam para você');
    expect(html).toContain('menu da sua foto');
    expect(html).toContain('role="switch"');
  });

  it('switched off, it says what that means', () => {
    const html = render(
      <PersonReceiveStep viewer={false} receives={false} switching={false} readOnly={false} onFlip={noop} />,
    );
    expect(html).toContain('você fica fora do rodízio');
  });

  it('in a suspended CRM the switch is shown, not changed', () => {
    const html = render(
      <PersonReceiveStep viewer={false} receives switching={false} readOnly onFlip={noop} />,
    );
    expect(html).toContain('Este CRM está suspenso');
    expect(html).toMatch(/data-disabled/);
  });

  it('a viewer gets what their access means instead, and who to ask', () => {
    const html = render(
      <PersonReceiveStep viewer receives={null} switching={false} readOnly={false} onFlip={noop} />,
    );
    expect(html).not.toContain('role="switch"');
    expect(html).toContain('não responde nem muda nada');
    expect(html).toContain('peça ao proprietário ou a um administrador');
  });
});

describe('3 — where each thing is', () => {
  it('names the three places, says where the menu is, and offers the extension', () => {
    const html = render(<PersonPlacesStep viewer={false} />);
    for (const place of ['Caixa de entrada', 'Leads', 'Funis']) expect(html).toContain(place);
    expect(html).toContain('ficam em “Minhas”');
    expect(html).toContain('Arraste o card');
    expect(html).toContain('menu abre pelo botão');
    expect(html).toContain('href="/settings?tab=extensao"');
  });

  it('a viewer reads the inbox as something to follow, and gets no extension', () => {
    const html = render(<PersonPlacesStep viewer />);
    expect(html).toContain('Você acompanha; quem responde é a equipe');
    // A viewer cannot move a deal: no "Arraste o card" for them.
    expect(html).not.toContain('Arraste');
    expect(html).not.toContain('extensao');
  });
});
