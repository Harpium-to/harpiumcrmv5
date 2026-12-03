import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { RealtimeClient } from '@supabase/realtime-js';

import { presenceTopic, subscribePresence } from './use-presence';

// The Caixa de entrada fell over on opening a conversation: the thread
// and its "Transferir" both asked for presence, the browser's single
// Supabase client handed the second one the first one's channel
// (already subscribed), and adding a listener to it threw. These tests
// run the hook's subscription against the real realtime client, so the
// library's own rules are the ones being checked.

/** A socket that never connects: channels stay "joining", like a slow network. */
class SilentSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 0;
  binaryType = 'arraybuffer';
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  constructor(public url: string) {}
  send() {}
  close() {
    this.readyState = 3;
  }
}

const realtimeClients: RealtimeClient[] = [];

/** The parts of a Supabase client the subscription uses, on a real realtime client. */
function client() {
  const realtime = new RealtimeClient('ws://127.0.0.1:9/realtime/v1', {
    params: { apikey: 'test' },
    transport: SilentSocket as unknown as typeof WebSocket,
    heartbeatIntervalMs: 60_000,
  });
  realtimeClients.push(realtime);
  const snapshot = { data: [], error: null };
  const query = {
    select: () => query,
    eq: () => query,
    then: <T,>(resolve: (r: typeof snapshot) => T) => Promise.resolve(resolve(snapshot)),
  };
  const supabase = {
    channel: (topic: string) => realtime.channel(topic),
    removeChannel: (channel: Parameters<RealtimeClient['removeChannel']>[0]) =>
      realtime.removeChannel(channel),
    from: () => query,
  } as unknown as SupabaseClient;
  return { supabase, realtime };
}

afterEach(() => {
  for (const r of realtimeClients.splice(0)) void r.disconnect();
});

describe('presence subscriptions', () => {
  it('a fixed name is what broke: the second listener on it throws', () => {
    const { realtime } = client();
    const listen = () =>
      realtime
        .channel('presence:acc-1')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'member_presence' }, () => {})
        .subscribe();
    listen();
    expect(listen).toThrow(/after `subscribe\(\)`/);
  });

  it('two at once (the conversation and "Transferir") do not throw, each on its own channel', () => {
    const { supabase, realtime } = client();
    const setRows = vi.fn();

    let stops: (() => void)[] = [];
    expect(() => {
      stops = [
        subscribePresence(supabase, 'acc-1', setRows),
        subscribePresence(supabase, 'acc-1', setRows),
      ];
    }).not.toThrow();

    const topics = realtime.getChannels().map((c) => c.topic);
    expect(topics).toHaveLength(2);
    expect(new Set(topics).size).toBe(2);
    for (const t of topics) expect(t.startsWith('realtime:presence:acc-1:')).toBe(true);
    for (const stop of stops) stop();
  });

  it('each listens to the same CRM, whatever its name', () => {
    const { supabase, realtime } = client();
    subscribePresence(supabase, 'acc-1', vi.fn());
    subscribePresence(supabase, 'acc-1', vi.fn());
    for (const channel of realtime.getChannels()) {
      const changes = channel.bindings.postgres_changes ?? [];
      expect(changes).toHaveLength(1);
      expect(changes[0].filter).toMatchObject({
        table: 'member_presence',
        filter: 'account_id=eq.acc-1',
      });
    }
  });

  it('opening one again right after closing it does not pick up the old channel', () => {
    const { supabase, realtime } = client();
    const stop = subscribePresence(supabase, 'acc-1', vi.fn());
    const [old] = realtime.getChannels();
    stop();
    // The old channel leaves only when the server answers; meanwhile a
    // remount (another conversation, the dialog reopened) must not reuse
    // it — it is on its way out, and would never hear a thing.
    expect(() => subscribePresence(supabase, 'acc-1', vi.fn())).not.toThrow();
    const fresh = realtime.getChannels().filter((c) => c !== old);
    expect(fresh).toHaveLength(1);
    expect(fresh[0].topic).not.toBe(old.topic);
  });

  it('never repeats a name', () => {
    const names = new Set(Array.from({ length: 50 }, () => presenceTopic('acc-1')));
    expect(names.size).toBe(50);
  });
});
