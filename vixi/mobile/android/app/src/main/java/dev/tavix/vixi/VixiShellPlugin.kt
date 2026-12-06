package dev.tavix.vixi

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.view.View
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.graphics.toColorInt
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

/** Native pieces with no official Capacitor plugin. JS side: src/native/vixi-shell.ts. */
@CapacitorPlugin(name = "VixiShell")
class VixiShellPlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private var authCall: PluginCall? = null
    private var authScheme: String? = null
    private var pendingShare: JSObject? = null

    override fun load() {
        activity?.intent?.let { readShare(it) }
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
    }.getOrNull()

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
        call.resolve(JSObject().put("supported", id != 0))
    }

    companion object {
        private const val KEY_ALIAS = "vixi_secure_v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val MAX_FILES = 10
        private const val MAX_SHARE_BYTES = 15L * 1024 * 1024
    }
}
