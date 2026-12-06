package dev.tavix.vixi

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Address
import android.location.Geocoder
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofenceStatusCodes
import com.google.android.gms.location.GeofencingEvent
import com.google.android.gms.location.GeofencingRequest
import com.google.android.gms.location.LocationServices
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

/**
 * Location reminders kept only on this phone: a Play services geofence per reminder, and a local
 * notification when it fires. The app never reads the location itself and sends nothing about
 * the place or the owner's whereabouts anywhere. Each reminder fires once.
 *
 * Geofences do not survive a reboot or an app update, so [ReminderBootReceiver] and the plugin's
 * load() register the stored ones again.
 */
object LocationReminders {
    const val LIMIT = 50
    private const val TAG = "VixiReminders"
    private const val PREFS = "vixi_reminders"
    private const val KEY = "reminders"
    private const val CHANNEL = "reminders"
    private val io = Executors.newSingleThreadExecutor()

    data class Reminder(
        val id: String,
        val title: String,
        val body: String?,
        val place: String,
        val latitude: Double,
        val longitude: Double,
        val radius: Double,
        val leave: Boolean,
        val createdAt: Long,
    ) {
        fun json(): JSONObject = JSONObject()
            .put("id", id).put("title", title).put("place", place)
            .put("latitude", latitude).put("longitude", longitude).put("radius", radius)
            .put("when", if (leave) "leave" else "arrive").put("createdAt", createdAt)
            .apply { if (body != null) put("body", body) }

        val description get() = if (leave) "When you leave $place" else "When you arrive at $place"

        companion object {
            fun from(o: JSONObject) = Reminder(
                id = o.getString("id"),
                title = o.getString("title"),
                body = o.optString("body").takeIf { o.has("body") && it.isNotEmpty() },
                place = o.getString("place"),
                latitude = o.getDouble("latitude"),
                longitude = o.getDouble("longitude"),
                radius = o.getDouble("radius"),
                leave = o.optString("when") == "leave",
                createdAt = o.optLong("createdAt"),
            )
        }
    }

    // ---- storage ------------------------------------------------------------------------------

    @Synchronized
    fun all(context: Context): List<Reminder> {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) ?: return emptyList()
        return runCatching {
            val array = JSONArray(raw)
            (0 until array.length()).map { Reminder.from(array.getJSONObject(it)) }
        }.getOrElse { emptyList() }
    }

    @Synchronized
    private fun save(context: Context, reminders: List<Reminder>) {
        val array = JSONArray().apply { reminders.forEach { put(it.json()) } }
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, array.toString()).apply()
    }

    fun newReminder(
        title: String, body: String?, place: String, latitude: Double, longitude: Double, radius: Double, leave: Boolean,
    ) = Reminder("vixi.loc." + UUID.randomUUID(), title, body, place, latitude, longitude, radius, leave, System.currentTimeMillis())

    // ---- geofences ----------------------------------------------------------------------------

    fun hasPermissions(context: Context): Boolean {
        val fine = granted(context, Manifest.permission.ACCESS_FINE_LOCATION)
        val background = Build.VERSION.SDK_INT < 29 || granted(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION)
        return fine && background
    }

    private fun granted(context: Context, permission: String) =
        ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED

    private fun pendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, ReminderGeofenceReceiver::class.java).setAction(ACTION_GEOFENCE)
        // Mutable: Play services adds the triggering geofences to this intent.
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
        return PendingIntent.getBroadcast(context, 0, intent, flags)
    }

    /** Why watching a place failed: no permission, the device's location service, or anything else. */
    enum class Failure { PERMISSION, LOCATION_SERVICE, OTHER }

    private fun register(context: Context, reminders: List<Reminder>, done: (Failure?) -> Unit) {
        if (reminders.isEmpty()) return done(null)
        // Checked inline (not through hasPermissions) so lint sees the guard on addGeofences.
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED ||
            !hasPermissions(context)
        ) return done(Failure.PERMISSION)
        val fences = reminders.map {
            Geofence.Builder()
                .setRequestId(it.id)
                .setCircularRegion(it.latitude, it.longitude, it.radius.toFloat())
                .setExpirationDuration(Geofence.NEVER_EXPIRE)
                .setTransitionTypes(if (it.leave) Geofence.GEOFENCE_TRANSITION_EXIT else Geofence.GEOFENCE_TRANSITION_ENTER)
                .build()
        }
        // No initial trigger: a reminder set while already there waits for the next arrival.
        val request = GeofencingRequest.Builder().setInitialTrigger(0).addGeofences(fences).build()
        val task = try {
            LocationServices.getGeofencingClient(context).addGeofences(request, pendingIntent(context))
        } catch (e: SecurityException) {
            // Revoked between the check and the call (the owner can do that from Settings at any time).
            Log.w(TAG, "Location permission revoked while adding geofences", e)
            return done(Failure.PERMISSION)
        }
        task
            .addOnSuccessListener { done(null) }
            .addOnFailureListener {
                Log.w(TAG, "Could not add geofences", it)
                // GEOFENCE_NOT_AVAILABLE: location is off, or Google Location Accuracy is.
                val code = (it as? ApiException)?.statusCode
                done(if (code == GeofenceStatusCodes.GEOFENCE_NOT_AVAILABLE) Failure.LOCATION_SERVICE else Failure.OTHER)
            }
    }

    /** Store and watch one reminder. */
    fun add(context: Context, reminder: Reminder, done: (Failure?) -> Unit) {
        register(context, listOf(reminder)) { failure ->
            if (failure == null) save(context, all(context) + reminder)
            done(failure)
        }
    }

    fun remove(context: Context, ids: List<String>) {
        if (ids.isEmpty()) return
        save(context, all(context).filterNot { it.id in ids })
        LocationServices.getGeofencingClient(context).removeGeofences(ids)
    }

    /** After a reboot, an update or a launch: watch every stored reminder again. */
    fun restore(context: Context) {
        register(context, all(context)) { failure -> if (failure != null) Log.i(TAG, "Reminders not restored (no permission or Play services)") }
    }

    // ---- geocoding ------------------------------------------------------------------------------

    /** The first match for an address or place name, on a background thread. */
    fun geocode(context: Context, query: String, done: (Address?) -> Unit) {
        if (!Geocoder.isPresent()) return done(null)
        val geocoder = Geocoder(context, Locale.getDefault())
        if (Build.VERSION.SDK_INT >= 33) {
            geocoder.getFromLocationName(query, 1, object : Geocoder.GeocodeListener {
                override fun onGeocode(addresses: MutableList<Address>) = done(addresses.firstOrNull())
                override fun onError(errorMessage: String?) = done(null)
            })
        } else {
            io.execute {
                @Suppress("DEPRECATION")
                val found = runCatching { geocoder.getFromLocationName(query, 1)?.firstOrNull() }.getOrNull()
                done(found)
            }
        }
    }

    /** "Safeway, 123 Main St, Vancouver" style. */
    fun label(address: Address, query: String): String {
        val street = listOfNotNull(address.subThoroughfare, address.thoroughfare).joinToString(" ")
        val parts = listOfNotNull(address.featureName, street.ifEmpty { null }, address.locality).distinct()
        // featureName is often just the house number; skip it when the street already has it.
        val cleaned = parts.filterNot { part -> parts.any { it != part && it.contains(part) } }
        return cleaned.take(3).joinToString(", ").ifEmpty { query }
    }

    // ---- notification -------------------------------------------------------------------------

    fun notify(context: Context, reminder: Reminder) {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL, context.getString(R.string.channel_reminders), NotificationManager.IMPORTANCE_HIGH),
            )
        }
        val open = PendingIntent.getActivity(
            context, reminder.id.hashCode(),
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_vixi)
            .setContentTitle(reminder.title)
            .setContentText(reminder.body ?: reminder.description)
            .setStyle(NotificationCompat.BigTextStyle().bigText(reminder.body ?: reminder.description))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setAutoCancel(true)
            .setContentIntent(open)
            .build()
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        try {
            NotificationManagerCompat.from(context).notify(reminder.id.hashCode(), notification)
        } catch (e: SecurityException) {
            // Notifications turned off between the check and the call: the reminder is simply not shown.
            Log.w(TAG, "Notification permission revoked", e)
        }
    }

    const val ACTION_GEOFENCE = "dev.tavix.vixi.REMINDER_GEOFENCE"
}

/** A geofence fired: show its reminder once and forget it. */
class ReminderGeofenceReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val event = GeofencingEvent.fromIntent(intent) ?: return
        if (event.hasError()) return
        val ids = event.triggeringGeofences?.map { it.requestId } ?: return
        val reminders = LocationReminders.all(context).filter { it.id in ids }
        reminders.forEach { LocationReminders.notify(context, it) }
        LocationReminders.remove(context, ids)
    }
}

/** Geofences are cleared on reboot and on app update; watch the stored reminders again. */
class ReminderBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            LocationReminders.restore(context)
        }
    }
}
