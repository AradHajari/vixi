package dev.tavix.vixi

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import android.view.View
import androidx.activity.result.ActivityResult
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.graphics.toColorInt
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

/** Native pieces with no official Capacitor plugin. JS side: src/native/vixi-shell.ts. */
@CapacitorPlugin(
    name = "VixiShell",
    permissions = [
        Permission(alias = "location", strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION]),
        Permission(alias = "backgroundLocation", strings = [Manifest.permission.ACCESS_BACKGROUND_LOCATION]),
        Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS]),
    ],
)
class VixiShellPlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private var authCall: PluginCall? = null
    private var authScheme: String? = null
    private var pendingShare: JSObject? = null
    private var scanLauncher: ActivityResultLauncher<IntentSenderRequest>? = null
    private var scanCall: PluginCall? = null
    private var pendingReminder: LocationReminders.Reminder? = null
    /** Permissions already asked for while adding pendingReminder: a second miss means "no". */
    private val reminderAsked = mutableSetOf<String>()
    private val billing by lazy { PlayBilling(context) { notifyListeners("storePurchase", JSObject(), true) } }

    override fun load() {
        activity?.intent?.let { readShare(it) }
        // Registered while the activity is being created, as the Activity Result API requires.
        scanLauncher = bridge.registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult(), ::onScanResult)
        LocationReminders.restore(context)
    }

    override fun handleOnNewIntent(intent: Intent) {
        val data = intent.data
        val call = authCall
        if (call != null && data != null && data.scheme == authScheme) {
            authCall = null
            call.resolve(JSObject().put("url", data.toString()))
            return
        }
        readShare(intent)
    }

    override fun handleOnResume() {
        // Back from the Custom Tab without a redirect: the user closed it. The redirect intent,
        // when there is one, arrives before onResume.
        val call = authCall ?: return
        main.postDelayed({
            if (authCall === call) {
                authCall = null
                call.reject("cancelled", "CANCELLED")
            }
        }, 600)
    }

    // ---- Sign-in session (Custom Tabs) ------------------------------------------------------

    @PluginMethod
    fun authenticate(call: PluginCall) {
        val url = call.getString("url")?.let(Uri::parse)
        val scheme = call.getString("callbackScheme")
        if (url == null || (url.scheme != "https" && url.scheme != "http") || scheme.isNullOrEmpty()) {
            call.reject("authenticate needs an http(s) url and a callbackScheme")
            return
        }
        main.post {
            authCall?.reject("cancelled", "CANCELLED")
            authCall = call
            authScheme = scheme
            try {
                CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(activity, url)
            } catch (e: ActivityNotFoundException) {
                authCall = null
                call.reject("No browser is installed to sign in with")
            }
        }
    }

    // ---- Secure storage (Android Keystore, AES-GCM) -----------------------------------------

    /** Tokens are only handed to the bundled bootstrap page, never to a remote page. */
    private fun fromBootstrap(call: PluginCall, body: () -> Unit) {
        main.post {
            val current = bridge.webView.url ?: ""
            if (!current.startsWith(bridge.localUrl)) {
                call.reject("Not available on this page", "FORBIDDEN")
            } else {
                try {
                    body()
                } catch (e: Exception) {
                    call.reject("Secure storage failed: ${e.message}")
                }
            }
        }
    }

    private val prefs get() = context.getSharedPreferences("vixi_secure", Context.MODE_PRIVATE)

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    @PluginMethod
    fun secureGet(call: PluginCall) {
        val name = call.getString("key") ?: return call.reject("key required")
        fromBootstrap(call) {
            val stored = prefs.getString(name, null)
            val value = stored?.let {
                runCatching {
                    val bytes = Base64.decode(it, Base64.NO_WRAP)
                    val cipher = Cipher.getInstance(TRANSFORMATION)
                    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, 12))
                    String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8)
                }.getOrNull()
            }
            call.resolve(JSObject().put("value", value ?: JSONObject.NULL))
        }
    }

    @PluginMethod
    fun secureSet(call: PluginCall) {
        val name = call.getString("key")
        val value = call.getString("value")
        if (name == null || value == null) return call.reject("key and value required")
        fromBootstrap(call) {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, key())
            val sealed = cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8))
            prefs.edit().putString(name, Base64.encodeToString(sealed, Base64.NO_WRAP)).apply()
            call.resolve()
        }
    }

    @PluginMethod
    fun secureRemove(call: PluginCall) {
        val name = call.getString("key") ?: return call.reject("key required")
        fromBootstrap(call) {
            prefs.edit().remove(name).apply()
            call.resolve()
        }
    }

    // ---- Shared content (ACTION_SEND / ACTION_SEND_MULTIPLE) --------------------------------

    private fun readShare(intent: Intent) {
        if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE) return
        val share = JSObject()
        intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()?.takeIf { it.isNotEmpty() }?.let { text ->
            if (Regex("^https?://\\S+$").matches(text)) share.put("url", text) else share.put("text", text.take(20_000))
        }
        intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim()?.takeIf { it.isNotEmpty() }?.let { share.put("title", it.take(500)) }

        val uris = mutableListOf<Uri>()
        if (intent.action == Intent.ACTION_SEND) {
            streamExtra(intent)?.let(uris::add)
        } else {
            streamListExtra(intent)?.let(uris::addAll)
        }
        val files = JSArray()
        var total = 0L
        for (uri in uris.take(MAX_FILES)) {
            val file = readFile(uri) ?: continue
            total += file.getString("data")?.length ?: 0
            if (total > MAX_SHARE_BYTES * 4 / 3) break
            files.put(file)
        }
        if (files.length() > 0) share.put("files", files)
        if (share.length() == 0) return
        pendingShare = share
        // Consume the intent so a configuration change does not re-deliver it.
        intent.action = Intent.ACTION_MAIN
        notifyListeners("share", JSObject(), true)
    }

    @Suppress("DEPRECATION")
    private fun streamExtra(intent: Intent): Uri? =
        if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        else intent.getParcelableExtra(Intent.EXTRA_STREAM)

    @Suppress("DEPRECATION")
    private fun streamListExtra(intent: Intent): List<Uri>? =
        if (Build.VERSION.SDK_INT >= 33) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
        else intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)

    private fun readFile(uri: Uri): JSObject? = runCatching {
        val resolver = context.contentResolver
        val mime = resolver.getType(uri) ?: "application/octet-stream"
        var name = "shared"
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) name = c.getString(0) ?: name
        }
        val bytes = resolver.openInputStream(uri)?.use { input ->
            val data = input.readBytes()
            if (data.size > MAX_SHARE_BYTES) return null
            data
        } ?: return null
        JSObject().put("name", name).put("mimeType", mime).put("data", Base64.encodeToString(bytes, Base64.NO_WRAP))
    }.onFailure { Log.w("VixiShell", "Shared file not readable: ${it.javaClass.simpleName}: ${it.message}") }.getOrNull()

    @PluginMethod
    fun takePendingShare(call: PluginCall) {
        main.post {
            val share = pendingShare
            pendingShare = null
            call.resolve(JSObject().put("share", share ?: JSONObject.NULL))
        }
    }

    @PluginMethod
    fun setPendingShare(call: PluginCall) {
        val share = call.getObject("share") ?: return call.reject("share required")
        main.post {
            pendingShare = share
            notifyListeners("share", JSObject(), true)
            call.resolve()
        }
    }

    // ---- Chrome and privacy -----------------------------------------------------------------

    @PluginMethod
    fun setChrome(call: PluginCall) {
        val color = runCatching { call.getString("color")!!.toColorInt() }.getOrNull()
            ?: return call.reject("color must be #rrggbb")
        val dark = call.getBoolean("dark", false) ?: false
        main.post {
            val window = activity.window
            window.decorView.setBackgroundColor(color)
            (bridge.webView.parent as? View)?.setBackgroundColor(color)
            WindowInsetsControllerCompat(window, window.decorView).apply {
                isAppearanceLightStatusBars = !dark
                isAppearanceLightNavigationBars = !dark
            }
            call.resolve()
        }
    }

    @PluginMethod
    fun setPrivacyScreen(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        main.post {
            // Hides the app's content in Recents without blocking screenshots (Android 13+).
            if (Build.VERSION.SDK_INT >= 33) activity.setRecentsScreenshotEnabled(!enabled)
            call.resolve()
        }
    }

    /**
     * FCM needs google-services.json; without it the push plugin throws on register. The
     * google-services Gradle plugin turns that file into the `google_app_id` string resource.
     */
    @PluginMethod
    fun pushSupported(call: PluginCall) {
        val id = context.resources.getIdentifier("google_app_id", "string", context.packageName)
        val supported = BuildConfig.VIXI_FCM && id != 0
        if (supported) ApprovalNotifications.ensureChannel(context)
        call.resolve(JSObject().put("supported", supported))
    }

    /** Android draws badges from the notifications themselves (`setNumber`); nothing to set. */
    @PluginMethod
    fun setBadge(call: PluginCall) {
        call.resolve()
    }

    // ---- Document scanner (ML Kit) -----------------------------------------------------------

    @PluginMethod
    fun scanDocument(call: PluginCall) {
        val options = GmsDocumentScannerOptions.Builder()
            .setGalleryImportAllowed(true)
            .setPageLimit(MAX_SCAN_PAGES)
            .setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_PDF)
            .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_FULL)
            .build()
        main.post {
            if (scanCall != null) return@post call.reject("A scan is already open", "BUSY")
            GmsDocumentScanning.getClient(options).getStartScanIntent(activity)
                .addOnSuccessListener { sender ->
                    val launcher = scanLauncher
                    if (launcher == null) {
                        call.reject("Scanner not ready", "UNAVAILABLE")
                    } else {
                        scanCall = call
                        launcher.launch(IntentSenderRequest.Builder(sender).build())
                    }
                }
                .addOnFailureListener {
                    inform("Scanning is not available", "This phone cannot run the document scanner. It needs Google Play services.")
                    call.reject("Document scanning is not available on this device", "UNAVAILABLE")
                }
        }
    }

    private fun onScanResult(result: ActivityResult) {
        val call = scanCall ?: return
        scanCall = null
        if (result.resultCode != Activity.RESULT_OK) return call.resolve(JSObject().put("file", JSONObject.NULL))
        val pdf = GmsDocumentScanningResult.fromActivityResultIntent(result.data)?.pdf
            ?: return call.reject("The scanner returned no document", "FAILED")
        val bytes = runCatching { context.contentResolver.openInputStream(pdf.uri)?.use { it.readBytes() } }.getOrNull()
        when {
            bytes == null -> call.reject("Could not read the scan", "FAILED")
            bytes.size > MAX_SHARE_BYTES -> {
                inform("The scan did not work", "This scan is too large to attach. Try fewer pages.")
                call.reject("Scan too large", "FAILED")
            }
            else -> {
                val name = "Scan " + SimpleDateFormat("yyyy-MM-dd HH.mm", Locale.US).format(Date()) + ".pdf"
                val file = JSObject().put("name", name).put("mimeType", "application/pdf")
                    .put("data", Base64.encodeToString(bytes, Base64.NO_WRAP))
                call.resolve(JSObject().put("file", file))
            }
        }
    }

    // ---- Location reminders ---------------------------------------------------------------------

    @PluginMethod
    fun addLocationReminder(call: PluginCall) {
        val raw = call.getObject("reminder") ?: return call.reject("reminder required")
        val title = raw.optString("title").trim().take(120)
        if (title.isEmpty()) return call.reject("reminder.title required")
        val body = raw.optString("body").trim().take(500).ifEmpty { null }
        val place = raw.optString("place").trim().take(300).ifEmpty { null }
        val lat = if (raw.has("latitude")) raw.optDouble("latitude") else Double.NaN
        val lon = if (raw.has("longitude")) raw.optDouble("longitude") else Double.NaN
        val hasCoordinates = !lat.isNaN() && !lon.isNaN()
        if (place == null && !hasCoordinates) return call.reject("reminder.place or coordinates required")
        val radius = raw.optDouble("radius", 200.0).let { if (it.isNaN()) 200.0 else it.coerceIn(100.0, 5000.0) }
        val leave = raw.optString("when") == "leave"

        if (LocationReminders.all(context).size >= LocationReminders.LIMIT) {
            inform("Too many reminders", "This phone keeps up to ${LocationReminders.LIMIT} location reminders. Remove one in Vixi's app settings first.")
            return call.reject("Too many location reminders", "LIMIT")
        }
        val withPlace = { label: String, latitude: Double, longitude: Double ->
            main.post { confirmReminder(call, LocationReminders.newReminder(title, body, label, latitude, longitude, radius, leave)) }
        }
        if (hasCoordinates) {
            withPlace(place ?: String.format(Locale.US, "%.4f, %.4f", lat, lon), lat, lon)
            return
        }
        val query = place ?: return
        LocationReminders.geocode(context, query) { address ->
            if (address == null) {
                main.post {
                    inform("Place not found", "Vixi could not find “$query”. Ask Vixi again with a full address.")
                    call.reject("Place not found", "NOT_FOUND")
                }
            } else {
                withPlace(LocationReminders.label(address, query), address.latitude, address.longitude)
            }
        }
    }

    /** The owner agrees in a system dialog the page cannot draw or skip. */
    private fun confirmReminder(call: PluginCall, reminder: LocationReminders.Reminder) {
        var answered = false
        AlertDialog.Builder(activity)
            .setTitle("Location reminder")
            .setMessage("“${reminder.title}”\n${reminder.description}.\n\nThis reminder stays on this phone.")
            .setNegativeButton("Not now") { _, _ ->
                answered = true
                call.resolve(JSObject().put("reminder", JSONObject.NULL))
            }
            .setPositiveButton("Remind me") { _, _ ->
                answered = true
                pendingReminder = reminder
                reminderAsked.clear()
                continueReminder(call)
            }
            .setOnDismissListener { if (!answered) call.resolve(JSObject().put("reminder", JSONObject.NULL)) }
            .show()
    }

    /** Ask for each missing permission in turn, then schedule. */
    private fun continueReminder(call: PluginCall) {
        val reminder = pendingReminder ?: return call.reject("No reminder")
        when {
            getPermissionState("location") != PermissionState.GRANTED -> {
                reminderAsked += "location"
                requestPermissionForAlias("location", call, "reminderPermissionResult")
            }
            Build.VERSION.SDK_INT >= 29 && getPermissionState("backgroundLocation") != PermissionState.GRANTED -> {
                var answered = false
                AlertDialog.Builder(activity)
                    .setTitle("Allow location all the time")
                    .setMessage("So the reminder works while you are not using Vixi, choose “Allow all the time” on the next screen. Your location stays on this phone.")
                    .setNegativeButton("Not now") { _, _ ->
                        answered = true
                        deniedReminder(call, "location")
                    }
                    .setPositiveButton("Continue") { _, _ ->
                        answered = true
                        reminderAsked += "backgroundLocation"
                        requestPermissionForAlias("backgroundLocation", call, "reminderPermissionResult")
                    }
                    .setOnDismissListener { if (!answered) deniedReminder(call, "location") }
                    .show()
            }
            Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED -> {
                reminderAsked += "notifications"
                requestPermissionForAlias("notifications", call, "reminderPermissionResult")
            }
            else -> LocationReminders.add(context, reminder) { failure ->
                main.post {
                    pendingReminder = null
                    when (failure) {
                        null -> call.resolve(JSObject().put("reminder", reminder.json()))
                        else -> {
                            inform("Reminder not set", when (failure) {
                                LocationReminders.Failure.LOCATION_SERVICE ->
                                    "Turn on location and Google Location Accuracy (Settings > Location > Location services), then ask again."
                                else -> "Android could not watch this place. Check that location is on and Google Play services is up to date."
                            })
                            call.reject("Could not add the geofence", "FAILED")
                        }
                    }
                }
            }
        }
    }

    @PermissionCallback
    private fun reminderPermissionResult(call: PluginCall) {
        // Android asks for background location only after foreground location is granted, so a
        // grant moves on to the next permission; one that was asked for and is still missing was
        // refused.
        val missing = when {
            getPermissionState("location") != PermissionState.GRANTED -> "location"
            Build.VERSION.SDK_INT >= 29 && getPermissionState("backgroundLocation") != PermissionState.GRANTED -> "backgroundLocation"
            Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED -> "notifications"
            else -> null
        }
        when {
            missing == null -> continueReminder(call)
            missing in reminderAsked -> deniedReminder(call, if (missing == "notifications") "notifications" else "location")
            else -> continueReminder(call)
        }
    }

    private fun deniedReminder(call: PluginCall, what: String) {
        pendingReminder = null
        val message = if (what == "notifications") {
            "Turn on notifications for Vixi in Settings so the reminder can appear."
        } else {
            "Allow Vixi to use your location all the time in Settings. It is only used on this phone to remind you at the right place."
        }
        AlertDialog.Builder(activity)
            .setTitle("Vixi needs permission")
            .setMessage(message)
            .setNegativeButton("Not now", null)
            .setPositiveButton("Open Settings") { _, _ ->
                runCatching {
                    activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
                }
            }
            .show()
        call.reject("No $what permission", "PERMISSION_DENIED")
    }

    @PluginMethod
    fun listLocationReminders(call: PluginCall) {
        val list = JSArray()
        LocationReminders.all(context).sortedBy { it.createdAt }.forEach { list.put(it.json()) }
        call.resolve(JSObject().put("reminders", list))
    }

    @PluginMethod
    fun removeLocationReminder(call: PluginCall) {
        val id = call.getString("id") ?: return call.reject("id required")
        LocationReminders.remove(context, listOf(id))
        call.resolve()
    }

    private fun inform(title: String, message: String) {
        main.post { AlertDialog.Builder(activity).setTitle(title).setMessage(message).setPositiveButton("OK", null).show() }
    }

    // ---- In-app purchases (Play Billing; bootstrap page only) -----------------------------------

    @PluginMethod
    fun storeAvailable(call: PluginCall) {
        fromBootstrap(call) { call.resolve(JSObject().put("store", if (billing.available) "google" else JSONObject.NULL)) }
    }

    @PluginMethod
    fun storeProducts(call: PluginCall) {
        val ids = call.getArray("ids")?.toList<String>() ?: emptyList()
        fromBootstrap(call) {
            billing.products(ids) { result ->
                result.fold(
                    { list -> call.resolve(JSObject().put("products", JSArray(list))) },
                    { call.reject(it.message ?: "Google Play is not available", "UNAVAILABLE") },
                )
            }
        }
    }

    @PluginMethod
    fun storePurchase(call: PluginCall) {
        val productId = call.getString("productId")
        val token = call.getString("accountToken")
        if (productId == null || token == null) return call.reject("productId and accountToken required")
        fromBootstrap(call) {
            billing.purchase(activity, productId, token) { outcome ->
                when (outcome) {
                    is PlayBilling.Outcome.Purchased -> call.resolve(JSObject().put("purchase", outcome.purchase))
                    PlayBilling.Outcome.Pending -> call.resolve(JSObject().put("purchase", JSONObject.NULL))
                    PlayBilling.Outcome.Cancelled -> call.reject("cancelled", "CANCELLED")
                    is PlayBilling.Outcome.Failed -> call.reject(outcome.message, "FAILED")
                }
            }
        }
    }

    @PluginMethod
    fun storePending(call: PluginCall) = storeList(call, unacknowledgedOnly = true)

    @PluginMethod
    fun storeRestore(call: PluginCall) = storeList(call, unacknowledgedOnly = false)

    private fun storeList(call: PluginCall, unacknowledgedOnly: Boolean) {
        fromBootstrap(call) {
            billing.purchases(unacknowledgedOnly) { result ->
                result.fold(
                    { list -> call.resolve(JSObject().put("purchases", JSArray(list))) },
                    { call.reject(it.message ?: "Google Play is not available", "UNAVAILABLE") },
                )
            }
        }
    }

    /** The server acknowledges Play purchases itself, after checking them. */
    @PluginMethod
    fun storeFinish(call: PluginCall) = call.resolve()

    @PluginMethod
    fun storeManage(call: PluginCall) {
        fromBootstrap(call) {
            val url = Uri.parse("https://play.google.com/store/account/subscriptions?package=${context.packageName}")
            runCatching { activity.startActivity(Intent(Intent.ACTION_VIEW, url)) }
            call.resolve()
        }
    }

    companion object {
        private const val MAX_SCAN_PAGES = 30
        private const val KEY_ALIAS = "vixi_secure_v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val MAX_FILES = 10
        private const val MAX_SHARE_BYTES = 15L * 1024 * 1024
    }
}
