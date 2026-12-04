// ============================================================
// Files in the composer: what each picker accepts (the chat-media
// bucket's allowed types, migration 023), and which kind a file pasted
// or dropped on the conversation is (C2).
// ============================================================

export type PickerKind = 'image' | 'video' | 'document'

export const PICKER_ACCEPT: Record<PickerKind, string> = {
  image: 'image/png,image/jpeg,image/webp',
  video: 'video/mp4,video/3gpp',
  document:
    'application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain',
}

const ACCEPTED = (Object.keys(PICKER_ACCEPT) as PickerKind[]).map(
  (kind) => [kind, new Set(PICKER_ACCEPT[kind].split(','))] as const,
)

/** The kind a file goes as, or null when WhatsApp would not take it
 *  (a GIF, a zip…). By its type; a missing type falls back to the name. */
export function kindForFile(file: { type?: string; name?: string }): PickerKind | null {
  let mime = (file.type ?? '').toLowerCase()
  if (!mime) {
    const ext = (file.name ?? '').toLowerCase().split('.').pop() ?? ''
    mime =
      {
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        png: 'image/png',
        webp: 'image/webp',
        mp4: 'video/mp4',
        pdf: 'application/pdf',
        txt: 'text/plain',
        doc: 'application/msword',
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        xls: 'application/vnd.ms-excel',
        xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }[ext] ?? ''
  }
  for (const [kind, set] of ACCEPTED) if (set.has(mime)) return kind
  return null
}

/** A file dropped on the conversation, handed to the composer. */
export const ATTACH_FILE_EVENT = 'harpium:attach-file'

/** The emojis of the composer's picker: the ones a sales and support
 *  team actually sends. The phone's keyboard has the rest. */
export const EMOJIS = [
  '😀', '😁', '😂', '🤣', '😊', '😍', '🥰', '😘',
  '😉', '😎', '🤩', '🥳', '😅', '🙂', '🤗', '🤔',
  '😮', '😢', '😭', '😡', '🙏', '👍', '👎', '👏',
  '🙌', '💪', '🤝', '👋', '👌', '✌️', '👀', '🔥',
  '❤️', '💚', '💙', '💜', '✨', '⭐', '🎉', '🎁',
  '✅', '❌', '⚠️', '📌', '📅', '⏰', '📞', '💬',
  '📍', '🚚', '📦', '💰', '💳', '🏠', '🛒', '🚀',
] as const
