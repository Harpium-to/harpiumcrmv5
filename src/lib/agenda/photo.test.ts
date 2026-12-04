import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import { calendarPhotoPath, centreSquare, uploadCalendarPhoto } from './photo'

describe('centreSquare', () => {
  it('cuts the middle of a wide or tall picture', () => {
    expect(centreSquare(400, 300)).toEqual({ sx: 50, sy: 0, side: 300 })
    expect(centreSquare(300, 400)).toEqual({ sx: 0, sy: 50, side: 300 })
    expect(centreSquare(256, 256)).toEqual({ sx: 0, sy: 0, side: 256 })
  })

  it('never answers an empty square', () => {
    expect(centreSquare(0, 0).side).toBe(1)
  })
})

describe('calendarPhotoPath', () => {
  it('lives in the uploader’s folder, named by time and type', () => {
    expect(calendarPhotoPath('u1', 42, 'image/webp')).toBe('u1/agenda-42.webp')
    expect(calendarPhotoPath('u1', 42, 'image/jpeg')).toBe('u1/agenda-42.jpg')
    expect(calendarPhotoPath('u1', 42, 'image/png')).toBe('u1/agenda-42.png')
  })
})

describe('uploadCalendarPhoto', () => {
  const fakeDb = (error: { message: string } | null) => {
    const upload = vi.fn(async () => ({ data: {}, error }))
    const db = {
      storage: {
        from: () => ({
          upload,
          getPublicUrl: (path: string) => ({
            data: { publicUrl: `https://x.supabase.co/storage/v1/object/public/avatars/${path}` },
          }),
        }),
      },
    } as unknown as SupabaseClient
    return { db, upload }
  }

  it('uploads to the avatars bucket and answers the public URL', async () => {
    const { db, upload } = fakeDb(null)
    const photo = new Blob(['x'], { type: 'image/webp' })
    const out = await uploadCalendarPhoto(db, 'u1', photo, () => 7)
    expect(out).toEqual({
      path: 'u1/agenda-7.webp',
      url: 'https://x.supabase.co/storage/v1/object/public/avatars/u1/agenda-7.webp',
    })
    expect(upload).toHaveBeenCalledWith('u1/agenda-7.webp', photo, expect.objectContaining({ contentType: 'image/webp' }))
  })

  it('throws when the bucket refuses', async () => {
    const { db } = fakeDb({ message: 'too big' })
    await expect(uploadCalendarPhoto(db, 'u1', new Blob(['x'], { type: 'image/jpeg' }))).rejects.toThrow('too big')
  })
})
