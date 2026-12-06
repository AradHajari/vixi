# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# MainActivity reads Capacitor's bridge script by reflection to inject it into agent pages.
-keepclassmembers class com.getcapacitor.Bridge { *** getJSInjector(); }
-keepclassmembers class com.getcapacitor.JSInjector { java.lang.String getScriptString(); }
-keep class dev.tavix.vixi.VixiShellPlugin { *; }
-keep class dev.tavix.vixi.ReminderGeofenceReceiver
-keep class dev.tavix.vixi.ReminderBootReceiver
