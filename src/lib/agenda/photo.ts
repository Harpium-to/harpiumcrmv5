// ============================================================
// The agenda's picture (091): what a picked file becomes before it is
// sent, and where it is kept.
//
// A team's day can show a dozen columns, so the file is cut to a centred
// square and shrunk in the browser before upload: a phone photo of
// several megabytes becomes a few kilobytes, and every face is the same
// shape in its circle.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { AVATAR_BUCKET } from '@/lib/storage/avatars'

/** Side of the stored square, in pixels: sharp at 2× for a 64 px circle. */
export const CALENDAR_PHOTO_PX = 256

export interface SquareCrop {
  sx: number
  sy: number
  side: number
}

/** The largest centred square inside a picture of this size. */
export function centreSquare(width: number, height: number): SquareCrop {
  const side = Math.max(1, Math.min(width, height))
  return {
    sx: Math.max(0, Math.round((width - side) / 2)),
    sy: Math.max(0, Math.round((height - side) / 2)),
    side,
  }
}

/** Where an agenda's picture is kept: the uploader's folder (bucket policy, 008). */
export function calendarPhotoPath(userId: string, now: number, type: string): string {
  const ext = type === 'image/webp' ? 'webp' : type === 'image/png' ? 'png' : 'jpg'
  return `${userId}/agenda-${now}.${ext}`
}

/**
 * The picked file as a centred square of `size` pixels, WEBP where the
 * browser can write it, JPEG otherwise. Throws when the file is not a
 * picture the browser can read.
 */
export async function toSquarePhoto(file: Blob, size = CALENDAR_PHOTO_PX): Promise<Blob> {
  const bitmap = await createImageBitmap(file)
  try {
    const { sx, sy, side } = centreSquare(bitmap.width, bitmap.height)
    const out = Math.min(size, side)
    const canvas = document.createElement('canvas')
    canvas.width = out
    canvas.height = out
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, out, out)
    const encode = (type: string) =>
      new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.86))
    const webp = await encode('image/webp')
    // Safari writes PNG when asked for WEBP; JPEG is smaller then.
    if (webp && webp.type === 'image/webp') return webp
    const jpeg = await encode('image/jpeg')
    if (!jpeg) throw new Error('could not encode')
    return jpeg
  } finally {
    bitmap.close()
  }
}

/** Upload a prepared picture; its path (to undo) and public URL. */
export async function uploadCalendarPhoto(
  db: SupabaseClient,
  userId: string,
  photo: Blob,
  now: () => number = Date.now,
): Promise<{ path: string; url: string }> {
  const path = calendarPhotoPath(userId, now(), photo.type)
  const { error } = await db.storage.from(AVATAR_BUCKET).upload(path, photo, {
    cacheControl: '3600',
    upsert: false,
    contentType: photo.type,
  })
  if (error) throw new Error(error.message)
  return { path, url: db.storage.from(AVATAR_BUCKET).getPublicUrl(path).data.publicUrl }
}
