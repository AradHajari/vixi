package dev.tavix.vixi

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import org.json.JSONObject

/**
 * Phone approvals on Android (vixi/CONTRACT.md "Phone approvals"). The server sends approvals as
 * FCM data messages, so the app draws the notification itself with Approve / Deny / Reply on the
 * `approvals` channel; ApprovalActionReceiver answers without opening the app.
 *
 * Approve and Reply need the phone unlocked (`setAuthenticationRequired`, Android 12+). Older
 * Android cannot require that for a notification action, so there they become Review / Open,
 * which bring up the app's review screen (hold to approve, then fingerprint).
 */
object ApprovalNotifications {
    const val CHANNEL = "approvals"
    const val KEY_REPLY = "vixi_reply"
    const val EXTRA_ID = "approvalId"
    const val EXTRA_TOKEN = "actionToken"
    const val EXTRA_DECISION = "decision"
    const val ACTION_RESOLVE = "dev.tavix.vixi.RESOLVE_APPROVAL"

    private const val CATEGORY_APPROVE = "VIXI_APPROVAL"
    private const val CATEGORY_QUESTION = "VIXI_QUESTION"

    fun isApprovalId(value: String?): Boolean =
        value != null && runCatching { UUID.fromString(value) }.isSuccess && value.length == 36

    private fun tag(id: String) = "approval-${id.lowercase()}"

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL) != null) return
        val channel = NotificationChannel(CHANNEL, "Approvals and questions", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "When Vixi needs your approval or an answer before it goes on"
            setShowBadge(true)
        }
        manager.createNotificationChannel(channel)
    }

    /** Draw an approval or question from its FCM data (`vixi: "approval"`). */
    fun show(context: Context, data: Map<String, String>) {
        val id = data[EXTRA_ID]?.lowercase()
        val token = data[EXTRA_TOKEN]
        if (!isApprovalId(id) || token.isNullOrEmpty()) return
        id!!
        ensureChannel(context)
        val category = data["actionCategory"].orEmpty()
        val strongActions = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
        val title = data["title"] ?: "Vixi needs your approval"
        val body = data["body"].orEmpty()

        val builder = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_vixi)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(if (data["interruption"] == "passive") NotificationCompat.PRIORITY_LOW else NotificationCompat.PRIORITY_HIGH)
            .setSilent(data["interruption"] == "passive")
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(context, CHANNEL)
                    .setSmallIcon(R.drawable.ic_stat_vixi)
                    .setContentTitle(title)
                    .setContentText("Unlock to see the request")
                    .build(),
            )
            .setAutoCancel(true)
            .setContentIntent(reviewIntent(context, id))
            .setGroup("vixi-approvals")
        data["badge"]?.toIntOrNull()?.let { builder.setNumber(it) }
        data["expiresAt"]?.let { runCatching { java.time.Instant.parse(it).toEpochMilli() }.getOrNull() }?.let {
            val left = it - System.currentTimeMillis()
            if (left <= 0) return
            builder.setTimeoutAfter(left)
        }

        val deny = action(context, id, token, "deny", "Deny", requireUnlock = false)
        when {
            category == CATEGORY_APPROVE && strongActions -> {
                builder.addAction(action(context, id, token, "approve", "Approve", requireUnlock = true))
                builder.addAction(deny)
            }
            category == CATEGORY_QUESTION && strongActions -> {
                val input = RemoteInput.Builder(KEY_REPLY).setLabel("Your answer").build()
                builder.addAction(
                    NotificationCompat.Action.Builder(0, "Reply", resolveIntent(context, id, token, "reply"))
                        .addRemoteInput(input)
                        .setAllowGeneratedReplies(false)
                        .setAuthenticationRequired(true)
                        .build(),
                )
                builder.addAction(NotificationCompat.Action.Builder(0, "Open", reviewIntent(context, id)).build())
            }
            category == CATEGORY_QUESTION -> builder.addAction(NotificationCompat.Action.Builder(0, "Open", reviewIntent(context, id)).build())
            else -> {
                builder.addAction(NotificationCompat.Action.Builder(0, "Review", reviewIntent(context, id)).build())
                builder.addAction(deny)
            }
        }
        notify(context, id, builder)
    }

    /** `vixi: "approval_closed"`: the request was answered elsewhere or expired. */
    fun withdraw(context: Context, id: String?) {
        if (!isApprovalId(id)) return
        NotificationManagerCompat.from(context).cancel(tag(id!!), 0)
    }

    /** Replace the request's notification with a plain notice (the outcome of an action). */
    fun showNotice(context: Context, id: String, text: String) {
        ensureChannel(context)
        val builder = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_vixi)
            .setContentTitle("Vixi")
            .setContentText(text)
            .setSilent(true)
            .setAutoCancel(true)
            .setContentIntent(reviewIntent(context, id))
        notify(context, id, builder)
    }

    private fun notify(context: Context, id: String, builder: NotificationCompat.Builder) {
        val manager = NotificationManagerCompat.from(context)
        if (!manager.areNotificationsEnabled()) return
        try {
            manager.notify(tag(id), 0, builder.build())
        } catch (_: SecurityException) {
            // POST_NOTIFICATIONS was revoked.
        }
    }

    private fun flags(mutable: Boolean) =
        PendingIntent.FLAG_UPDATE_CURRENT or (if (mutable) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE)

    /** Opens the app's review screen through its own deep link (vixi://approvals/<id>). */
    private fun reviewIntent(context: Context, id: String): PendingIntent {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("vixi://approvals/$id"), context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(context, "review:$id".hashCode(), intent, flags(false))
    }

    private fun resolveIntent(context: Context, id: String, token: String, decision: String): PendingIntent {
        val intent = Intent(context, ApprovalActionReceiver::class.java)
            .setAction(ACTION_RESOLVE)
            .putExtra(EXTRA_ID, id)
            .putExtra(EXTRA_TOKEN, token)
            .putExtra(EXTRA_DECISION, decision)
        // RemoteInput writes the reply into the intent, so that one must be mutable.
        return PendingIntent.getBroadcast(context, "$decision:$id".hashCode(), intent, flags(decision == "reply"))
    }

    private fun action(context: Context, id: String, token: String, decision: String, label: String, requireUnlock: Boolean) =
        NotificationCompat.Action.Builder(0, label, resolveIntent(context, id, token, decision))
            .setAuthenticationRequired(requireUnlock)
            .build()

    // ---- answering --------------------------------------------------------------------------

    /**
     * POST /api/approvals/<id>/resolve with the notification's single-use token (blocking; call
     * off the main thread). Returns null on success, else the sentence to show.
     */
    fun resolve(context: Context, id: String, decision: String, text: String?, token: String): String? {
        val origin = apiOrigin(context) ?: return "Open Vixi to answer this request."
        val body = JSONObject().put("decision", decision).put("actionToken", token)
        if (text != null) body.put("text", text)
        return try {
            val conn = (URL("$origin/api/approvals/$id/resolve").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15_000
                readTimeout = 20_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
            }
            conn.outputStream.use { it.write(body.toString().toByteArray()) }
            val status = conn.responseCode
            if (status in 200..299) {
                null
            } else {
                // Errors are `{ error: "<code>", message }`.
                val code = runCatching {
                    JSONObject(conn.errorStream?.bufferedReader()?.use { it.readText() } ?: "").optString("error")
                }.getOrNull()
                notice(status, code)
            }
        } catch (_: Exception) {
            "Could not reach Vixi. Open the app to answer."
        }
    }

    fun notice(status: Int, code: String?): String = when {
        status == 409 -> "This was already answered somewhere else."
        status == 410 -> "This request expired before it was answered."
        code == "open_app" || code == "confirmation_required" -> "Open Vixi to review and approve this request."
        status == 401 -> "This notification can no longer answer. Open Vixi to review the request."
        else -> "Vixi could not take that answer. Open the app to try again."
    }

    /** `plugins.VixiShell.apiOrigin` from capacitor.config.ts (the accounts host for this build). */
    fun apiOrigin(context: Context): String? = runCatching {
        val json = context.assets.open("capacitor.config.json").bufferedReader().use { it.readText() }
        val origin = JSONObject(json).getJSONObject("plugins").getJSONObject("VixiShell").getString("apiOrigin").trimEnd('/')
        val uri = Uri.parse(origin)
        // Plain http only for local development (the mock cloud on 10.0.2.2.nip.io, the emulator's host).
        val host = uri.host.orEmpty()
        origin.takeIf { uri.scheme == "https" || host == "localhost" || host == "10.0.2.2" || host.endsWith(".nip.io") }
    }.getOrNull()
}
