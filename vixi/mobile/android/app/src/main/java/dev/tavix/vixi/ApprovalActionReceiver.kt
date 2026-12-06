package dev.tavix.vixi

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import kotlin.concurrent.thread

/** Approve / Deny / Reply from an approval notification, answered without opening the app. */
class ApprovalActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ApprovalNotifications.ACTION_RESOLVE) return
        val id = intent.getStringExtra(ApprovalNotifications.EXTRA_ID)
        val token = intent.getStringExtra(ApprovalNotifications.EXTRA_TOKEN)
        val decision = intent.getStringExtra(ApprovalNotifications.EXTRA_DECISION)
        if (!ApprovalNotifications.isApprovalId(id) || token.isNullOrEmpty() || decision !in setOf("approve", "deny", "reply")) return
        val text = if (decision == "reply") {
            RemoteInput.getResultsFromIntent(intent)?.getCharSequence(ApprovalNotifications.KEY_REPLY)?.toString()?.trim()
        } else {
            null
        }
        if (decision == "reply" && text.isNullOrEmpty()) return

        val pending = goAsync()
        thread(name = "vixi-approval") {
            try {
                val notice = ApprovalNotifications.resolve(context, id!!, decision!!, text, token)
                if (notice == null) {
                    NotificationManagerCompat.from(context).cancel("approval-$id", 0)
                } else {
                    ApprovalNotifications.showNotice(context, id, notice)
                }
            } finally {
                pending.finish()
            }
        }
    }
}
