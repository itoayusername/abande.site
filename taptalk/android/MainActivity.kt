// WebView host for Hotspot Walkie. Needs androidx.appcompat. Change the package and APP_URL.
package com.example.walkie

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.view.KeyEvent
import android.view.WindowManager
import android.webkit.*
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat

// Your HTTPS static host. The service worker keeps it working offline after the first load.
private const val APP_URL = "https://YOUR-NAME.github.io/walkie/"

class MainActivity : AppCompatActivity() {
    private lateinit var web: WebView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        web = WebView(this)
        setContentView(web)
        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW // https page -> ws:// on the LAN
        }
        web.webViewClient = object : WebViewClient() {
            // Never let another site load inside the view that holds mic and camera access.
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                !request.url.toString().startsWith(APP_URL)
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) = runOnUiThread {
                if (request.origin.host == Uri.parse(APP_URL).host) request.grant(request.resources)
                else request.deny()
            }
        }
        val needed = arrayOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA)
        if (needed.any { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED })
            ActivityCompat.requestPermissions(this, needed, 1)
        web.loadUrl(APP_URL)
    }

    // Volume-down is the hardware PTT key.
    private fun ptt(pressed: Boolean) =
        web.evaluateJavascript("window.onHardwarePTT && window.onHardwarePTT($pressed)", null)

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode != KeyEvent.KEYCODE_VOLUME_DOWN) return super.onKeyDown(keyCode, event)
        if (event.repeatCount == 0) ptt(true)
        return true
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode != KeyEvent.KEYCODE_VOLUME_DOWN) return super.onKeyUp(keyCode, event)
        ptt(false)
        return true
    }

    override fun onPause() { ptt(false); super.onPause() }
}
