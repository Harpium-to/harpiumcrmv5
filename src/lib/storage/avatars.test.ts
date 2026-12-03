import { describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import {
  AVATAR_MAX_BYTES,
  avatarPathFromUrl,
  avatarProblem,
  ProfileSaveError,
  removeReplacedAvatar,
  saveNameAndPhoto,
} from './avatars';

const BASE = 'https://proj.supabase.co';
const url = (path: string) => `${BASE}/storage/v1/object/public/avatars/${path}`;

describe('avatarPathFromUrl', () => {
  it('reads the object path out of a public avatar URL', () => {
    expect(avatarPathFromUrl(url('u1/agent-1.png'), BASE)).toBe('u1/agent-1.png');
    expect(avatarPathFromUrl(url('u1/a%20b.png'), BASE)).toBe('u1/a b.png');
  });

  it('refuses anything that is not one of our objects', () => {
    expect(avatarPathFromUrl(null, BASE)).toBeNull();
    expect(avatarPathFromUrl('not a url', BASE)).toBeNull();
    expect(avatarPathFromUrl('https://cdn.example.com/face.png', BASE)).toBeNull();
    // Same shape, someone else's host.
    expect(
      avatarPathFromUrl('https://evil.example/storage/v1/object/public/avatars/u1/x.png', BASE)
    ).toBeNull();
    // Another bucket.
    expect(
      avatarPathFromUrl(`${BASE}/storage/v1/object/public/flow-media/u1/x.png`, BASE)
    ).toBeNull();
    expect(avatarPathFromUrl(url('u1/'), BASE)).toBeNull();
    expect(avatarPathFromUrl(url('u1/%2E%2E/u2/x.png'), BASE)).toBeNull();
  });
});

/**
 * A client whose `agents` / `profiles` lookups return the given rows and
 * whose storage `remove` is a spy.
 */
function fakeDb(rows: {
  agents?: unknown[];
  profiles?: unknown[];
  calendars?: unknown[];
  agentsError?: { code: string };
  calendarsError?: { code: string };
}) {
  const remove = vi.fn(async () => ({ data: [], error: null }));
  const lookup = (table: 'agents' | 'profiles' | 'calendars') => {
    const failure =
      table === 'agents' ? rows.agentsError : table === 'calendars' ? rows.calendarsError : undefined;
    const result = failure ? { data: null, error: failure } : { data: rows[table] ?? [], error: null };
    const builder = {
      select: () => builder,
      eq: () => builder,
      neq: () => builder,
      limit: () => builder,
      then: <T,>(resolve: (r: typeof result) => T) => Promise.resolve(resolve(result)),
    };
    return builder;
  };
  const db = {
    from: (table: 'agents' | 'profiles' | 'calendars') => lookup(table),
    storage: { from: () => ({ remove }) },
  } as unknown as SupabaseClient;
  return { db, remove };
}

describe('removeReplacedAvatar', () => {
  it('removes the old file once nothing else points at it', async () => {
    const { db, remove } = fakeDb({});
    const removed = await removeReplacedAvatar(db, url('u1/agent-1.png'), url('u1/agent-2.png'), { agentId: 'a1' }, BASE);
    expect(removed).toBe(true);
    expect(remove).toHaveBeenCalledWith(['u1/agent-1.png']);
  });

  it('keeps a file a duplicated agent still uses', async () => {
    const { db, remove } = fakeDb({ agents: [{ id: 'a2' }] });
    expect(await removeReplacedAvatar(db, url('u1/agent-1.png'), null, { agentId: 'a1' }, BASE)).toBe(false);
    expect(remove).not.toHaveBeenCalled();
  });

  it('keeps a file another agenda still uses (091)', async () => {
    const { db, remove } = fakeDb({ calendars: [{ id: 'c2' }] });
    expect(await removeReplacedAvatar(db, url('u1/agenda-1.webp'), null, { calendarId: 'c1' }, BASE)).toBe(false);
    expect(remove).not.toHaveBeenCalled();
  });

  it('a database without 091 only protects agents and profiles', async () => {
    const { db, remove } = fakeDb({ calendarsError: { code: '42703' } });
    expect(await removeReplacedAvatar(db, url('u1/agent-1.png'), null, { agentId: 'a1' }, BASE)).toBe(true);
    expect(remove).toHaveBeenCalledWith(['u1/agent-1.png']);
  });

  it('keeps the file when the agendas cannot be read', async () => {
    const { db, remove } = fakeDb({ calendarsError: { code: '500' } });
    expect(await removeReplacedAvatar(db, url('u1/agenda-1.webp'), null, { calendarId: 'c1' }, BASE)).toBe(false);
    expect(remove).not.toHaveBeenCalled();
  });

  it('keeps a file a profile still uses', async () => {
    const { db, remove } = fakeDb({ profiles: [{ user_id: 'u9' }] });
    expect(await removeReplacedAvatar(db, url('u1/avatar-1.png'), null, { userId: 'u1' }, BASE)).toBe(false);
    expect(remove).not.toHaveBeenCalled();
  });

  it('does nothing when the URL did not change or is not ours', async () => {
    const { db, remove } = fakeDb({});
    await removeReplacedAvatar(db, url('u1/a.png'), url('u1/a.png'), {}, BASE);
    await removeReplacedAvatar(db, 'https://cdn.example.com/a.png', null, {}, BASE);
    await removeReplacedAvatar(db, null, url('u1/a.png'), {}, BASE);
    expect(remove).not.toHaveBeenCalled();
  });

  it('keeps the file when it cannot tell whether it is in use', async () => {
    const { db, remove } = fakeDb({ agentsError: { code: '57014' } });
    expect(await removeReplacedAvatar(db, url('u1/a.png'), null, {}, BASE)).toBe(false);
    expect(remove).not.toHaveBeenCalled();
  });

  it('still cleans a profile avatar before the agents table exists', async () => {
    const { db, remove } = fakeDb({ agentsError: { code: 'PGRST205' } });
    expect(await removeReplacedAvatar(db, url('u1/avatar-1.png'), null, { userId: 'u1' }, BASE)).toBe(true);
    expect(remove).toHaveBeenCalledOnce();
  });
});

describe('avatarProblem', () => {
  it('accepts the picture formats a browser shows, up to 2 MB', () => {
    expect(avatarProblem({ type: 'image/png', size: 10 })).toBeNull();
    expect(avatarProblem({ type: 'image/webp', size: AVATAR_MAX_BYTES })).toBeNull();
  });

  it('says what is wrong with anything else', () => {
    expect(avatarProblem({ type: 'application/pdf', size: 10 })).toBe('type');
    expect(avatarProblem({ type: 'image/heic', size: 10 })).toBe('type');
    expect(avatarProblem({ type: 'image/jpeg', size: AVATAR_MAX_BYTES + 1 })).toBe('size');
  });
});

/**
 * A client that records what saving a profile does to storage and to
 * the `profiles` row. Cleanup lookups find nothing else using a file.
 */
function profileDb(fail: { upload?: string; update?: string } = {}) {
  const calls: string[] = [];
  const remove = vi.fn(async (paths: string[]) => {
    calls.push(`remove ${paths.join(',')}`);
    return { data: [], error: null };
  });
  const upload = vi.fn(async (path: string) => {
    calls.push(`upload ${path}`);
    return { data: null, error: fail.upload ? { message: fail.upload } : null };
  });
  const updates: unknown[] = [];
  const table = () => {
    const result = { data: [], error: null };
    const builder = {
      select: () => builder,
      eq: () => builder,
      neq: () => builder,
      limit: () => builder,
      update: (values: unknown) => {
        updates.push(values);
        calls.push('update');
        return { eq: async () => ({ error: fail.update ? { message: fail.update } : null }) };
      },
      then: <T,>(resolve: (r: typeof result) => T) => Promise.resolve(resolve(result)),
    };
    return builder;
  };
  const db = {
    from: table,
    storage: {
      from: () => ({ upload, remove, getPublicUrl: (path: string) => ({ data: { publicUrl: url(path) } }) }),
    },
  } as unknown as SupabaseClient;
  return { db, calls, updates, upload, remove };
}

const photo = (name = 'eu.JPG', type = 'image/jpeg') => ({ name, type, size: 100 }) as unknown as File;

describe('saveNameAndPhoto', () => {
  it('saves only the name when no photo was picked, and keeps the photo', async () => {
    const { db, updates, upload } = profileDb();
    const saved = await saveNameAndPhoto(db, {
      userId: 'u1',
      name: 'Bia Souza',
      photo: null,
      currentAvatarUrl: url('u1/avatar-1.png'),
    });
    expect(saved).toBe(url('u1/avatar-1.png'));
    expect(upload).not.toHaveBeenCalled();
    expect(updates).toEqual([{ full_name: 'Bia Souza', avatar_url: url('u1/avatar-1.png') }]);
  });

  it('uploads the new photo under the person, then points the row at it', async () => {
    const { db, calls, updates } = profileDb();
    const saved = await saveNameAndPhoto(
      db,
      { userId: 'u1', name: 'Bia', photo: photo(), currentAvatarUrl: null },
      () => 42,
    );
    expect(saved).toBe(url('u1/avatar-42.jpg'));
    expect(calls.slice(0, 2)).toEqual(['upload u1/avatar-42.jpg', 'update']);
    expect(updates).toEqual([{ full_name: 'Bia', avatar_url: url('u1/avatar-42.jpg') }]);
  });

  it('a failed upload saves nothing', async () => {
    const { db, updates } = profileDb({ upload: 'bucket cheio' });
    const err = await saveNameAndPhoto(db, {
      userId: 'u1',
      name: 'Bia',
      photo: photo(),
      currentAvatarUrl: null,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProfileSaveError);
    expect((err as ProfileSaveError).stage).toBe('upload');
    expect(updates).toEqual([]);
  });

  it('a failed save takes the new file back out', async () => {
    const { db, remove } = profileDb({ update: 'sem permissão' });
    const err = await saveNameAndPhoto(
      db,
      { userId: 'u1', name: 'Bia', photo: photo('a.png', 'image/png'), currentAvatarUrl: null },
      () => 7,
    ).catch((e: unknown) => e);
    expect((err as ProfileSaveError).stage).toBe('save');
    expect(remove).toHaveBeenCalledWith(['u1/avatar-7.png']);
  });
});
