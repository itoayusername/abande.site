package app.taptalk;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.RouteInfo;
import java.net.Inet4Address;
import java.net.InetAddress;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.WindowManager;
import android.webkit.*;
import java.io.IOException;
import java.io.InputStream;
import org.json.JSONArray;

public class MainActivity extends Activity {
    private static final int UI_PORT = 8788, RELAY_PORT = 8787;
    private static final String HOME = "http://localhost:" + UI_PORT + "/";
    private WebView web;
    private Relay ui, relay;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        Relay.Assets assets = new Relay.Assets() {
            public InputStream open(String path) throws IOException { return getAssets().open(path); }
        };
        ui = new Relay(assets);
        relay = new Relay(assets);
        web = new WebView(this);
        setContentView(web);
        try {
            // http://localhost counts as a secure context, so mic and camera work with no certificate.
            ui.start("127.0.0.1", UI_PORT);
        } catch (IOException e) {
            web.loadData("TapTalk could not start: port " + UI_PORT + " is in use.", "text/plain", "utf-8");
            return;
        }
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.addJavascriptInterface(new Bridge(), "TapTalkNative");
        web.setWebViewClient(new WebViewClient() {
            // No @Override: this signature is API 24 and the build jar is API 23. Runs on 24+.
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !request.getUrl().toString().startsWith(HOME); // only our own pages get the bridge
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(new Runnable() {
                    public void run() {
                        if (request.getOrigin().toString().startsWith("http://localhost:" + UI_PORT)) request.grant(request.getResources());
                        else request.deny();
                    }
                });
            }
        });
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA }, 1);
        }
        web.loadUrl(HOME);
    }

    /** Methods callable from app.js. */
    private final class Bridge {
        @JavascriptInterface
        public String startRelay() {
            try { relay.start("0.0.0.0", RELAY_PORT); return ""; }
            catch (IOException e) { return "Port " + RELAY_PORT + " is already in use. Close other relay apps."; }
        }

        @JavascriptInterface
        public void stopRelay() { relay.stop(); }

        @JavascriptInterface
        public String hostIps() { return new JSONArray(Relay.lanIps()).toString(); }

        /** The Wi-Fi gateway. On a phone hotspot that is the host phone. */
        @JavascriptInterface
        public String gatewayIp() {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            for (Network n : cm.getAllNetworks()) {
                NetworkCapabilities c = cm.getNetworkCapabilities(n);
                LinkProperties link = cm.getLinkProperties(n);
                if (c == null || link == null || !c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                        || c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) continue;
                for (RouteInfo route : link.getRoutes()) {
                    InetAddress gateway = route.getGateway();
                    if (route.isDefaultRoute() && gateway instanceof Inet4Address && !gateway.isAnyLocalAddress())
                        return gateway.getHostAddress();
                }
            }
            return "";
        }

        /** A hotspot has no internet, so Android may send traffic over mobile data. Pin joiners to Wi-Fi. */
        @JavascriptInterface
        public void bindWifi(boolean on) {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            Network wifi = null;
            if (on) for (Network n : cm.getAllNetworks()) {
                NetworkCapabilities c = cm.getNetworkCapabilities(n);
                if (c != null && c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                        && !c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) wifi = n;
            }
            cm.bindProcessToNetwork(wifi);
        }
    }

    // Volume-down is the hardware push-to-talk key.
    private void ptt(boolean pressed) {
        web.evaluateJavascript("window.onHardwarePTT && window.onHardwarePTT(" + pressed + ")", null);
    }

    @Override
    public boolean onKeyDown(int code, KeyEvent event) {
        if (code != KeyEvent.KEYCODE_VOLUME_DOWN) return super.onKeyDown(code, event);
        if (event.getRepeatCount() == 0) ptt(true);
        return true;
    }

    @Override
    public boolean onKeyUp(int code, KeyEvent event) {
        if (code != KeyEvent.KEYCODE_VOLUME_DOWN) return super.onKeyUp(code, event);
        ptt(false);
        return true;
    }

    @Override
    public void onBackPressed() { moveTaskToBack(true); } // do not end the room by accident

    @Override
    protected void onPause() { ptt(false); super.onPause(); }

    @Override
    protected void onDestroy() {
        relay.stop();
        ui.stop();
        web.destroy();
        super.onDestroy();
    }
}
