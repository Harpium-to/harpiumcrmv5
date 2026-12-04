/** Something scheduled for this contact was added or cancelled: the
 *  lists showing it (the thread's strip, the contact's panel) reload. */
export const SCHEDULED_CHANGED_EVENT = 'harpium:scheduled-changed'

export function announceScheduledChanged(contactId: string) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(SCHEDULED_CHANGED_EVENT, { detail: { contactId } }))
}
