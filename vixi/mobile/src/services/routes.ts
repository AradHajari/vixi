import { Haptics, NotificationType } from '@capacitor/haptics'
import type { ReminderRequest, StoredReminder } from '../core/reminder'
import { VixiShell } from '../native/vixi-shell'

/**
 * Routes that run native UI first and are shared by the bootstrap and the agent-page shell.
 * The native side owns their dialogs (confirmation, permission, "not found"), so nothing here
 * can be drawn or skipped by a web page.
 */

/** Scan a document and start a new chat with the PDF attached. False when cancelled. */
export async function scanIntoNewChat(): Promise<boolean> {
  try {
    const { file } = await VixiShell.scanDocument()
    if (!file) return false
    await VixiShell.setPendingShare({ share: { files: [file] } })
    return true
  } catch {
    // UNAVAILABLE (no camera, no Play services): the native side already told the owner.
    return false
  }
}

/** Ask the owner to confirm a reminder from the agent; the device keeps it if they agree. */
export async function addReminder(reminder: ReminderRequest): Promise<StoredReminder | null> {
  try {
    const { reminder: stored } = await VixiShell.addLocationReminder({ reminder })
    if (stored) void Haptics.notification({ type: NotificationType.Success }).catch(() => undefined)
    return stored
  } catch {
    // Permission denied, place not found or too many reminders: shown natively.
    return null
  }
}
