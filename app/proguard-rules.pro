# Civil Construction Estimator — ProGuard / R8 rules

# Keep the JS bridge class and annotated methods intact
-keepclassmembers class com.dwgfreeview.app.MainActivity$AndroidBridge {
    @android.webkit.JavascriptInterface <methods>;
}

# WebView JS interface must not be renamed or removed
-keepattributes JavascriptInterface
-keepattributes *Annotation*

# Keep activity lifecycle methods
-keep class com.dwgfreeview.app.** { *; }

# Prevent stripping Android classes
-dontwarn android.**
-dontwarn androidx.**
