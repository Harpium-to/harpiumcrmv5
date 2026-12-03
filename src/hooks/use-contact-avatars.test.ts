import { describe, expect, it } from 'vitest'

import type { Conversation } from '@/types'

import { avatarCandidates } from './use-contact-avatars'

// Which contacts the Inbox asks pictures for (087).

const conv = (id: string, contact: Partial<NonNullable<Conversation['contact']>> | null, channel?: string) =>
  ({
    id,
    channel,
    contact: contact ? { id: `c-${id}`, avatar_url: null, ...contact } : undefined,
  }) as unknown as Conversation

describe('avatarCandidates', () => {
  it('the newest conversations whose contact has no picture, once each', () => {
    const list = [
      conv('1', {}),
      conv('2', { avatar_url: 'https://storage/x.jpg' }),
      conv('3', {}, 'instagram'),
      conv('4', null),
      conv('5', { id: 'c-1' }),
      conv('6', {}),
    ]
    expect(avatarCandidates(list, new Set())).toEqual(['c-1', 'c-6'])
    expect(avatarCandidates(list, new Set(['c-1']))).toEqual(['c-6'])
  })

  it('looks only at the first ones', () => {
    const list = Array.from({ length: 80 }, (_, i) => conv(String(i), {}))
    expect(avatarCandidates(list, new Set())).toHaveLength(60)
    expect(avatarCandidates(list, new Set(), 5)).toEqual(['c-0', 'c-1', 'c-2', 'c-3', 'c-4'])
  })
})
