package dev.tavix.vixi

import com.capacitorjs.plugins.pushnotifications.MessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Capacitor's FCM service plus phone approvals: `vixi: "approval"` data messages become a
 * notification with actions, `vixi: "approval_closed"` withdraws one. Everything still reaches
 * the push plugin's JS listeners. Replaces Capacitor's service in AndroidManifest.xml; runs only
 * when the build has Firebase config (google-services.json, BuildConfig.VIXI_FCM).
 */
class VixiMessagingService : MessagingService() {
    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        val data = remoteMessage.data
        when (data["vixi"]) {
            "approval" -> ApprovalNotifications.show(applicationContext, data)
            "approval_closed" -> ApprovalNotifications.withdraw(applicationContext, data[ApprovalNotifications.EXTRA_ID])
        }
        super.onMessageReceived(remoteMessage)
    }
}
