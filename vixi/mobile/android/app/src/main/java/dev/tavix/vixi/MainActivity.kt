package dev.tavix.vixi

import android.net.Uri
import android.os.Bundle
import android.util.Log
import androidx.activity.enableEdgeToEdge
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        // Plugins registered here exist before the bridge loads the bootstrap page.
        registerPlugin(VixiShellPlugin::class.java)
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        injectShellScript()
    }

    /**
     * Capacitor injects its JS bridge only into the bundled page's origin. The agent's web app
     * (an allowlisted remote origin) gets the same bridge plus the Vixi shell script, at document
     * start, restricted to the allowlisted origins from capacitor.config.ts.
     */
    private fun injectShellScript() {
        val bridge = bridge ?: return
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            Log.w(TAG, "WebView too old for document-start scripts; agent pages run without native features")
            return
        }
        val local = Uri.parse(bridge.localUrl).let { "${it.scheme}://${it.authority}" }
        val origins = bridge.allowedOriginRules.filter { it != local && !it.startsWith("https://localhost") }.toSet()
        if (origins.isEmpty()) return
        val shell = runCatching { assets.open("public/shell.js").bufferedReader().use { it.readText() } }
            .getOrElse {
                Log.w(TAG, "public/shell.js missing; run `npm run sync`")
                return
            }
        val capacitorJs = capacitorBridgeScript(bridge) ?: return
        // One rule per call: an invalid rule rejects the whole set it is passed in.
        for (origin in origins) {
            try {
                WebViewCompat.addDocumentStartJavaScript(bridge.webView, "$capacitorJs\n$shell", setOf(origin))
            } catch (e: IllegalArgumentException) {
                Log.w(TAG, "Skipping origin rule $origin", e)
            }
        }
    }

    /**
     * Capacitor's own bridge script (globals, native-bridge.js, plugin headers). It has no public
     * getter, so read it the way Capacitor builds it for the local page. proguard-rules.pro keeps
     * these members in release builds.
     */
    private fun capacitorBridgeScript(bridge: Bridge): String? = try {
        val getInjector = Bridge::class.java.getDeclaredMethod("getJSInjector").apply { isAccessible = true }
        val injector = getInjector.invoke(bridge) ?: return null
        val getScript = injector.javaClass.getDeclaredMethod("getScriptString").apply { isAccessible = true }
        getScript.invoke(injector) as? String
    } catch (e: ReflectiveOperationException) {
        Log.e(TAG, "Capacitor bridge script unavailable", e)
        null
    }

    companion object {
        private const val TAG = "VixiShell"
    }
}
