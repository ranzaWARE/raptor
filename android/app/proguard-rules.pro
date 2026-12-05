# I metodi chiamati dalla pagina (window.RaptorNative) vanno conservati.
-keepclassmembers class it.ranzaware.raptor.Bridge {
    @android.webkit.JavascriptInterface <methods>;
}
