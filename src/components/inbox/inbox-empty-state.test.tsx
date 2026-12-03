import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

import messages from '../../../messages/pt.json';

// The empty Caixa de entrada and the empty Leads list (Fase 4): one
// sentence and one thing to do, depending on who is looking.

let role: 'owner' | 'admin' | 'agent' | 'viewer' = 'owner';
vi.mock('@/hooks/use-auth', () => ({
  useAuth: () => ({ profileLoading: false, accountRole: role }),
}));

import { InboxEmptyState } from './inbox-empty-state';
import { LeadsEmptyState } from '@/components/leads/leads-empty-state';

const render = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="pt" messages={messages}>
      {node}
    </NextIntlClientProvider>,
  );

beforeEach(() => {
  role = 'owner';
});

describe('Caixa de entrada with no conversation', () => {
  it('no WhatsApp: whoever may connect it gets the button', () => {
    const html = render(<InboxEmptyState connected={false} />);
    expect(html).toContain('Conecte o WhatsApp para as conversas aparecerem aqui.');
    expect(html).toContain('href="/settings?tab=whatsapp"');
  });

  it('no WhatsApp: an attendant is told who to ask', () => {
    role = 'agent';
    const html = render(<InboxEmptyState connected={false} />);
    expect(html).not.toContain('href="/settings?tab=whatsapp"');
    expect(html).toContain('Peça ao proprietário ou a um administrador');
  });

  it('connected: conversations come by themselves, and "Nova conversa" talks first', () => {
    const html = render(<InboxEmptyState connected action={<button>Nova conversa</button>} />);
    expect(html).toContain('Nenhuma conversa ainda.');
    expect(html).toContain('aparece aqui sozinha');
    expect(html).toContain('<button>Nova conversa</button>');
  });

  it('still checking: no button that might be wrong', () => {
    const html = render(<InboxEmptyState connected={null} action={<button>Nova conversa</button>} />);
    expect(html).toContain('Nenhuma conversa ainda.');
    expect(html).not.toContain('<button>Nova conversa</button>');
    expect(html).not.toContain('Conecte o WhatsApp');
  });
});

describe('Leads with nothing received', () => {
  it('says where leads come from and points at the origins', () => {
    const html = render(<LeadsEmptyState canManage />);
    expect(html).toContain('Nenhum lead recebido ainda.');
    expect(html).toContain('dos anúncios do Facebook e do Instagram');
    expect(html).toContain('href="#origens"');
  });

  it('for who cannot connect one, who does', () => {
    const html = render(<LeadsEmptyState canManage={false} />);
    expect(html).not.toContain('href="#origens"');
    expect(html).toContain('proprietário ou um administrador');
  });
});
